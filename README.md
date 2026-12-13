# Twelve Data Chart Workspace

A real-time market chart and research workspace built on Twelve Data. Traders can inspect candles, apply indicators, screen instruments and backtest strategies. HTTP and MCP interfaces expose the chart data to agents. [Live application](https://12data.sarthakshipsai.com/) · [API reference](https://12data.sarthakshipsai.com/developers.html)

## Stack and architecture

- **Frontend** — Vanilla JavaScript ES modules, CSS and a custom Canvas 2D renderer. The chart engine keeps candle storage and scale calculations independent of rendering and pointer input. It ships with TypeScript declarations.
- **Market data** — A Node.js server loads history over REST, consumes Twelve Data WebSocket updates and streams changes to browsers over Server-Sent Events. The API key stays on the server.
- **Research** — The strategy engine evaluates screening and backtest rules against historical candles. The optional Codex CLI handles free-form analyst questions. Hosted browser sessions have separate chart snapshots and research reports.

## Repository structure

| Path | Purpose |
| --- | --- |
| [app/public/chart-engine/](app/public/chart-engine/) | Embeddable chart engine and public types |
| [app/public/](app/public/) | Chart workspace, analyst, research and data tools |
| [app/server.mjs](app/server.mjs) and [app/chart-service.mjs](app/chart-service.mjs) | HTTP routes, market history and live feeds |
| [app/strategy-service.mjs](app/strategy-service.mjs) | Screening and backtest execution |
| [app/test/](app/test/) and [app/bench/](app/bench/) | Regression tests, browser benchmarks and comparison workloads |
| [twelve-data-docs/](twelve-data-docs/) | Provider endpoint catalog used by the application |

## Run locally

Use Node.js 22.12 or later. Create the local configuration from the repository root.

```sh
cd app
test -e .env || cp .env.example .env
```

Set `TWELVE_DATA_API_KEY` in `app/.env`, then run `npm start` from `app/`. The workspace listens at [localhost:4182](http://127.0.0.1:4182/). For free-form analyst replies, install the Codex CLI and authenticate with `codex login`.

Run `npm test` from `app/` for the regression suite. See the [Agent HTTP guide](app/AGENT-API.md), [chart library API](app/CHART-LIBRARY.md), [MCP interface](app/MCP.md), [benchmark methodology](app/BENCHMARK.md) and [release instructions](app/README.md#run-the-local-production-release).
