# Reference chart comparison

This isolated benchmark compares the local chart engine with six reference libraries using one synthetic workload. It runs TradingView Lightweight Charts 5.4.0, uPlot 1.6.32, ECharts 6.1.0, Highcharts Stock 12.4.0, amCharts 5 Stock 5.14.4 and D3 7.9.0. Reference bundles are temporary benchmark assets served from loopback. The application adds no dependencies.

## Run

Use an installed Google Chrome and an external Playwright installation. From `app/`, run the command below. The optional flag fetches pinned reference distributions from jsDelivr and the amCharts CDN, checks SHA-256 digests, and caches them under the system temporary directory or `BENCH_ASSET_DIR`. [Pinned bundle manifest](assets.mjs)

```sh
PLAYWRIGHT_PATH=/path/to/playwright node bench/comparison/run.mjs --fetch-assets
```

Once the bundles are cached, omit `--fetch-assets` for an offline run. The harness rejects any attempt to reach outside its ephemeral loopback server and verifies that every page requests only its engine and the common harness. Each page discovers its selected engine's JavaScript from the document head with native hints for modules or classic scripts. The runner emits a JSON Lines environment record with the local source digest and 14 runs in forward and reverse engine order, each in a fresh Chrome context. `--only=amcharts,d3` performs a single validation pass for a subset. [Recorded six-reference run](../results/comparison-all-2026-12-13.jsonl)

Use `--opening` to run only the verified opening and cleanup checks. The runner rotates the engine order through seven rounds, then rotates the reversed order through seven more. Every engine occupies each position twice. Each of the 98 navigations uses a fresh Chrome context and `Cache-Control: no-store` responses. One Chrome process and loopback server stay alive for the run. [Recorded opening-only run](../results/comparison-opening-2026-12-13.jsonl)

## Workload

- Both 700 × 410 CSS-pixel hosts run at device-pixel ratio 1. Each holds 5,000 deterministic, contiguous one-minute OHLC candles and opens around the latest 300. Each engine verifies the requested range and latest close. Canvas readers check candle-colored pixels across the plot. The SVG readers check the count and geometry of candlestick marks.
- Each case warms eight batches, measures eight single revisions at one-second intervals and measures 48 bursts of 16 same-candle revisions per chart. It then performs 90 programmatic pan/zoom steps and checks the final viewport and cleanup. The local engine and Lightweight Charts receive individual API updates. Highcharts Stock updates a point per revision and requests one redraw per batch. amCharts Stock hands each current-row revision to its scheduler. uPlot, ECharts and the custom D3 implementation stage revised data and submit one batch redraw.
- Highcharts Stock uses its SVG candlestick series with grouping, navigator and range selector disabled. amCharts uses a Canvas StockChart with one StockPanel and a CandlestickSeries. The D3 adapter implements its candlesticks as custom SVG marks. uPlot’s custom Canvas OHLC hook follows the published candlestick demo. [Highcharts grouping](https://www.highcharts.com/docs/stock/data-grouping) · [amCharts Stock documentation](https://www.amcharts.com/docs/v5/charts/stock/) · [D3](https://d3js.org/) · [uPlot example](https://github.com/leeoniya/uPlot/blob/1.6.32/demos/candlestick-ohlc.html) · [Lightweight Charts update API](https://tradingview.github.io/lightweight-charts/docs/api/interfaces/ISeriesApi#update) · [ECharts dynamic data guide](https://echarts.apache.org/handbook/en/how-to/data/dynamic-data/)

`openFrameMs` starts immediately before chart construction and ends at the first animation callback with verified output on both hosts. `openPageMs` measures the same endpoint from fresh navigation and includes loopback bundle loading, execution and fixture preparation. `openingPhases` also records time before the common benchmark module starts, time until the fixture is ready to generate, fixture generation, synchronous adapter construction, synchronous history and viewport submission, and the wait to the first verified animation frame. Some adapters construct a library instance during history submission, so read `loadSyncMs` for the combined synchronous time. Update submission measures synchronous adapter and API work. Update-to-frame waits at least two animation callbacks and confirms draw activity for both charts. Drawing signals are Canvas clears for Canvas libraries and render callbacks for the SVG adapters. The signals occur at different points in each renderer’s work, so compare the following-frame results across engines. Physical display timing, production networking, pointer handling, overlays, reconnect behavior, hosted products and agent integration are outside this comparison.

## Opening-only run on 13 December 2026

Each cell shows the median and full range in milliseconds across 14 openings on the Apple M1 with headless Chrome 158.0.8127.108. All 98 navigations verified the opening range and candle marks on both hosts, then removed both charts. Every page loaded its expected bundles with zero external requests. [Raw opening samples](../results/comparison-opening-2026-12-13.jsonl)

| Engine | Navigation to verified chart | Engine setup to verified chart |
| --- | ---: | ---: |
| Local Canvas engine | 51.15 (45.3–73.9) | 14.20 (11.1–21.0) |
| TradingView Lightweight Charts 5.4.0 | 73.95 (68.2–94.8) | 39.85 (36.7–50.5) |
| uPlot 1.6.32 | 47.75 (41.9–62.4) | 13.00 (12.2–16.2) |
| ECharts 6.1.0 | 129.40 (117.8–196.3) | 67.45 (64.0–127.0) |
| Highcharts Stock 12.4.0 | 91.50 (81.3–113.8) | 42.95 (39.3–51.3) |
| amCharts 5 Stock 5.14.4 | 281.15 (268.0–324.9) | 237.95 (228.6–260.8) |
| D3 SVG adapter 7.9.0 | 54.95 (49.6–84.2) | 14.55 (13.2–19.5) |

### Startup changes

With the original delivery path held fixed, a separate balanced run measured the engine changes. Median local synchronous setup fell from 10.0 to 4.8 ms. The history and viewport part fell from 8.6 to 3.5 ms. Median navigation fell from 53.75 to 49.00 ms while uPlot moved from 47.05 to 45.90 ms across the same runs. [Baseline capture](../results/comparison-opening-baseline-2026-12-13.jsonl) · [Engine-only capture](../results/comparison-opening-engine-only-2026-12-13.jsonl)

The application and example also discover the six native engine modules in the document head. With head hints for all engines, uPlot had the lowest median navigation and setup times in the current capture. Its median navigation lead over the local engine was 3.40 ms. Both medians were within the other engine's observed range. The benchmark prepares synthetic history inside the page. Opening a live chart also involves workspace initialization and delivery of the first provider history. [Current opening capture](../results/comparison-opening-2026-12-13.jsonl)

## Seven-engine run on 13 December 2026

Apple M1 with 8 GiB, headless Chrome 158.0.8127.108 and Node 24.11.0. Values are milliseconds. Each range shows the two observed runs. The eight single-update samples per run make the p95 the slowest observed sample. Page open, engine open and cleanup show actual times from the two runs. [Raw output](../results/comparison-all-2026-12-13.jsonl)

| Engine | Page open | Engine open | Single update to frame p95 | Burst submission p95 | Pan/zoom interval p95 | Cleanup call |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Local Canvas engine | 65.2–94.1 | 13.8–43.8 | 33.2 | 0.1–0.2 | 16.7–16.8 | 0.5–0.8 |
| TradingView Lightweight Charts 5.4.0 | 83.0–102.2 | 48.3–49.7 | 32.9–33.1 | 3.4 | 16.7 | 2.0–2.6 |
| uPlot 1.6.32 | 50.9–62.3 | 13.6–16.2 | 32.4–32.8 | 0.1 | 16.8 | 0.3–0.9 |
| ECharts 6.1.0 | 149.9–161.5 | 78.3–81.7 | 32.1–34.3 | 7.6–7.8 | 16.7–16.8 | 0.5 |
| Highcharts Stock 12.4.0 | 97.3–107.9 | 48.2–53.1 | 32.6–33.0 | 7.3–8.0 | 16.7–16.8 | 4.8–4.9 |
| amCharts 5 Stock 5.14.4 | 277.0–363.2 | 235.2–311.8 | 48.8–49.1 | 0.4 | 16.7 | 11.0–11.1 |
| D3 SVG adapter 7.9.0 | 56.0–68.2 | 14.1–18.1 | 33.1–34.0 | 2.5–4.5 | 16.7–16.8 | 0.2–0.3 |

All 784 measured update batches and 1,260 viewport steps drew both charts. Every interaction interval stayed within 25 ms. Each run verified the final revised close, viewport and removal of the chart DOM. Every browser context recorded zero external requests and fetched only the designated engine bundles.

## Earlier four-engine run on 13 December 2026

This earlier workload used 150 ms single-update intervals and measured Canvas clears. Apple M1 with 8 GiB, headless Chrome 158.0.8127.108, Node 24.11.0. The table shows the p95 value or range across the two runs for each engine. [Raw rerun](../results/comparison-2026-12-13.jsonl)

| Engine | Burst submission | Start of submission to both Canvas clears | Start of submission to following rAF | Pan/zoom rAF interval |
| --- | ---: | ---: | ---: | ---: |
| Local | 0.3 ms | 17.6–17.7 ms | 33.8–34.1 ms | 16.7–16.8 ms |
| Lightweight Charts | 3.0–3.3 ms | 19.8–19.9 ms | 33.4–34.0 ms | 16.7–16.8 ms |
| uPlot | 0.1 ms | 0.9–1.3 ms | 34.1 ms | 16.8 ms |
| ECharts | 6.6–7.2 ms | 23.1–23.2 ms | 33.5–34.2 ms | 16.7–16.8 ms |

All eight runs drew each measured batch and all 90 interaction frames, with zero animation callback intervals over 25 ms in the interaction phase. Adapter and Canvas scheduling differences apply to the submission and first-clear measurements. Following-rAF timings clustered around 34 ms for the burst workload.
