const curl = 'curl -sS --fail-with-body -b "$JAR" -c "$JAR"';
const get = path => `${curl} "$BASE${path}"`;
const post = path => `${curl} -X POST -H "Origin: $BASE" \\\n  "$BASE${path}"`;
const postJson = (path, input) => `${post(path)} \\\n  -H 'Content-Type: application/json' --data ${input}`;
const jsonArg = value => `'${JSON.stringify(value, null, 2)}'`;

const viewQuery = "symbol=BTC%2FUSD&interval=1&indicators=sma20";
const snapshotId = "70c3427f-6d65-46eb-89bd-e60b0027be4f";
const streamId = "6a521c1d-713b-47cd-9082-813d3a705ff9";
const screenId = "1b4eaf82-c66d-42f0-bf31-8d66083fc5c7";
const backtestId = "3e2515b1-6ac6-4885-92d9-6213ba4627e1";
const sampleBar = {
  time: 1783591200,
  open: 100.89,
  high: 101.19,
  low: 100.79,
  close: 100.99,
  complete: true,
  sma20: 100.895,
};
const chartExcerpt = {
  schema: "market-chart.v1",
  symbol: "BTC/USD",
  source: "provider",
  intervalMinutes: 1,
  streamId,
  revision: 42,
  candles: [sampleBar],
};
const backtestPlan = {
  mode: "backtest",
  strategy: "channel",
  symbols: ["BTC/USD"],
  interval: 1440,
  bars: 120,
  feeBps: 10,
  dateRange: { from: "2026-09-13", to: "2026-10-09" },
};
const screenPlan = {
  ...backtestPlan,
  mode: "screen",
  dateRange: { from: "2026-09-01", to: "2026-09-21" },
};
const equityPlan = {
  mode: "screen",
  strategy: "equityHighVolume",
  universe: "NIFTY500",
  highWeeks: 52,
  withinPct: 5,
  volumePeriod: 20,
  minVolumeMultiple: 2,
  session: "today",
};
const backtestExcerpt = {
  id: backtestId,
  source: "Twelve Data",
  plan: backtestPlan,
  rows: [{
    symbol: "BTC/USD",
    returnPct: -5.8056972914521054,
    buyHoldPct: 6.824991822454929,
    metrics: { closedTrades: 1 },
    trades: [{ entryTime: 1790035200, entryPrice: 86620.01, exitTime: 1791504000, exitPrice: 81754.46 }],
  }],
};

export const referenceSections = [
  {
    id: "session",
    title: "Session and access",
    summary: "The workspace API uses a session cookie. The server holds the Twelve Data key and uses the provider’s REST and WebSocket APIs for market observations.",
    operations: [
      {
        title: "Open a hosted workspace",
        method: "POST",
        path: "/api/v1/workspace/session",
        status: 200,
        description: "Start or resume the workspace. The initial response sets the Secure, HttpOnly, SameSite=Lax cookie `__Host-td-workspace`.",
        request: [
          'BASE="https://12data.sarthakshipsai.com"',
          'JAR="$(mktemp)"',
          post("/api/v1/workspace/session"),
        ].join("\n"),
        response: { ready: true },
        parameters: [
          ["Origin", "header", "Send the exact HTTPS origin on every hosted write, without a trailing slash."],
          ["Cookie", "header", "Reuse the same cookie jar for every hosted request, including reads. A same-origin browser handles this automatically."],
        ],
      },
    ],
    notes: [
      "Run the shell examples in order as needed, keeping `BASE` and `JAR` in the same terminal. The examples use `curl` and `jq`. The excerpts omit some fields and may use sample values or IDs.",
      "Hosted sessions expire after 30 minutes of inactivity. Chart selection, snapshot IDs and saved research run IDs belong to their originating session.",
      "For a local checkout, run `npm start` in `app/` and set `BASE=http://127.0.0.1:4182` and `JAR=$(mktemp)`, then start with the connect call. Configure `TWELVE_DATA_API_KEY` on the server for market data and sign in to the Codex CLI on that machine for free-form analyst replies.",
    ],
    links: [{ label: "Twelve Data provider documentation", href: "https://twelvedata.com/docs/" }],
  },
  {
    id: "chart",
    title: "Chart and snapshots",
    summary: "Connect a listing, read a chart frame and capture the exact revision used for a reading. The workspace builds chart bars from Twelve Data history and available quotes, and computes built-in indicators on those candles.",
    operations: [
      {
        title: "Connect a listing",
        method: "POST",
        path: "/api/v1/connect",
        status: 200,
        description: "Load the chosen listing’s base history. Live quotes follow when available. Check `provider.readyIntervals` and any `initialIntervalError`.",
        request: post("/api/v1/connect?symbol=BTC%2FUSD"),
        response: { provider: { symbol: "BTC/USD", state: "Subscribed · awaiting tick", readyIntervals: [1] } },
        parameters: [
          ["symbol", "query · required", "One instrument, optionally qualified as `ticker@MIC` or `ticker:exchange`."],
          ["daily", "query · boolean", "Set `true` for a listing with daily or longer history."],
          ["initialInterval", "query · minutes", "Prefetch one native interval. Confirm that it’s ready before reading it."],
        ],
      },
      {
        title: "Read the current frame",
        method: "GET",
        path: "/api/v1/chart",
        status: 200,
        description: "Read candle data, studies and the visible range. Save `streamId` and `revision` together to identify this chart frame.",
        request: `CHART_QUERY="${viewQuery}"\nCHART=$(${get("/api/v1/chart?$CHART_QUERY")})\nprintf '%s\\n' "$CHART" | jq .`,
        response: chartExcerpt,
        parameters: [
          ["symbol", "query · string", "Use the connected listing."],
          ["interval", "query · minutes", "Use `1` for one minute, `60` for one hour or `1440` for one day. To load a native interval, call `GET /api/v1/history` with the same symbol and interval first."],
          ["from, to", "query · Unix seconds", "Optional inclusive candle-open bounds."],
          ["indicators", "query · list", "Comma-separated built-in study IDs such as `sma20,rsi14`."],
        ],
      },
      {
        title: "Capture that frame",
        method: "POST",
        path: "/api/v1/snapshot",
        status: 201,
        description: "Repeat the chart query with its exact revision and producer ID. Use the returned `id` to pin later analysis or `url` to retrieve the evidence.",
        request: [
          'REVISION=$(printf \'%s\' "$CHART" | jq -er .revision)',
          'STREAM_ID=$(printf \'%s\' "$CHART" | jq -er .streamId)',
          `SNAPSHOT=$(${post("/api/v1/snapshot?$CHART_QUERY&revision=$REVISION&streamId=$STREAM_ID")})`,
          'SNAPSHOT_ID=$(printf \'%s\' "$SNAPSHOT" | jq -er .id)',
          'printf \'%s\\n\' "$SNAPSHOT" | jq .',
        ].join("\n"),
        response: {
          id: snapshotId,
          url: "/api/v1/snapshots/" + snapshotId,
          chart: { symbol: "BTC/USD", streamId, revision: 42 },
        },
        parameters: [
          ["revision", "query · required for live", "Use the exact revision from the frame. If it expires, read a fresh frame and retry."],
          ["streamId", "query · UUID", "Echo the producer ID from the same frame."],
          ["snapshot", "query · UUID", "To crop an existing capture, supply its ID and optional `from`, `to` or `zone`. The saved revision is inherited."],
        ],
      },
      {
        title: "Retrieve the capture",
        method: "GET",
        path: "/api/v1/snapshots/{id}",
        status: 200,
        description: "Read back the saved chart in the session that captured it. The response is a `market-chart.v1` object.",
        request: get("/api/v1/snapshots/$SNAPSHOT_ID"),
        response: chartExcerpt,
        parameters: [["id", "path · UUID", "The ID returned by the capture request."]],
      },
      {
        title: "Read the selected viewport",
        method: "GET",
        path: "/api/v1/workspace",
        status: 200,
        description: "Read the latest viewport registered by the chart UI in this workspace. An API client can register a view with `POST /api/v1/workspace` and the chart query.",
        request: `${post("/api/v1/workspace?$CHART_QUERY")} > /dev/null\n${get("/api/v1/workspace")}`,
        response: { symbol: "BTC/USD", intervalMinutes: 1, revision: 42, visibleRange: { from: 1783591200, to: 1783591200 } },
      },
    ],
    notes: [
      "Times are Unix seconds. Daily, weekly and monthly candle timestamps use exchange trading dates encoded at midnight UTC.",
      "A live response can include a forming candle. Use the `complete` field when making decisions about closed bars.",
    ],
    links: [{ label: "Twelve Data historical time series", href: "https://twelvedata.com/docs/market-data/time-series" }],
  },
  {
    id: "stream",
    title: "Live events",
    summary: "The workspace publishes Server-Sent Events from the chart engine. When the connected listing supports streaming, the server uses Twelve Data price ticks to keep the chart current.",
    operations: [
      {
        title: "Subscribe to chart events",
        method: "GET",
        path: "/api/v1/stream",
        status: 200,
        description: "Open a persistent stream for the connected listing and loaded interval. A `frame` replaces the series. An `update` carries candle upserts ordered by time.",
        request: `${curl} --no-buffer "$BASE/api/v1/stream?${viewQuery}"`,
        responseLabel: "Illustrative SSE excerpt",
        response: [
          "event: frame",
          "data: " + JSON.stringify({ symbol: "BTC/USD", streamId, revision: 42, candles: [sampleBar] }),
          "",
          "event: update",
          "data: " + JSON.stringify({ streamId, baseRevision: 42, revision: 44, firstTime: sampleBar.time, bars: [{ ...sampleBar, close: 101.02 }] }),
        ].join("\n"),
        parameters: [
          ["symbol, interval", "query", "Use the same listing and interval as your chart frame."],
          ["indicators", "query · list", "Use the chart’s built-in indicator IDs to include updated study values."],
        ],
      },
    ],
    notes: [
      "Apply an update only when its `streamId` matches your retained frame and its `baseRevision` equals your retained revision. Replace bars by `time`, drop bars before `firstTime`, and retain the update’s revision. Reconnect for a fresh frame after an epoch change or a missed update.",
      "Close the stream client when finished. Use `POST /api/v1/disconnect` with the same cookie and Origin to pause the workspace feed.",
    ],
    links: [{ label: "Twelve Data price WebSocket", href: "https://twelvedata.com/docs/websocket/websocket-getting-started" }],
  },
  {
    id: "analyst",
    title: "Analyst requests",
    summary: "Turn a question into a reviewable research plan or ask about evidence already saved in the workspace. The configured analyst handles free-form prompts. The workspace validates plans and computes results separately.",
    operations: [
      {
        title: "Draft a research plan",
        method: "POST",
        path: "/api/v1/research/plan",
        status: 200,
        description: "Returns a validated `plan` for review or a `question` asking for clarification. Supported Nifty 500 prompts can be parsed directly. Free-form planning uses the configured analyst.",
        request: postJson("/api/v1/research/plan", jsonArg({
          question: "Backtest the daily Donchian breakout on BTC/USD over 120 completed bars with 5 basis points per side.",
        })),
        response: { plan: backtestPlan },
        parameters: [
          ["question", "JSON · required", "Research request, up to 2,000 characters."],
          ["clarification", "JSON · string", "Optional follow-up, up to 3,200 characters."],
          ["priorPlan", "JSON · object", "A previous validated plan to amend."],
        ],
      },
      {
        title: "Ask about a saved chart",
        method: "POST",
        path: "/api/v1/research/chart",
        status: 200,
        description: "Ground a model reply in a fixed capture. The workspace may fetch additional Twelve Data observations scoped to the saved listing.",
        request: `jq -n --arg id "$SNAPSHOT_ID" \\\n  '{snapshotId: $id, question: "What does the latest completed candle show?", historical: true}' | \\\n  ${postJson("/api/v1/research/chart", "@-")}`,
        response: { title: "The candle closed higher", body: "The completed candle closed above its open.", facts: [["Status", "Completed"]], text: "The candle closed higher\n\nThe completed candle closed above its open.\n\nStatus: Completed" },
        parameters: [
          ["snapshotId, question", "JSON · required", "The capture ID and a question up to 8,000 characters."],
          ["historical", "JSON · boolean", "Set `true` to limit additional provider observations to history."],
          ["anchor", "JSON · Unix seconds", "If provided, must match the final visible candle’s timestamp."],
        ],
      },
      {
        title: "Ask about a research result",
        method: "POST",
        path: "/api/v1/research/chat",
        status: 200,
        description: "Use the `RUN_ID` created in Backtests and saved runs to give the analyst context. Some questions about stored figures are answered directly. Free-form replies use the configured analyst.",
        request: `jq -n --arg id "$RUN_ID" \\\n  '{runId: $id, consent: true, question: "How many closed trades were there?"}' | \\\n  ${postJson("/api/v1/research/chat", "@-")}`,
        response: { text: "There was one closed trade in this run.", source: "Twelve Analyst", runId: backtestId },
        parameters: [
          ["question, consent", "JSON · required", "Provide a question up to 2,400 characters and set `consent` to `true` after confirmation."],
          ["runId", "JSON · UUID", "Use a saved run from this session. Omit for general questions."],
          ["zone", "JSON · string", "Optional supported display timezone, such as `UTC`."],
        ],
      },
    ],
    notes: [
      "Both answer endpoints accept optional `conversation` objects with `role` and `text`. The server uses the last six messages.",
      "Submit a reviewed plan to `POST /api/v1/research/run` to evaluate it. A plan without a run has no measured results.",
    ],
  },
  {
    id: "patterns",
    title: "Pattern scans",
    summary: "The workspace detects candlestick patterns and formation candidates from completed native candles. It uses retained or Twelve Data time-series history and computes the matches directly.",
    operations: [
      {
        title: "Scan completed candles",
        method: "POST",
        path: "/api/v1/pattern-scan",
        status: 200,
        description: "Scan one or more intervals using a common historical cutoff. Inspect each interval’s status and number of examined candles before using the evidence.",
        request: post("/api/v1/pattern-scan?symbol=BTC%2FUSD&intervals=15,60&lookback=80&name=doji"),
        response: {
          symbol: "BTC/USD",
          cutoff: 1783591200,
          lookback: 80,
          requestedPattern: "doji",
          results: [{ interval: 15, status: "ok", examined: 80, latest: null, recent: null, strongest: null }],
        },
        parameters: [
          ["symbol", "query · required", "Use the connected listing or the listing in the saved chart."],
          ["intervals", "query · list", "Distinct comma-separated intervals in minutes. Defaults to `15,60,240,1440`."],
          ["lookback", "query · integer", "Set a limit of 1–500 completed candles per interval. Defaults to 80."],
          ["name", "query · string", "Filter by a name such as `doji`, `bullish engulfing` or `triangle`."],
          ["snapshot", "query · UUID", "Use a saved chart in the same session to bound eligible history."],
          ["start, cutoff", "query · Unix seconds", "Earliest eligible candle open and latest eligible candle close."],
        ],
      },
    ],
    notes: [
      "An `unavailable` or `skipped` interval indicates a data gap or provider limit. A successful interval can still have no match.",
    ],
  },
  {
    id: "screener",
    title: "Screeners",
    summary: "Evaluate either strategy signals on selected listings or high and volume conditions across the Nifty 500. A screen returns observations about the tested session and its data coverage.",
    operations: [
      {
        title: "Screen selected instruments",
        variant: "symbols",
        method: "POST",
        path: "/api/v1/research/run",
        status: 201,
        description: "Evaluate a supported rule across up to six instruments. The example finds a Bitcoin breakout on the September 21 close.",
        request: postJson("/api/v1/research/run", jsonArg(screenPlan)),
        response: {
          plan: screenPlan,
          rows: [{
            symbol: "BTC/USD",
            signal: "Entry signal",
            to: 1789948800,
          }],
        },
        parameters: [
          ["mode, strategy", "JSON · required", "Use `screen` and choose `channel`, `rsi` or `custom`."],
          ["symbols, interval", "JSON · required", "Choose 1–6 listing IDs and an interval in minutes."],
          ["dateRange", "JSON · object", "Optional inclusive exchange trading dates for daily bars."],
        ],
      },
      {
        title: "Screen the Nifty 500",
        variant: "nifty500",
        method: "POST",
        path: "/api/v1/research/run",
        status: 201,
        description: "Submit the explicit high and volume filters. The workspace evaluates the selected NSE session from Twelve Data quotes and history, and reports coverage alongside the matches.",
        request: postJson("/api/v1/research/run", jsonArg(equityPlan)),
        response: {
          id: screenId,
          kind: "equityHighVolume",
          status: "no-session",
          sessionDate: "2026-12-13",
          matches: [],
          coverage: { total: 500, evaluated: 0, missing: 500 },
        },
        parameters: [
          ["mode, strategy, universe", "JSON · required", "Use `screen`, `equityHighVolume` and `NIFTY500`."],
          ["highWeeks, withinPct", "JSON · required", "Look back 1–52 calendar weeks and set the maximum percent below the high, from 0 to under 100."],
          ["volumePeriod, minVolumeMultiple", "JSON · required", "Compare the selected session’s volume with the mean of 2–200 prior sessions. The minimum multiple must be above 0 and at most 100."],
          ["session", "JSON · enum", "Use `today` for today’s NSE session, or `latest` for the latest completed session."],
        ],
      },
    ],
    notes: [
      "A full Nifty 500 screen can consume hundreds of provider credits. Check your quota before requesting the latest completed session.",
      "Read saved screen results using the same run endpoint as backtests. Check `coverage.evaluated`, `coverage.missing` and the session date before interpreting a Nifty 500 result.",
    ],
    links: [{ label: "Twelve Data quote fields", href: "https://twelvedata.com/docs/market-data/quote" }],
  },
  {
    id: "backtest",
    title: "Backtests and saved runs",
    summary: "Submit a structured plan to simulate long-only rules on completed candles. The engine evaluates signals at candle close, models fills at the next available open and reports the trade log, return, drawdown and buy-and-hold comparison.",
    operations: [
      {
        title: "Run a backtest",
        method: "POST",
        path: "/api/v1/research/run",
        status: 201,
        description: "Send the plan itself as JSON. The workspace reads the required Twelve Data history and runs the rules deterministically. A saved result may contain errors for individual symbols.",
        request: [
          `RUN=$(${postJson("/api/v1/research/run", jsonArg(backtestPlan))})`,
          'RUN_ID=$(printf \'%s\' "$RUN" | jq -er .id)',
          'printf \'%s\\n\' "$RUN" | jq .',
        ].join("\n"),
        response: backtestExcerpt,
        parameters: [
          ["mode, strategy", "JSON · required", "Use `backtest` and choose `channel`, `rsi` or `custom`. A custom strategy requires `rules.entry` and `rules.exit`."],
          ["symbols, interval", "JSON · required", "Choose 1–6 listing IDs and a supported interval in minutes."],
          ["bars, feeBps", "JSON · required", "Set 2–1,000 test bars and a fee from 0–100 basis points per side."],
          ["dateRange", "JSON · object", "Optional inclusive `from` and `to` exchange trading dates for daily bars. Takes precedence over the test bar count."],
          ["slippageBps, sizing", "JSON · optional", "Specify up to 100 basis points of slippage per side, or fixed sizing with `capital` and `units`."],
        ],
      },
      {
        title: "Retrieve a saved run",
        method: "GET",
        path: "/api/v1/research/runs/{id}",
        status: 200,
        description: "Read a saved screen or backtest with its inputs and result. Use the session that created the run.",
        request: get("/api/v1/research/runs/$RUN_ID"),
        response: backtestExcerpt,
        parameters: [["id", "path · UUID", "The ID returned by the run request."]],
      },
    ],
    notes: [
      "For repeatable windows, supply explicit daily trading dates, costs and sizing. Compare the resulting evidence across runs to detect differences in provider history.",
    ],
  },
  {
    id: "errors",
    title: "Errors and retries",
    summary: "HTTP failures return a JSON object with an `error` message. A successful scan or research response can also include partial results.",
    operations: [
      {
        title: "Expired or unknown snapshot",
        method: "GET",
        path: "/api/v1/snapshots/{id}",
        status: 404,
        description: "A capture can exceed retention or belong to another session. Check which cookie was used, then recapture if needed.",
        request: get("/api/v1/snapshots/00000000-0000-4000-8000-000000000000"),
        response: { error: "Snapshot expired or unknown." },
      },
    ],
    notes: [
      "`400` Review the requested symbol, interval, time bounds or JSON fields. Research POSTs require `Content-Type: application/json` and return `415` for other media types.",
      "`403` Check the exact hosted Origin and any provider-access error in the response.",
      "`409` Load the chart interval if needed. If the snapshot revision has expired, read the chart again and capture its new revision.",
      "`429` or `503` Observe `Retry-After` when present. The hosted server can be busy or enforcing workspace limits.",
    ],
  },
  {
    id: "mcp",
    title: "Local MCP",
    summary: "A local workspace exposes read-only MCP tools for the selected viewport, market sessions, saved snapshots and stored research runs. Hosted browser workspaces use the session-scoped HTTP interface above.",
    operations: [
      {
        title: "Check a local MCP connection",
        method: "GET",
        path: "/api/v1/agent-connection",
        status: 200,
        description: "Check the endpoint, transport and supported revisions before configuring an MCP client for the local process.",
        request: 'curl -sS --fail-with-body "http://127.0.0.1:4182/api/v1/agent-connection"',
        response: { enabled: true, endpoint: "/mcp", transport: "streamable-http", scope: "workspace", auth: "none" },
      },
    ],
    notes: [
      "Tools include `read_visible_chart`, `read_market_sessions`, `read_chart_snapshot` and `read_strategy_run`.",
    ],
    links: [{ label: "MCP setup and compatibility", href: "https://github.com/sarthakshipsai/twelve-data-chart-workspace/blob/main/app/MCP.md" }],
  },
];
