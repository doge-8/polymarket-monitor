/**
 * Polymarket 多账号监控 server
 *
 * 启动: npx tsx monitor-server.ts
 * 访问: http://localhost:8080
 *
 * 功能：
 *   - 读 accounts.json 列表
 *   - 提供 monitor.html 静态页
 *   - 反代 /api/proxy?port=XXXX → http://localhost:XXXX/api/state?lite=1
 *   - 提供 /api/accounts GET/PUT
 *   - 提供 /api/tg/* 配置接口 + 长轮询响应 /status /d 命令
 */
import { createServer } from "http";
import { readFileSync, writeFileSync, existsSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { spawn } from "child_process";
import { loadTgConfig, saveTgConfig, autoDetectChatId, sendTgMessage, editTgMessage, answerCallbackQuery, maskToken, TgPoller, type TgConfig, type CallbackContext } from "./tg-push.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT_PREFERRED = Number(process.env.MONITOR_PORT) || 8080;
const PORT_MAX_RETRY = 20;  // 占用时往后加 1 重试，最多试 20 个端口
const AUTO_OPEN = process.env.MONITOR_NO_OPEN !== "1";  // 默认自动打开浏览器，设 MONITOR_NO_OPEN=1 禁用
const ACCOUNTS_FILE = resolve(__dirname, "accounts.json");
const HTML_FILE = resolve(__dirname, "monitor.html");

interface Account { name: string; port: number; }
function loadAccounts(): Account[] {
  try {
    const data = JSON.parse(readFileSync(ACCOUNTS_FILE, "utf-8"));
    if (Array.isArray(data)) return data.filter(a => a && typeof a.name === "string" && typeof a.port === "number");
  } catch (err) {
    console.warn("[monitor] 读 accounts.json 失败:", err instanceof Error ? err.message : String(err));
  }
  return [];
}

// ── TG 配置（内存 + 文件） ──
let tgConfig: TgConfig = loadTgConfig();
function tgConfigPublic(): Record<string, unknown> {
  return {
    enabled: tgConfig.enabled,
    botTokenSet: !!tgConfig.botToken,
    botTokenMasked: maskToken(tgConfig.botToken),
    chatId: tgConfig.chatId,
  };
}

// ── 拉一台机器的状态（lite，~5KB） ──
type FetchStateResult = { ok: true; state: any; error?: undefined } | { ok: false; state?: undefined; error: string };
async function fetchAccountState(port: number, timeoutMs = 5000): Promise<FetchStateResult> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const r = await fetch(`http://localhost:${port}/api/state?lite=1`, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!r.ok) return { ok: false, error: `HTTP ${r.status}` };
    return { ok: true, state: await r.json() };
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e);
    const cause = (e as { cause?: { code?: string } })?.cause?.code || "";
    if (cause === "ECONNREFUSED" || raw.includes("ECONNREFUSED")) return { ok: false, error: "连接已断开" };
    if (cause === "ETIMEDOUT" || raw.includes("ETIMEDOUT")) return { ok: false, error: "连接超时" };
    if (raw.includes("aborted") || raw.includes("AbortError")) return { ok: false, error: "请求超时" };
    if (cause === "ECONNRESET" || raw.includes("ECONNRESET")) return { ok: false, error: "连接已断开" };
    if (raw === "fetch failed") return { ok: false, error: "连接已断开" };
    return { ok: false, error: raw.slice(0, 60) };
  }
}

function fmtUsd(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const sign = v >= 0 ? "" : "-";
  return `${sign}$${Math.abs(v).toFixed(2)}`;
}

function fmtPnl(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const sign = v >= 0 ? "+" : "-";
  return `${sign}$${Math.abs(v).toFixed(2)}`;
}

const STATUS_PAGE_SIZE = 10;

// ── 生成总览文本（树形排版 + 分页，离线优先） ──
async function buildStatusText(page: number = 1): Promise<{ text: string; page: number; totalPages: number }> {
  const accounts = loadAccounts();
  if (accounts.length === 0) return { text: "⚠ accounts.json 为空，先在监控页配置账号", page: 1, totalPages: 1 };

  const results = await Promise.all(accounts.map(async a => ({
    account: a,
    result: await fetchAccountState(a.port),
  })));

  // 全量汇总（与分页无关）
  let online = 0, offline = 0;
  let totalUsdc = 0, totalPnl = 0, totalCount = 0, totalClosed = 0, totalWins = 0;
  for (const { result } of results) {
    if (!result.ok) { offline++; continue; }
    online++;
    const s = result.state;
    if (typeof s.usdc === "number") totalUsdc += s.usdc;
    const p = s.pmPnl || {};
    if (typeof p.todayPnl === "number") totalPnl += p.todayPnl;
    if (typeof p.todayCount === "number") totalCount += p.todayCount;
    if (typeof p.todayClosedCount === "number") totalClosed += p.todayClosedCount;
    if (typeof p.todayWins === "number") totalWins += p.todayWins;
  }

  // 排序：离线优先，其余保持 accounts.json 原顺序
  const sorted = [...results].sort((a, b) => {
    const aOff = a.result.ok ? 1 : 0;
    const bOff = b.result.ok ? 1 : 0;
    return aOff - bOff;
  });

  // 分页
  const totalPages = Math.max(1, Math.ceil(sorted.length / STATUS_PAGE_SIZE));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = (safePage - 1) * STATUS_PAGE_SIZE;
  const pageItems = sorted.slice(start, start + STATUS_PAGE_SIZE);

  const blocks: string[] = [];
  for (const { account, result } of pageItems) {
    if (!result.ok) {
      blocks.push(`🔴 ${account.name}\n└ ${result.error}`);
      continue;
    }
    const s = result.state;
    const usdc = typeof s.usdc === "number" ? s.usdc : null;
    const p = s.pmPnl || {};
    const todayPnl = typeof p.todayPnl === "number" ? p.todayPnl : null;
    const todayCount = typeof p.todayCount === "number" ? p.todayCount : null;
    const todayClosed = typeof p.todayClosedCount === "number" ? p.todayClosedCount : null;
    const todayWins = typeof p.todayWins === "number" ? p.todayWins : null;

    const market = s.activeMarket?.displayName || "—";
    const stratState = s.strategy?.state || "—";
    const stratActive = s.strategy?.activeStrategy;
    const stratStr = stratActive ? `${String(stratActive).toUpperCase()}·${stratState}` : stratState;
    const ws = s.wsStatus || {};
    const wsAllOk = ws.user && ws.market && ws.chainlink && ws.binance;
    const dot = wsAllOk ? "🟢" : "🟡";

    const wrStr = todayClosed && todayClosed > 0
      ? `${Math.round((todayWins ?? 0) / todayClosed * 100)}%(${todayWins ?? 0}/${todayClosed})`
      : "—";

    blocks.push(
      `${dot} ${account.name} · ${market}\n` +
      `├ 余额 ${fmtUsd(usdc)} · 盈亏 ${fmtPnl(todayPnl)} · ${todayCount ?? 0}笔\n` +
      `└ 胜率 ${wrStr} · 策略 ${stratStr}`
    );
  }

  const winRate = totalClosed > 0 ? `${Math.round((totalWins / totalClosed) * 100)}% (${totalWins}/${totalClosed})` : "—";
  const pageLine = totalPages > 1 ? `\n📄 第 ${safePage}/${totalPages} 页` : "";
  const head = [
    `📊 监控总览`,
    `🕒 ${new Date().toLocaleString("zh-CN", { hour12: false })}`,
    "",
    `📦 机器 ${accounts.length} (在线 ${online} / 离线 ${offline})`,
    "",
    `💰 总览`,
    `├ 余额 ${fmtUsd(totalUsdc)}`,
    `├ 盈亏 ${fmtPnl(totalPnl)}`,
    `├ 笔数 ${totalCount}`,
    `└ 胜率 ${winRate}`,
    "",
    `📋 各账号${pageLine}`,
  ].join("\n");
  return { text: head + "\n" + blocks.join("\n\n"), page: safePage, totalPages };
}

/** 生成分页 + 刷新 inline keyboard */
function buildStatusKeyboard(page: number, totalPages: number): { text: string; callback_data: string }[][] {
  const buttons: { text: string; callback_data: string }[] = [];
  if (totalPages > 1) {
    if (page > 1) buttons.push({ text: "← 上一页", callback_data: `status_page:${page - 1}` });
    buttons.push({ text: `${page}/${totalPages}`, callback_data: `noop` });
    if (page < totalPages) buttons.push({ text: "下一页 →", callback_data: `status_page:${page + 1}` });
  }
  buttons.push({ text: "🔄 刷新", callback_data: `status_page:${page}` });
  return [buttons];
}

// ── 生成单账号详情文本 ──
async function buildDetailText(name: string): Promise<string> {
  const accounts = loadAccounts();
  const target = accounts.find(a => a.name.toLowerCase() === name.toLowerCase());
  if (!target) {
    const list = accounts.map(a => a.name).join(", ") || "(空)";
    return `⚠ 未找到账号 "${name}"\n\n可用账号: ${list}`;
  }
  const result = await fetchAccountState(target.port);
  if (!result.ok) return `${target.name} (port=${target.port})\n离线: ${result.error}`;
  const s = result.state;
  const accName = s.accountName || target.name;
  const market = s.activeMarket?.displayName || "—";
  const usdc = typeof s.usdc === "number" ? s.usdc : null;
  const upPos = typeof s.upLocalSize === "number" ? s.upLocalSize : 0;
  const dnPos = typeof s.downLocalSize === "number" ? s.downLocalSize : 0;
  const lastTrade = s.lastTradeAt;
  const stratState = s.strategy?.state || "—";
  const stratActive = s.strategy?.activeStrategy;
  const enabledKeys = Object.keys(s.strategyConfig?.enabled || {}).filter(k => s.strategyConfig.enabled[k]).map(k => k.toUpperCase());
  const ws = s.wsStatus || {};
  const wsList = Object.entries(ws).map(([k, v]) => `${k}:${v ? "●" : "○"}`).join(" ");
  const p = s.pmPnl || {};

  const lines = [
    `📋 ${accName} (port=${target.port})`,
    `市场: ${market}`,
    `USDC: ${fmtUsd(usdc)}`,
    `持仓: 涨 ${upPos.toFixed(2)} / 跌 ${dnPos.toFixed(2)}`,
    `策略: ${stratActive ? `${String(stratActive).toUpperCase()}·${stratState}` : `已启用 ${enabledKeys.join(" ") || "无"} · ${stratState}`}`,
    `今日: 盈亏 ${fmtPnl(p.todayPnl)} | ${p.todayCount ?? 0}笔 | 胜率 ${p.todayClosedCount ? Math.round((p.todayWins ?? 0) / p.todayClosedCount * 100) + "%" : "—"} (${p.todayWins ?? 0}/${p.todayClosedCount ?? 0})`,
    `最近成交: ${lastTrade ? new Date(lastTrade).toLocaleString("zh-CN", { hour12: false }) : "—"}`,
    `WS: ${wsList}`,
  ];
  return lines.join("\n");
}

// ── 命令分发 ──
async function handleTgCommand(cmd: string, args: string, fromChatId: number): Promise<void> {
  // 安全：只响应配置里的 chatId（防止陌生人发命令）
  if (tgConfig.chatId && String(fromChatId) !== tgConfig.chatId) {
    console.warn(`[monitor.TG] 忽略来自非授权 chat_id 的命令: ${fromChatId}`);
    return;
  }
  if (cmd === "/start" || cmd === "/help") {
    const text = [
      "📊 Polymarket 多账号监控",
      "",
      "可用命令：",
      "/status — 总览（所有账号）",
      "/d <账号名> — 单账号详情（如 /d T4-A）",
      "/help — 帮助",
    ].join("\n");
    await sendTgMessage({ ...tgConfig, chatId: String(fromChatId) }, text);
    return;
  }
  if (cmd === "/status" || cmd === "/s") {
    const r = await buildStatusText(1);
    await sendTgMessage({ ...tgConfig, chatId: String(fromChatId) }, r.text, {
      inlineKeyboard: buildStatusKeyboard(r.page, r.totalPages),
    });
    return;
  }
  if (cmd === "/d" || cmd === "/detail") {
    if (!args) {
      await sendTgMessage({ ...tgConfig, chatId: String(fromChatId) }, "用法: /d <账号名>\n例如: /d T4-A");
      return;
    }
    const text = await buildDetailText(args);
    await sendTgMessage({ ...tgConfig, chatId: String(fromChatId) }, text);
    return;
  }
  // 未知命令静默
}

async function handleTgCallback(ctx: CallbackContext): Promise<void> {
  // 安全：只响应授权 chat_id
  if (tgConfig.chatId && String(ctx.fromChatId) !== tgConfig.chatId) {
    await answerCallbackQuery(tgConfig, ctx.callbackQueryId, "未授权");
    return;
  }
  // 兼容旧的 refresh_status，以及新格式 status_page:N
  if (ctx.messageId && (ctx.data === "refresh_status" || ctx.data.startsWith("status_page:"))) {
    let page = 1;
    let ackText = "已刷新";
    if (ctx.data.startsWith("status_page:")) {
      page = parseInt(ctx.data.slice("status_page:".length), 10) || 1;
      ackText = `第 ${page} 页`;
    }
    await answerCallbackQuery(tgConfig, ctx.callbackQueryId, ackText);
    const r = await buildStatusText(page);
    await editTgMessage(tgConfig, String(ctx.fromChatId), ctx.messageId, r.text, {
      inlineKeyboard: buildStatusKeyboard(r.page, r.totalPages),
    });
    return;
  }
  if (ctx.data === "noop") {
    await answerCallbackQuery(tgConfig, ctx.callbackQueryId);
    return;
  }
  await answerCallbackQuery(tgConfig, ctx.callbackQueryId);
}

const tgPoller = new TgPoller(() => tgConfig, handleTgCommand, handleTgCallback);
tgPoller.start();

// ── HTTP server ──
const server = createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://localhost:${actualPort}`);
  const path = url.pathname;

  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "*");

  // ── /api/accounts ──
  if (path === "/api/accounts") {
    if (req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(loadAccounts()));
      return;
    }
    if (req.method === "PUT") {
      try {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
        if (!Array.isArray(body)) throw new Error("body 必须是数组");
        const seen = new Set<number>();
        const cleaned: Account[] = [];
        for (const a of body) {
          if (!a || typeof a.name !== "string" || typeof a.port !== "number") {
            throw new Error("每项需含 name(string) 和 port(number)");
          }
          const name = a.name.trim();
          const port = Math.floor(a.port);
          if (!name) throw new Error("name 不能为空");
          if (port < 1 || port > 65535) throw new Error(`port 越界: ${port}`);
          if (seen.has(port)) throw new Error(`port 重复: ${port}`);
          seen.add(port);
          cleaned.push({ name, port });
        }
        writeFileSync(ACCOUNTS_FILE, JSON.stringify(cleaned, null, 2) + "\n", "utf-8");
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(cleaned));
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "保存失败", detail: msg }));
      }
      return;
    }
    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Method Not Allowed");
    return;
  }

  // ── /api/proxy ──
  if (path === "/api/proxy") {
    const port = Number(url.searchParams.get("port"));
    if (!port || port < 1 || port > 65535) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "invalid port" }));
      return;
    }
    const result = await fetchAccountState(port);
    if (result.ok) {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(result.state));
    } else {
      res.writeHead(503, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "上游不可达", detail: result.error }));
    }
    return;
  }

  // ── /api/tg/config GET / POST ──
  if (path === "/api/tg/config") {
    if (req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(tgConfigPublic()));
      return;
    }
    if (req.method === "POST") {
      try {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf-8")) as Record<string, unknown>;
        if (typeof body.enabled === "boolean") tgConfig.enabled = body.enabled;
        // botToken 包含 *** 表示前端没修改（mask 回传），跳过
        if (typeof body.botToken === "string" && !body.botToken.includes("***")) {
          const oldToken = tgConfig.botToken;
          tgConfig.botToken = body.botToken.trim();
          if (oldToken !== tgConfig.botToken) tgPoller.resetOnTokenChange();
        }
        if (typeof body.chatId === "string") tgConfig.chatId = body.chatId.trim();
        saveTgConfig(tgConfig);
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(tgConfigPublic()));
      } catch (e) {
        res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "保存失败", detail: e instanceof Error ? e.message : String(e) }));
      }
      return;
    }
  }

  // ── /api/tg/auto-chat: 从 getUpdates 抓 chat_id ──
  if (path === "/api/tg/auto-chat" && req.method === "POST") {
    try {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf-8")) as Record<string, unknown>;
      // 优先用 body 里的 token（前端可能输了未保存就点抓取）
      let token = typeof body.botToken === "string" && !body.botToken.includes("***") ? body.botToken.trim() : "";
      if (!token) token = tgConfig.botToken;
      if (!token) {
        res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: "Bot Token 未配置" }));
        return;
      }
      const r = await autoDetectChatId(token);
      res.writeHead(r.ok ? 200 : 400, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(r));
    } catch (e) {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) }));
    }
    return;
  }

  // ── /api/tg/test: 立即发一条测试消息 ──
  if (path === "/api/tg/test" && req.method === "POST") {
    if (!tgConfig.botToken || !tgConfig.chatId) {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: "Bot Token 或 Chat ID 未配置" }));
      return;
    }
    const r = await sendTgMessage(tgConfig, "✅ 监控 bot 测试消息 · " + new Date().toLocaleString("zh-CN", { hour12: false }));
    res.writeHead(r.ok ? 200 : 400, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(r));
    return;
  }

  // ── 静态文件 ──
  if (path === "/" || path === "/monitor.html") {
    if (existsSync(HTML_FILE)) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(readFileSync(HTML_FILE));
    } else {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("monitor.html 不存在");
    }
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not Found");
});

// ── 启动监听（端口被占用自动 +1 重试） ──
let actualPort = PORT_PREFERRED;
function onListenSuccess(port: number): void {
  actualPort = port;
  const url = `http://localhost:${actualPort}`;
  const accounts = loadAccounts();
  console.log(`✓ 监控 server 启动`);
  if (port !== PORT_PREFERRED) {
    console.log(`  ⚠ 默认端口 ${PORT_PREFERRED} 被占用，已切换到 ${port}`);
  }
  console.log(`  访问: ${url}`);
  console.log(`  账号数: ${accounts.length}`);
  if (accounts.length > 0) {
    accounts.forEach(a => console.log(`    - ${a.name} (port=${a.port})`));
  } else {
    console.log(`  ⚠ accounts.json 为空或不存在，请编辑 ${ACCOUNTS_FILE}`);
  }
  if (tgConfig.enabled && tgConfig.botToken) {
    console.log(`✓ TG bot 已启动 (chatId=${tgConfig.chatId || "未配置"})`);
  } else {
    console.log(`  TG bot 未启用（监控页右上角配置）`);
  }
  if (AUTO_OPEN) openBrowser(url);
  else console.log(`  （MONITOR_NO_OPEN=1 已设置，跳过自动打开）`);
}

function listenWithRetry(port: number, retriesLeft: number): void {
  // 每次重试前清掉旧监听器，避免累积——
  // 旧 listen 失败后留下的 listening 回调会在新 listen 成功时一并触发，导致重复打印
  server.removeAllListeners("listening");
  server.removeAllListeners("error");

  const onError = (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE" && retriesLeft > 0) {
      console.log(`  ⚠ 端口 ${port} 已被占用，尝试 ${port + 1}...`);
      listenWithRetry(port + 1, retriesLeft - 1);
    } else {
      console.error(`✗ 监听失败:`, err.message);
      process.exit(1);
    }
  };
  const onListening = () => {
    server.removeListener("error", onError);
    onListenSuccess(port);
  };
  server.once("error", onError);
  server.once("listening", onListening);
  server.listen(port);
}

function openBrowser(url: string): void {
  const platform = process.platform;
  const cmd = platform === "darwin" ? "open"
    : platform === "win32" ? "cmd"
    : "xdg-open";
  const args = platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).unref();
  } catch (err) {
    console.warn(`  ⚠ 自动打开浏览器失败:`, err instanceof Error ? err.message : String(err));
  }
}

listenWithRetry(PORT_PREFERRED, PORT_MAX_RETRY);

process.on("SIGINT", () => {
  console.log("\n[monitor] 收到 SIGINT，退出");
  tgPoller.stop();
  server.close();
  process.exit(0);
});
