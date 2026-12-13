# Twelve Data Chart Workspace

Chart live markets, ask what happened on a specific candle, and turn a trading idea into a screen or backtest. The chart, Twelve Analyst, and the agent API share the same candle evidence. A frozen view links the prices, indicator readings, drawings, and cutoff behind an answer together.

**[Open the hosted workspace](https://12data.sarthakshipsai.com/)** · [Research Chat](https://12data.sarthakshipsai.com/research-chat.html) · [Benchmark](https://12data.sarthakshipsai.com/benchmark.html)

An independent hackathon project built on Twelve Data. The chart engine is written from scratch in JavaScript and Canvas 2D.

## Judge walkthrough

1. **Study and annotate.** In Charts, open **Twelve Analyst** and send `Plot EMA20 and mark the visible high and low.` Then send `Add RSI 14`. The EMA and marked levels appear on the price chart. RSI opens in its own pane. Select a closed candle to see the values and any recognized candle pattern at that point.
2. **Inspect the viewport.** Scroll over the candles to zoom time, drag to pan, and drag the right-hand scale to change the price range. Use **Fit price** to reset the scale. Use **Save chart view** to capture a frozen window and its evidence from the same hosted workspace.
3. **Run an equity screen.** Open **Research Chat → Screen** and enter `Nifty 500 stocks with LTP within 5% of their 52-week high and today's volume at least 1.5 times the 20-day average volume`. Review the two filters, then choose **Run screen**. On weekends and NSE holidays, choose **Use latest completed session** to request a dated result. Twelve Data lists NSE as an end-of-day feed. The report labels a published close, uses the previous 20 completed NSE sessions for average volume, and shows incomplete coverage when data or credits run out. The bundled NSE trading calendar covers 2025 and 2026.
4. **Review the measurements.** Open **Benchmark** for the comparison with six other chart implementations and downloadable results. The first nonempty chart appeared in a median 155 ms at normal speed and 488 ms at 4× CPU throttling in controlled Chrome loopback runs. Device, network, and provider performance vary. [Methodology and reproduction](app/BENCHMARK.md)

The hosted demo keeps each browser’s chart selection, snapshots, and run reports in its own workspace. Conversations and drafts are stored in that browser. Snapshots and full reports can expire from server memory.

## Run locally

Requires Node.js 22.12 or later. The app runs without installing npm packages.

```sh
cd app
test -e .env || cp .env.example .env
npm start
```

Open [localhost:4182](http://127.0.0.1:4182/). Add your own Twelve Data key in **Data tools → Data connection**, or set `TWELVE_DATA_API_KEY` in the ignored `app/.env` before starting. Exchange access, live updates, and usage limits depend on the key’s plan. The standalone chart example uses a labeled integration fixture. Live charts and research in your checkout fetch market observations with your own key.

For optional free-form replies, install the Codex CLI, put `codex` on your PATH, and authenticate it locally with `codex login`. Built-in chart commands and supported screen and backtest plans run locally. [App setup and feature guide](app/README.md)

## Code and interfaces

| Area | Where to start |
| --- | --- |
| Canvas chart library and public TypeScript types | [chart-engine](app/public/chart-engine/) · [Embedding guide](app/CHART-LIBRARY.md) |
| Twelve Data REST history and streaming adapters | [chart-service.mjs](app/chart-service.mjs) |
| Deterministic research and NSE screening | [strategy-service.mjs](app/strategy-service.mjs) · [equity-high-volume.mjs](app/equity-high-volume.mjs) |
| Chart and run evidence for local agents | [HTTP API](app/public/agent-api.json) · [Read-only MCP](app/MCP.md) |
| Provider endpoint catalog | [Twelve Data catalog](twelve-data-docs/catalog.json) |

From `app/`, run `npm test` for regressions, `npm run verify:review` for the reliability and fanout checks, and `npm run verify:release` for the staged production smoke test.
