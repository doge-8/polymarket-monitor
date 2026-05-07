/**
 * 监控 Telegram 模块（独立于主项目 tg-push）
 *
 * 功能：
 *   - 配置持久化到 monitor/.tg-config.json
 *   - 自动抓取 chat_id（用户先给 bot 发过消息才能拿到）
 *   - 长轮询 getUpdates 接收命令并响应
 *   - 命令：/status 总览、/d <账号名> 单账号、/help
 */

import { readFileSync, writeFileSync, existsSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const TG_CONFIG_FILE = resolve(__dirname, ".tg-config.json");

export interface TgConfig {
  enabled: boolean;
  botToken: string;
  chatId: string;
}

const DEFAULT_CONFIG: TgConfig = {
  enabled: false,
  botToken: "",
  chatId: "",
};

export function loadTgConfig(): TgConfig {
  try {
    if (!existsSync(TG_CONFIG_FILE)) return { ...DEFAULT_CONFIG };
    const raw = JSON.parse(readFileSync(TG_CONFIG_FILE, "utf-8"));
    return {
      enabled: !!raw.enabled,
      botToken: typeof raw.botToken === "string" ? raw.botToken : "",
      chatId: typeof raw.chatId === "string" ? raw.chatId : "",
    };
  } catch (err) {
    console.warn(`[monitor.TG] 加载配置失败: ${err instanceof Error ? err.message : String(err)}`);
    return { ...DEFAULT_CONFIG };
  }
}

export function saveTgConfig(cfg: TgConfig): void {
  try {
    writeFileSync(TG_CONFIG_FILE, JSON.stringify(cfg, null, 2) + "\n", "utf-8");
  } catch (err) {
    console.warn(`[monitor.TG] 保存配置失败: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export function maskToken(token: string): string {
  if (!token) return "";
  if (token.length < 14) return token.slice(0, 4) + "***";
  return token.slice(0, 10) + "***" + token.slice(-4);
}

/** 自动抓取 chat_id：用户得先给 bot 发过任意消息（例如 /start）才有 updates */
export async function autoDetectChatId(botToken: string): Promise<{ ok: boolean; chatId?: string; error?: string }> {
  if (!botToken) return { ok: false, error: "Bot Token 为空" };
  const url = `https://api.telegram.org/bot${botToken}/getUpdates`;
  try {
    const res = await fetch(url);
    const data = await res.json() as { ok: boolean; result?: Array<{ message?: { chat?: { id?: number } } }>; description?: string };
    if (!data.ok) return { ok: false, error: data.description || `HTTP ${res.status}` };
    const results = data.result || [];
    if (results.length === 0) return { ok: false, error: "未找到消息，请先在 Telegram 给 bot 发一条消息（如 /start），再试" };
    for (let i = results.length - 1; i >= 0; i--) {
      const id = results[i].message?.chat?.id;
      if (typeof id === "number") return { ok: true, chatId: String(id) };
    }
    return { ok: false, error: "消息中未找到 chat.id" };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export interface InlineButton { text: string; callback_data: string; }
export interface SendOpts {
  parseMode?: "Markdown" | "MarkdownV2" | "HTML";
  inlineKeyboard?: InlineButton[][];
  /** 指定 chatId 覆盖 cfg.chatId（响应别人命令时用） */
  toChatId?: string;
}

/** 发送消息 */
export async function sendTgMessage(cfg: TgConfig, text: string, opts: SendOpts = {}): Promise<{ ok: boolean; error?: string; messageId?: number }> {
  const targetChat = opts.toChatId || cfg.chatId;
  if (!cfg.botToken || !targetChat) return { ok: false, error: "Bot Token 或 Chat ID 未配置" };
  const url = `https://api.telegram.org/bot${cfg.botToken}/sendMessage`;
  try {
    const body: Record<string, unknown> = {
      chat_id: targetChat,
      text,
      disable_web_page_preview: true,
    };
    if (opts.parseMode) body.parse_mode = opts.parseMode;
    if (opts.inlineKeyboard) body.reply_markup = { inline_keyboard: opts.inlineKeyboard };
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json() as { ok: boolean; description?: string; result?: { message_id?: number } };
    if (!data.ok) return { ok: false, error: data.description || `HTTP ${res.status}` };
    return { ok: true, messageId: data.result?.message_id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** 编辑已有消息（用于「🔄 刷新」按钮原地更新） */
export async function editTgMessage(cfg: TgConfig, chatId: string, messageId: number, text: string, opts: { inlineKeyboard?: InlineButton[][]; parseMode?: "Markdown" | "MarkdownV2" | "HTML" } = {}): Promise<{ ok: boolean; error?: string }> {
  const url = `https://api.telegram.org/bot${cfg.botToken}/editMessageText`;
  try {
    const body: Record<string, unknown> = {
      chat_id: chatId,
      message_id: messageId,
      text,
      disable_web_page_preview: true,
    };
    if (opts.parseMode) body.parse_mode = opts.parseMode;
    if (opts.inlineKeyboard) body.reply_markup = { inline_keyboard: opts.inlineKeyboard };
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json() as { ok: boolean; description?: string };
    // "message is not modified" 不算错（内容相同时 TG 拒绝编辑，但语义上是成功）
    if (!data.ok) {
      const desc = data.description || "";
      if (desc.includes("message is not modified")) return { ok: true };
      return { ok: false, error: desc || `HTTP ${res.status}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** 应答 callback_query（点按钮后必须 ack，否则 TG 客户端会一直转圈） */
export async function answerCallbackQuery(cfg: TgConfig, callbackQueryId: string, text?: string): Promise<void> {
  if (!cfg.botToken) return;
  const url = `https://api.telegram.org/bot${cfg.botToken}/answerCallbackQuery`;
  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ callback_query_id: callbackQueryId, text }),
    });
  } catch {
    // 忽略 ack 错误
  }
}

// ── 长轮询 ──
export interface TgUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number; type: string };
    from?: { id: number; username?: string };
    text?: string;
    date: number;
  };
  callback_query?: {
    id: string;
    from: { id: number; username?: string };
    message?: { message_id: number; chat: { id: number; type: string } };
    data?: string;
  };
}

export interface CallbackContext {
  callbackQueryId: string;
  fromChatId: number;
  messageId?: number;
  data: string;
}

/** 长轮询 getUpdates */
export class TgPoller {
  private offset = 0;
  private stopped = false;
  private timer: NodeJS.Timeout | null = null;
  private currentToken = "";

  constructor(
    private readonly getCfg: () => TgConfig,
    private readonly onCommand: (cmd: string, args: string, fromChatId: number) => Promise<void> | void,
    private readonly onCallback?: (ctx: CallbackContext) => Promise<void> | void,
  ) {}

  start(): void {
    this.stopped = false;
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
  }

  /** Token 变更时调用——重置 offset，避免 401 卡死 */
  resetOnTokenChange(): void {
    this.offset = 0;
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      const cfg = this.getCfg();
      // 配置无效时空转，2s 检查一次
      if (!cfg.enabled || !cfg.botToken) {
        if (this.currentToken !== cfg.botToken) this.offset = 0;
        this.currentToken = cfg.botToken;
        await this.sleep(2000);
        continue;
      }
      // token 变了 → 重置 offset
      if (this.currentToken !== cfg.botToken) {
        this.offset = 0;
        this.currentToken = cfg.botToken;
      }
      try {
        const url = `https://api.telegram.org/bot${cfg.botToken}/getUpdates?timeout=25&offset=${this.offset}`;
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 30_000);
        const res = await fetch(url, { signal: ctrl.signal });
        clearTimeout(timer);
        const data = await res.json() as { ok: boolean; result?: TgUpdate[]; description?: string };
        if (!data.ok) {
          console.warn(`[monitor.TG] getUpdates 失败: ${data.description || res.status}`);
          await this.sleep(5000);
          continue;
        }
        for (const update of data.result || []) {
          this.offset = Math.max(this.offset, update.update_id + 1);
          // callback_query：按钮点击
          if (update.callback_query && this.onCallback) {
            const cq = update.callback_query;
            try {
              await this.onCallback({
                callbackQueryId: cq.id,
                fromChatId: cq.from.id,
                messageId: cq.message?.message_id,
                data: cq.data || "",
              });
            } catch (err) {
              console.warn(`[monitor.TG] 处理 callback 异常: ${err instanceof Error ? err.message : String(err)}`);
            }
            continue;
          }
          const msg = update.message;
          if (!msg || typeof msg.text !== "string") continue;
          const text = msg.text.trim();
          if (!text.startsWith("/")) continue;
          const space = text.indexOf(" ");
          // 命令可能带 @bot 后缀（群里），去掉
          let cmd = (space === -1 ? text : text.slice(0, space)).toLowerCase();
          const at = cmd.indexOf("@");
          if (at !== -1) cmd = cmd.slice(0, at);
          const args = space === -1 ? "" : text.slice(space + 1).trim();
          try {
            await this.onCommand(cmd, args, msg.chat.id);
          } catch (err) {
            console.warn(`[monitor.TG] 处理命令异常: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!this.stopped) {
          console.warn(`[monitor.TG] 长轮询错误: ${msg}`);
          await this.sleep(5000);
        }
      }
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => {
      this.timer = setTimeout(() => { this.timer = null; resolve(); }, ms);
    });
  }
}
