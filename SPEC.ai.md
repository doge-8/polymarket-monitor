# Polymarket Monitor API — AI Spec

Machine-readable spec for AI coding tools (Claude/Cursor/Copilot) to implement compatible bot endpoints.

If a user asks you to "make my Polymarket bot integrate with polymarket-monitor", read this file and follow it exactly.

## Required endpoint

```
GET /api/state[?lite=1]
HOST: localhost:<USER_DEFINED_PORT>
RESPONSE: 200 application/json
```

The bot MUST listen on localhost only. Query params can be ignored. Response must be valid JSON.

## Response schema (TypeScript)

```ts
type StateResponse = {
  // ── REQUIRED ──
  usdc: number | null;                    // USDC balance, dollar value (not wei)

  // ── RECOMMENDED ──
  accountName?: string;
  lastTradeAt?: number | null;            // ms unix timestamp
  upLocalSize?: number;                   // current "up"-side position size
  downLocalSize?: number;                 // current "down"-side position size

  activeMarket?: {
    displayName: string;                  // e.g. "BTC 5m" — monitor reads this
    key?: string;                         // e.g. "btc-5m"
    symbol?: string;                      // e.g. "btc"
    period?: string;                      // e.g. "5m"
  };

  wsStatus?: {
    user: boolean;
    market: boolean;
    chainlink: boolean;
    binance: boolean;
  };
  // Bot may set unused-WS fields to true permanently; monitor treats all-true as healthy.

  pmPnl?: {
    todayPnl: number | null;              // today's net PnL in USDC (CST timezone)
    todayCount: number | null;            // today's total trade count (incl. open positions)
    todayClosedCount: number | null;      // today's closed trade count
    todayWins: number | null;             // today's profitable closed trades
    todayWinRate: number | null;          // 0..1, derived from wins/closed
  };

  strategy?: {
    state: string;                        // e.g. "SCANNING" | "BUYING" | "HOLDING"
    activeStrategy: string | null;        // e.g. "l1" or null
  };

  strategyConfig?: {
    enabled: { [strategyName: string]: boolean };
  };

  usdcAllowanceStatus?: string;           // "已授权" | "未授权"

  // ── OPTIONAL: any other fields are tolerated and ignored by monitor ──
  [key: string]: unknown;
};
```

## Field semantics

| Field | What monitor displays |
|---|---|
| `usdc` | "USDC: $123.45" or gray "—" if null |
| `accountName` | Card title (falls back to `accounts.json` name) |
| `activeMarket.displayName` | Blue tag next to account name |
| `lastTradeAt` | "Last trade: 5m ago" |
| `upLocalSize` / `downLocalSize` | Position display |
| `wsStatus` | Cards turn warning-yellow if any field is false |
| `pmPnl.todayPnl` | "Today PnL: +$5.23" colored green/red |
| `pmPnl.todayCount` | "7 trades" |
| `pmPnl.todayWins` / `todayClosedCount` | "Win rate: 60% (3/5)" |
| `strategy.state` + `activeStrategy` | "L1·HOLDING" or "SCANNING" |
| `strategyConfig.enabled` | When no `activeStrategy`, lists enabled strategies |

Total win rate aggregation across accounts uses `sum(todayWins) / sum(todayClosedCount)` (not averaged percentage). Provide BOTH `todayWins` and `todayClosedCount` for accurate aggregation.

## Error contract

- Endpoint unreachable → ECONNREFUSED. Monitor shows "连接已断开".
- Endpoint reachable but internal error → return 5xx with any body. Monitor shows the status code.
- DO NOT return 200 with `{"error": "..."}` — monitor will treat it as normal state.

## Performance

- Response in <1s (monitor default 5s timeout).
- `lite=1` callers want minimum payload. Keep it under ~5KB. Drop price history arrays etc.
- Cache state in memory and serialize on each GET.

## Minimal valid response

```json
{ "usdc": 100.5 }
```

Monitor will display the bot but with most fields as "—".

## Recommended response

```json
{
  "usdc": 100.5,
  "accountName": "MyBot",
  "activeMarket": { "displayName": "BTC 5m" },
  "lastTradeAt": 1762500000000,
  "upLocalSize": 0,
  "downLocalSize": 0,
  "wsStatus": { "user": true, "market": true, "chainlink": true, "binance": true },
  "strategy": { "state": "SCANNING", "activeStrategy": null },
  "strategyConfig": { "enabled": { "myStrategy": true } },
  "pmPnl": {
    "todayPnl": 5.23,
    "todayCount": 7,
    "todayClosedCount": 5,
    "todayWins": 3,
    "todayWinRate": 0.6
  }
}
```

## Implementation checklist for AI

When implementing:

1. Add HTTP server listening on a user-configurable port (default suggestion: 3456+).
2. Bind to `localhost` / `127.0.0.1` only (never `0.0.0.0`).
3. Maintain an in-memory `state` object that your trading logic updates.
4. Handle `GET /api/state` (with or without query params): return JSON.
5. For other paths return 404.
6. No CORS headers needed.
7. No authentication needed (monitor uses local proxy).

## Verification

```bash
curl http://localhost:<PORT>/api/state?lite=1
```

Must return 200, valid JSON, and contain at minimum `usdc` field.

Then user adds `{ "name": "...", "port": <PORT> }` to monitor's `accounts.json` (or via UI).

## Versioning

- Spec version: **1**
- Backward compatible: new fields added, never removed.
- Renames keep deprecated alias for 6+ months.
