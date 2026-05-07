# Polymarket Monitor — 接入规范 v1

本规范定义 Polymarket 交易机器人接入监控页所需暴露的 HTTP 端点和响应格式。**任何符合本规范的程序**（不限语言、不限策略）都能被监控页统一管理。

> AI 工具可读版本：[SPEC.ai.md](./SPEC.ai.md)

## 端点

```
GET /api/state?lite=1
```

- 协议：HTTP/1.1
- Content-Type 响应：`application/json; charset=utf-8`
- 监听地址：`localhost:<PORT>`（PORT 由用户配置，每台机器一个独立端口）
- 跨域：监控反代调用，机器人**无需** CORS

`lite=1` 是建议参数（节省流量）；机器人**可以忽略 query**——监控只读响应中的若干字段，多余字段会被丢弃。

## 响应字段

字段标记：
- **必需** — 缺失则机器人在监控页无法显示基本信息
- **推荐** — 不影响连通，但缺失会导致监控页该字段显示 "—"
- **可选** — 进阶功能，缺失不影响显示

### 顶层字段

| 字段 | 类型 | 等级 | 含义 |
|---|---|---|---|
| `usdc` | `number \| null` | 必需 | USDC 余额（美元数值，不是 wei） |
| `accountName` | `string` | 推荐 | 账号显示名（默认用 `accounts.json` 里的 name） |
| `lastTradeAt` | `number \| null` | 推荐 | 最近成交时间戳（毫秒 Unix） |
| `usdcAllowanceStatus` | `string` | 可选 | `"已授权"` / `"未授权"`，影响"故障"判定 |
| `upLocalSize` | `number` | 可选 | 当前持仓"涨"方份额 |
| `downLocalSize` | `number` | 可选 | 当前持仓"跌"方份额 |

### `activeMarket` 对象（推荐）

```ts
{
  key: string,           // 唯一标识，如 "btc-5m"
  symbol: string,        // 币种，如 "btc" / "eth"
  period: string,        // 周期，如 "5m" / "15m"
  displayName: string,   // ★ 监控页只读这个，如 "BTC 5m"
}
```

最低要求：`displayName: string`。

### `pmPnl` 对象（推荐）

今日（CST 时区）盈亏统计：

| 字段 | 类型 | 含义 |
|---|---|---|
| `todayPnl` | `number \| null` | 今日净盈亏（USDC） |
| `todayCount` | `number \| null` | 今日成交笔数（含未平仓） |
| `todayClosedCount` | `number \| null` | 今日已平仓笔数 |
| `todayWins` | `number \| null` | 今日已平仓盈利笔数 |
| `todayWinRate` | `number \| null` | 已平仓胜率（0-1） |

监控页计算总胜率时用 `todayWins / todayClosedCount`（已平仓加权），所以 `todayClosedCount` + `todayWins` 比 `todayWinRate` 更重要。

### `wsStatus` 对象（推荐）

机器人内部上游 WS 连接状态。监控页用这个判断"故障"色（任一为 false 显示黄色警告）：

```ts
{
  user: boolean,       // Polymarket User WS
  market: boolean,     // Polymarket Market WS
  chainlink: boolean,  // Polymarket Chainlink WS
  binance: boolean,    // Binance / 价格参考源
}
```

字段名严格匹配。监控页判定 `user && market && chainlink && binance` 为完全健康。

> 如果你的机器人不依赖某个 WS（比如不用 Binance 参考价），可以**永远返回 true**，监控页会认为正常。

### `strategy` 对象（可选）

```ts
{
  state: string,           // 状态机文本，如 "SCANNING" / "BUYING" / "HOLDING"
  activeStrategy: string,  // 当前激活的策略名（小写），如 "l1" / null
}
```

### `strategyConfig` 对象（可选）

```ts
{
  enabled: { [strategyName: string]: boolean }
}
```

监控页在没有 `activeStrategy` 时，会列出所有 `enabled[k] === true` 的策略名。

## 完整最小响应示例

最小可用：

```json
{
  "usdc": 100.5,
  "accountName": "Alice"
}
```

推荐响应：

```json
{
  "usdc": 100.5,
  "accountName": "Alice",
  "activeMarket": { "displayName": "BTC 5m" },
  "lastTradeAt": 1762500000000,
  "upLocalSize": 0,
  "downLocalSize": 0,
  "wsStatus": {
    "user": true, "market": true, "chainlink": true, "binance": true
  },
  "strategy": { "state": "SCANNING", "activeStrategy": null },
  "strategyConfig": { "enabled": { "l1": true } },
  "pmPnl": {
    "todayPnl": 5.23,
    "todayCount": 7,
    "todayClosedCount": 5,
    "todayWins": 3,
    "todayWinRate": 0.6
  }
}
```

## 错误约定

- 端点不可用 → 不返回 `/api/state`，让连接失败（ECONNREFUSED）。监控会显示「连接已断开」
- 端点可用但内部异常 → 返回 5xx + 任意 body，监控会显示具体 status
- **不要**返回 200 + `{"error":"..."}`，监控会把它当成正常 state

## 性能建议

- 响应应在 **1 秒内**返回（监控默认 5 秒超时）
- 用 `lite=1` 时尽量精简（只返回上面字段，省略价格历史等）
- 可在内存里缓存 state 对象，每次 GET 直接序列化

## 接入示例

### Node.js

```ts
import { createServer } from "http";

const state = {
  usdc: 0,
  accountName: "MyBot",
  activeMarket: { displayName: "BTC 5m" },
  pmPnl: { todayPnl: 0, todayCount: 0, todayClosedCount: 0, todayWins: 0, todayWinRate: null },
  wsStatus: { user: true, market: true, chainlink: true, binance: true },
  strategy: { state: "SCANNING", activeStrategy: null },
  lastTradeAt: null,
};

createServer((req, res) => {
  if (req.url?.startsWith("/api/state")) {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(state));
    return;
  }
  res.writeHead(404);
  res.end();
}).listen(3456, () => console.log("bot api on :3456"));

// 你的策略代码持续更新 state 对象即可
```

### Python

```python
from http.server import BaseHTTPRequestHandler, HTTPServer
import json

state = {
    "usdc": 0,
    "accountName": "MyBot",
    "activeMarket": {"displayName": "BTC 5m"},
    "pmPnl": {"todayPnl": 0, "todayCount": 0, "todayClosedCount": 0, "todayWins": 0, "todayWinRate": None},
    "wsStatus": {"user": True, "market": True, "chainlink": True, "binance": True},
    "strategy": {"state": "SCANNING", "activeStrategy": None},
    "lastTradeAt": None,
}

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith("/api/state"):
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.end_headers()
            self.wfile.write(json.dumps(state).encode("utf-8"))
        else:
            self.send_response(404)
            self.end_headers()

HTTPServer(("localhost", 3456), Handler).serve_forever()
```

### Rust（核心思路）

用 `axum` / `actix-web` 暴露 `GET /api/state`，返回 `serde_json::json!({...})` 即可。

## 验证你的实现

机器人跑起来后用 curl 测：

```bash
curl http://localhost:3456/api/state?lite=1
```

确认返回 200 + 合法 JSON + 含 `usdc` 字段。

然后在监控页"⚙ 管理"加一行：

```
名称: MyBot
端口: 3456
```

5 秒内应该看到卡片显示数据。

## 兼容性 / 版本演进

- 本规范版本 **v1**
- 未来新增字段会**只增不删**（向后兼容）
- 字段重命名会保留旧字段至少 6 个月并打 deprecated warning

## 安全建议

- **只监听 `localhost`**，不要绑 `0.0.0.0`——这是只读 API 但仍然暴露账户信息
- 远程访问场景用 SSH 隧道（`ssh -L 3457:localhost:3456 user@vps`），不要直接开公网端口

## 反馈

发现规范不清晰、字段缺失、有更好的建议？提 issue：
https://github.com/<你的用户名>/polymarket-monitor/issues
