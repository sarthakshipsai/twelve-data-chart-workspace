# Agent HTTP API

Use the workspace API to read a chart, freeze an exact revision, scan closed candles, or run a structured screen or backtest. The server uses Twelve Data for market history and live prices. The `/api/v1` routes belong to this application and use its server-side market-data credentials. The workspace computes indicators, pattern evidence and backtest results from the available data.

[Web reference](https://12data.sarthakshipsai.com/developers.html) · [Agent API workspace](https://12data.sarthakshipsai.com/data.html#agent-api) · [Hosted OpenAPI JSON](https://12data.sarthakshipsai.com/agent-api.json) · [OpenAPI source](public/agent-api.json)

## Start a workspace session

- **Hosted HTTPS** — Send `POST /api/v1/workspace/session` with an empty body and an `Origin` header matching the exact workspace origin, such as `https://12data.sarthakshipsai.com`. Keep the `__Host-td-workspace` cookie from `Set-Cookie` for every subsequent request to that origin. Send the same `Origin` on every write. The cookie is Secure, HttpOnly and SameSite=Lax. A same-origin browser request handles it automatically. A CLI needs a cookie jar or can keep the cookie in memory.
- **Local loopback** — In `app/`, run `npm start` and use `http://127.0.0.1:4182`. Begin with the connect request below. Configure `TWELVE_DATA_API_KEY` in the server environment or `app/.env` for provider data. Install the Codex CLI and run `codex login` on the machine running the server if you want model-backed replies. [Local setup and release](README.md)

In hosted mode, the chart selection, snapshots and research runs belong to the session that created them. Sessions expire after 30 minutes of inactivity. A different session gets `404` for a saved ID. Retention is in memory and bounded by recent snapshots and runs.

## Connect, read and freeze a chart

| Operation | Request and result |
| --- | --- |
| Connect or switch listings | `POST /api/v1/connect?symbol=BTC%2FUSD` with an empty body. Use `daily=true` for a daily-only listing. Add `initialInterval` in minutes to prefetch another interval. Check `provider.readyIntervals` and any `initialIntervalError`. |
| Read the feed | `GET /api/v1/feed` returns `provider.symbol`, `provider.state` and `provider.readyIntervals` when a listing is selected. |
| Load and read a chart interval | `GET /api/v1/history?symbol=BTC%2FUSD&interval=60` loads a native interval. `GET /api/v1/chart?symbol=BTC%2FUSD&interval=60` returns its `candles`, `visibleRange`, `streamId` and `revision`. Add `from` and `to` as inclusive candle-open times to select a range. |
| Read the selected view | `GET /api/v1/workspace` reads the last viewport registered in this workspace. The chart UI registers its viewport as you use it. An API client can select a viewport with `POST /api/v1/workspace` and the same chart query, or with `snapshot` and optional `from`, `to` and `zone`. |
| Freeze a revision | `POST /api/v1/snapshot` with the same query as your chart read plus the exact `revision` from that response. Echo `streamId` from the same response to bind the request to its producer. An empty body returns `201` with `{id, url, chart}`. Read a fresh frame and retry if the revision or producer has expired. |
| Read the saved chart | `GET /api/v1/snapshots/{id}`, or use the returned `url` under the same origin. To save a smaller view, send `POST /api/v1/snapshot?snapshot=ID&from=…&to=…`. The subview inherits the original candle values, studies and revision. |
| Follow updates or pause | `GET /api/v1/stream` with the same symbol and interval streams chart frames and candle updates. `POST /api/v1/disconnect` with an empty body pauses the connection. |

Intervals are in minutes. A daily interval is `1440`. Timestamps are Unix seconds. Daily and longer candle timestamps encode exchange trading dates at midnight UTC.

Run this with Node.js 22.12 or later. Set `WORKSPACE_URL=http://127.0.0.1:4182` in the shell to use the local server. The example opens a session when hosted, captures a live revision and verifies the saved response.

```sh
node --input-type=module <<'NODE'
import assert from "node:assert/strict";

const url = new URL(process.env.WORKSPACE_URL ?? "https://12data.sarthakshipsai.com");
const hosted = url.protocol === "https:";
let cookie;

async function request(path, method = "GET") {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (hosted && method === "POST") headers.Origin = url.origin;
  const response = await fetch(new URL(path, url.origin), {
    method, headers, redirect: "error",
  });
  const issued = response.headers.getSetCookie()
    .find(value => value.startsWith("__Host-td-workspace="));
  if (issued) cookie = issued.split(";", 1)[0];
  const data = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(data.error ?? path), { status: response.status });
  }
  return data;
}

if (hosted) {
  await request("/api/v1/workspace/session", "POST");
  assert.ok(cookie, "Expected a workspace cookie");
}
const view = new URLSearchParams({ symbol: "BTC/USD", interval: "1", indicators: "sma20" });
await request("/api/v1/connect?" + new URLSearchParams({ symbol: view.get("symbol") }), "POST");

let saved;
for (let attempt = 0; attempt < 3; attempt++) {
  const frame = await request("/api/v1/chart?" + view);
  const capture = new URLSearchParams(view);
  capture.set("streamId", frame.streamId);
  capture.set("revision", String(frame.revision));
  try {
    saved = await request("/api/v1/snapshot?" + capture, "POST");
    assert.equal(saved.chart.revision, frame.revision);
    assert.deepEqual(saved.chart.candles, frame.candles);
    break;
  } catch (error) {
    if (error.status !== 409 || attempt === 2) throw error;
  }
}

const replay = await request(saved.url);
assert.deepEqual(replay, saved.chart);
console.log({ id: saved.id, symbol: replay.symbol, revision: replay.revision, bars: replay.candles.length });
await request("/api/v1/disconnect", "POST");
NODE
```

## Scan patterns and run research

- **Pattern scan** — Send `POST /api/v1/pattern-scan?symbol=BTC%2FUSD&intervals=15,60&lookback=80&name=doji` with an empty body. The scan uses completed candles. `lookback` accepts 1–500 candles per interval. An optional same-session `snapshot` supplies a historical ceiling. Optional `start` and `cutoff` bound eligible candle opens and closes. Check the status of each interval in `results`. Formation matches are candidates.
- **Draft a plan** — Send `POST /api/v1/research/plan` with `Content-Type: application/json` and `{"question":"…"}`. The response is `{"plan":{…}}` or `{"question":"…"}` for clarification. Optional `clarification` and `priorPlan` supply context. Supported Nifty 500 requests can be parsed directly. Free-form planning uses the configured analyst model.
- **Execute a plan** — Send the plan itself to `POST /api/v1/research/run` as JSON. The engine evaluates completed candles and models fills at the next available open on backtests. The response is `201` with a saved `id` and either per-symbol `rows` or Nifty 500 `matches` and `coverage`. Inspect row errors and coverage before interpreting the totals. Uncached data can consume Twelve Data credits.
- **Read a run** — Use `GET /api/v1/research/runs/{id}` in the originating session. This returns the stored inputs and results, including the methodology and underlying evidence where available.

A minimal backtest request body for `POST /api/v1/research/run` follows.

```json
{
  "mode": "backtest",
  "strategy": "channel",
  "symbols": ["BTC/USD"],
  "interval": 1440,
  "bars": 120,
  "feeBps": 5
}
```

The OpenAPI schema includes the `channel` and `rsi` strategies, `custom` entry and exit rules, inclusive daily `dateRange`, fixed `sizing` and `slippageBps`. The Nifty 500 `equityHighVolume` screen has its own inputs and reports the evaluated session and coverage.

## Ask for an analyst answer

- Send JSON `{"snapshotId":"…","question":"…"}` to `POST /api/v1/research/chart`. Optional `anchor` pins the response to the last visible candle. Set `historical:true` to limit additional data to history. The reply includes `text` and can include structured `facts` drawn from the saved chart and scoped provider data.
- Send JSON `{"question":"…","consent":true,"runId":"…"}` to `POST /api/v1/research/chat`. Include the run ID to ground the response in a saved result. Omit it for a general research question. Both answer endpoints accept `conversation` entries shaped as `{"role":"user","text":"…"}` or `{"role":"assistant","text":"…"}`.

These answer endpoints depend on the configured analyst for free-form requests. Research chat can answer some questions directly from stored figures. You can read charts, capture revisions, scan patterns and run explicit research plans with the HTTP API independently of the analyst.

For local desktop clients, the workspace also offers a read-only MCP bridge for active viewports and retained data. [MCP developer reference](MCP.md)
