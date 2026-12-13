# Browser benchmark

The harness serves the actual Canvas engine on loopback and opens two independent charts in Chrome. Each owns 5,000 deterministic candles and initially draws 300. The fixture skips timestamps to exercise elapsed time. One embed uses ordinal time, which packs adjacent candles together, and the other uses elapsed time, which leaves empty space where candles are missing. The benchmark runs without market credentials or provider traffic.

## Side-by-side engine measurements

[Open Benchmark in the local app](http://127.0.0.1:4193/benchmark.html) to compare the Twelve Data engine with TradingView Lightweight Charts, uPlot, Apache ECharts, Highcharts Stock, amCharts Stock and a D3 candlestick implementation. The report shows median page-opening and post-load setup times from 14 fresh Chrome contexts per engine. Each engine appears twice in every run position. The separate interaction comparison measures a 1 Hz feed, bursts, viewport changes and teardown. Download the raw JSON from the page. Libraries are loaded only by the isolated comparison runner. [Reproduce the comparison](bench/comparison/README.md)

To rebuild the saved report from the validated files for this run, use `node bench/build-report.mjs 2026-12-13`.

## Run it

From `app/`, use the installed Chrome or choose another available Playwright Chromium channel.

```sh
node bench/browser.mjs
```

If Playwright is installed outside the project, pass its module directory. This is the path used on the benchmark machine.

```sh
PLAYWRIGHT_PATH="/path/to/playwright" \
  node bench/browser.mjs
```

Set `BENCH_HEADED=1` to show the browser. Set `PLAYWRIGHT_CHANNEL` to select another installed Chromium channel. The runner prints JSON and fails if rendering, viewport anchoring, mobile pinch, responsive sizing, chart independence or teardown checks fail. [Runner](bench/browser.mjs) · [Workload](bench/workload.js)

## Browser measurements on 13 December 2026

Apple M1, 8 GiB, Node 24.11.0, headless Chrome 158.0.8127.108. Desktop viewport 1,440 × 900 CSS pixels at device pixel ratio 2. [Raw browser run](bench/results/browser-2026-12-13.json)

| Phase | Work | Apply both charts p95 | Draw callback per chart p95 | End of update to both draw callbacks p95 | End of update to following rAF p95 |
| --- | --- | ---: | ---: | ---: | ---: |
| Steady stream | 12 ticks per chart, one second apart | 0.4 ms | 0.7 ms | 16.1 ms | 32.7 ms |
| Bursts | 90 batches of 16 OHLC revisions per chart | 0.3 ms | 0.7 ms | 18.3 ms | 33.7 ms |
| Resize | Six switches between explicit dimensions and the responsive host | 0.1 ms | 0.6 ms | 17.8 ms | 34.0 ms |

During 90 consecutive pan, zoom, and hover frames, the browser’s animation callback interval was **16.7 ms p95** with zero intervals above 25 ms. The synchronous chart submission took 0.2 ms p95 across both embeds. Each chart’s draw callback took 0.6 ms p95. The burst applied 2,880 candle revisions and drew 180 callbacks across both charts.

The cold history submission took 12.3 ms for both charts. From the end of submission it took 13.6 ms to both draw callbacks and 14.6 ms to the following animation callback. One warmed load submitted both histories in 8.4 ms, followed by 1.3 ms to both draw callbacks and 8.1 ms to the following animation callback. Each load gives a single observation. A previous cold run took 20.9 ms to ingest both histories and 926.9 ms to reach the following animation callback, so startup varies across runs.

## Mobile and cleanup

- Appending a candle kept a chart’s historical viewport pinned to the selected timestamps. The elapsed-time crosshair skipped an actual gap in the fixture.
- A browser-emulated 390 × 844 CSS pixel viewport stacked the embeds. Resizing one canvas to 310 × 230 CSS pixels at device pixel ratio 2 produced a 620 × 460 backing buffer and kept the same candle anchors.
- A two-finger browser touch gesture zoomed each chart from 300 to 151 candles. The second chart stayed at 300 until it received its own gesture.
- Across 25 cycles mounting and destroying two charts each, the harness mixed painted and pending first frames. It found zero late render callbacks and zero remaining mounted chart nodes. Chrome reported 20 DOM nodes and 13 JavaScript event listeners both before and after the cycles. The post-GC heap increased from 2,780,556 to 2,789,252 bytes. These counters describe two observations from one short run.

The draw metric times the JavaScript animation callback, including synchronous Canvas calls. The following animation callback marks the first scheduled opportunity after the draw for the browser to have painted. Actual display presentation, GPU raster time, process CPU, network latency, provider delivery, third-party indicators, and whole-workspace overhead fall outside this run. Treat the timing rows as observations for this hardware and fixture.

## Full workspace with CPU throttling

Headless Chrome 158.0.8127.108 on an Apple M1 with 8 GiB loaded the full workspace at 1,280 × 850 CSS pixels and device pixel ratio 2. The same recorded BTC/USD snapshot, containing 360 one-minute candles and an SMA 20, was served locally for both rates. The workspace completed each capture against the loopback fixture and made zero upstream calls. [Runner](bench/workspace-perf.mjs) · [Recorded run](bench/results/workspace-perf-2026-12-13.json)

| Operation | Samples per rate | 1× median | 1× p95 | 4× median | 4× p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Initial nonempty chart | 7 | 155.1 ms | 284.4 ms | 487.8 ms | 600.0 ms |
| Pointer hover across candles | 40 | 31.3 ms | 32.2 ms | 31.5 ms | 32.1 ms |
| Wheel zoom | 40 | 47.7 ms | 48.7 ms | 47.9 ms | 48.9 ms |
| Local failed-breakout answer | 40 | 15.1 ms | 15.8 ms | 14.3 ms | 20.9 ms |

Load timings run from navigation in a fresh browser context to the animation-frame callback after the first nonempty Canvas draw. Interaction timings run from Chrome’s trusted input event timestamp to the animation-frame callback after the corresponding Canvas draw or answer DOM update. p95 uses nearest rank, which is the largest observation for the seven load samples. The 4× rate slows Chrome’s renderer CPU on the same host. Real device hardware, physical display presentation, and wide-area network latency are outside these figures.

```sh
node bench/workspace-perf.mjs
```

## Deterministic reliability checks

The independent reliability harness passed five checks with a stub REST client, stub WebSocket and in-process SSE sinks. It verified 12,000 shuffled OHLC deliveries against a per-candle revision oracle, 36,000 raw deliveries with duplicates and gaps, and 512 study revisions with 64 exact comparisons against full-history recomputation. The simulated fanout covered 360 provider batches and 1,440 events across native intervals. It attached 32 readers and checked 31 remaining readers after one detached. The largest observed price-coordinate round-trip error was about 1.82 × 10⁻¹² in price units. [Harness](bench/reliability.mjs) · [Recorded output](bench/results/reliability-2026-12-13.txt)

```sh
node --test bench/reliability.mjs
```

## Live provider comparison

The live [provider comparison and picker timings](bench/results/provider-check-2026-12-13.json) record a separate event-account check. The 73 closed AUD/USD chart candles and 500 GBP/USD backtest candles matched the corresponding provider timestamps, OHLC and volume availability. An independently calculated EMA20 used 4,993 hourly closes through the cutoff. A fresh AUD/USD chart showed its first price in 1.30 seconds, compared with 1.98 seconds in an earlier run with sequential history reads. Each timing is one observation and includes the external provider.

A four-hour Wilder RSI14 screen evaluated EUR/USD, GBP/USD and USD/JPY. For each pair, all 120 reported candles matched the upstream prices, with 265 earlier closed candles for initialization. An independent calculation from those prices reproduced all 14 threshold crossings across the three pairs.

## HTTP delivery to simultaneous readers

The loopback HTTP workload sends 5,000 history bars to each of 32 SSE clients, split between two indicator configurations. They share one fixture history read and one provider socket. The check then verifies the revision and closing price after 12 updates for each reader. In the recorded run, all 32 readers parsed their histories in 173.5 ms. Across 384 deliveries, the p95 time from ingestion through parsing the client JSON was 60.17 ms, including the server’s 50 ms flush period. This measures one instrument on one Mac. Provider latency, internet transport and multi-instrument production capacity require separate measurements. [Harness](bench/http-fanout.mjs) · [Recorded result](bench/results/http-fanout-2026-12-13.json)

Run `npm run verify:review` for the unit suite, reliability workload and HTTP delivery check. To test the distributed chart modules independently of the workspace, use `npm run verify:embed` with the same installed Playwright module used above. The external consumer fixture exercises a separate-origin iframe, nested ES module path and a Shadow DOM, including a delayed render at destruction. [External integration check](bench/embed-contract.mjs)

The public checkout includes a deterministic 360-candle fixture for rerunning the workspace workload. The recorded M1 figures above used the original provider capture.
