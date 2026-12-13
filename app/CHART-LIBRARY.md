# Twelve Data chart library

The local production release includes [Charts](http://127.0.0.1:4193/), [Research Chat](http://127.0.0.1:4193/research-chat.html) and [Data tools](http://127.0.0.1:4193/data.html). To run the [two-chart integration example](http://127.0.0.1:4182/examples/embed.html), start the source server with `node server.mjs` from this directory. The example replays deterministic sample minute candles using the same library as the live workspace. Its replay clock and second, aggregated chart run locally. [Production launcher instructions](README.md#run-the-local-production-release)

## Embed a chart

Copy the entire `public/chart-engine/` folder to any static web host. Give the host element a height. These ES modules have no runtime dependencies, package install, stylesheet, API credentials or build step.

```html
<div id="price" style="width:100%;height:360px"></div>
<script type="module">
  import { createChart } from "./chart-engine/index.js";

  const chart = createChart(document.querySelector("#price"), {
    key: "BTC/USD", intervalSeconds: 60, visibleBars: 100
  });

  // Your integration supplies candles and an unsubscribe function.
  export function attach(history, subscribe) {
    chart.setHistory(history);
    const unsubscribe = subscribe(tick => chart.pushTick(tick));
    return () => {
      unsubscribe();
      chart.destroy();
    };
  }
</script>
```

The [full runnable example](public/examples/embed.js) also demonstrates authoritative OHLC updates. TypeScript callers get the [public declarations](public/chart-engine/index.d.ts). An input candle contains numeric `time, open, high, low, close`. A tick contains numeric `time, price` and optional `id, sequence`. Times are Unix seconds. Keep provider-specific timestamps, authentication and subscription ownership in the feed adapter.

| Operation | Contract |
| --- | --- |
| `createChart(element, options)` | Mount on an ordinary element or an existing canvas. Instances own independent data, viewport, styles, listeners and redraw scheduling. |
| `setSeries({key, intervalSeconds, bucketStart})` | Change data identity and then supply the matching history. Raw ticks use fixed-duration UTC buckets by default. For exchange sessions and calendar months, supply a venue-aware bucket function or send native provider candles using `updateBars`. |
| `setHistory(rows, {revision, confirmedThrough})` | Replace history, order valid candles by opening time and resolve duplicate timestamps. A confirmed-through watermark excludes ticks already covered by the authoritative history. A new producer epoch can explicitly reset revision ordering. |
| `updateBars(rows, {revision})` | Insert or replace authoritative candles by time. Revision checks apply per candle so a delayed correction to one candle can coexist with a newer update to another. |
| `pushTick(tick)` | Deduplicate recent raw events. Use sequence or event time to resolve opens and closes. Equal timestamps without sequence use arrival order. No candle is synthesized for a period without observations. |
| `getViewport(), setViewport(range), latest(), pan(), zoom()` | Inspect or control inclusive timestamp bounds, visible bar count and whether the chart follows incoming bars. Dates anchor a historical view across data updates. |
| `getPriceRange(), setPriceRange({low, high}), setPriceRange(null)` | Pin or inspect a finite manual price domain. It survives new bars and resizing. Pass null to fit the visible data again. Changing series identity resets the price domain. |
| `resize(), invalidate(), destroy()` | Size follows the container and device pixel ratio. Explicit dimensions are available. Redraws coalesce into one animation-frame callback per instance. Destruction removes owned DOM, observers, event handlers and scheduled draws. |
| `getVisibleBars(), onInspect, onRender, afterSeries` | Read visible market candles, react to inspection or extend the plot using its actual coordinate mapping. A custom overlay can include additional prices in autoscaling. |

### Raw ticks for exchange sessions and calendar intervals

Pass `bucketStart(time, intervalSeconds)` to `createChart`, `createChartCore`, or `setSeries` when the feed uses local trading weeks, calendar months, or sessions of varying length. The callback receives the tick's UTC Unix seconds, including any fractional seconds. Return the bucket's opening UTC second as a safe integer no later than the tick. Return `null` to skip the tick, for example during a venue closure. Other invalid returns also skip the tick. The resolver should give the same result for the same timestamp. `intervalSeconds` remains the nominal interval used by the chart's time scale.

Authoritative candles supplied to `setHistory` and `updateBars` keep their opening timestamps. When combining them with raw ticks, use those same opening labels in the resolver so both feeds address the same candle. A history load excludes raw ticks older than the latest supplied opening by default. An explicit `confirmedThrough` instead excludes all event times up to and including that UTC second. The resolver also routes late ticks to the correct retained bucket. A completed authoritative candle accepts corrections through `updateBars`. Tick-built candles can still receive late observations within retained history. A later bucket closes the prior tick-built candle, and periods without ticks remain gaps.

```js
const utcMonthStart = (time) => {
  const date = new Date(time * 1000);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 1000;
};
chart.setSeries({ intervalSeconds: 30 * 86400, bucketStart: utcMonthStart });
chart.setHistory(monthlyCandles);
```

A new resolver function resets the candles, revisions, and tick watermark. Supply the matching history after changing it. An omitted resolver retains the current function. Pass `bucketStart: null` to restore fixed-duration UTC alignment.

## Boundaries and porting

| Layer | Responsibility |
| --- | --- |
| [Series store](public/chart-engine/series.js) | Own normalized, immutable candles. Bound retained history and tick identities. Apply replacement, ordering and correction policies. |
| [Viewport](public/chart-engine/core.js) and [scales](public/chart-engine/scale.js) | Map time/index and price to coordinates. Trading-bar spacing compresses closed periods. Elapsed-time spacing preserves empty intervals. These files contain no browser APIs. |
| [Canvas renderer](public/chart-engine/renderer.js) | Paint the supplied visible frame. When several candles share a pixel column, preserve the first open, extrema and final close. |
| [Input](public/chart-engine/input.js) and [instance lifecycle](public/chart-engine/index.js) | Translate mouse, touch, keyboard, layout and device-pixel changes into core operations. |
| [Feed service](chart-service.mjs) and [study adapter](public/desk-series.js) | Convert REST history and WebSocket events into versioned chart frames and corrections. The browser updates studies from the earliest changed candle, using checkpoints for recursive indicators. |

### Conformance tests for a Flutter port

The [versioned JSON vectors](test/fixtures/chart-core-v1.json) can be read with Dart's standard JSON decoder. Five cases cover revision ordering, authoritative replacements, pinned dates after backfill and eviction, shuffled and duplicate ticks, absent intervals, price and time coordinates, elapsed-mode pan and zoom, and empty or flat price domains. The [Node runner](test/chart-core-vectors.test.mjs) executes the same file against the production series and scale code without a DOM or Canvas.

- Each case creates a fresh core with its `options` and applies the ordered `steps`. Invoke each step's `call` with its `args` and check the `changed` boolean. When present, `retainedTimes` enumerates the full retained series in order and `candles` checks exact OHLC records by time.
- Compare the supplied fields of `viewport` after the operation. Timestamps are UTC Unix seconds. `from` and `to` are the inclusive visible candle times. `startIndex` and exclusive `endIndex` refer to the retained series.
- For `frame`, pass `plot` as logical pixels with optional scale padding and extra prices. Compare the supplied domain and nominal step. Each probe is `[operation, input, expected]`. Match indices, selected times and nulls exactly. For plotted coordinates, compare within `max(1e-15, abs(expected) × 1e-12)`. A missing bar in elapsed space can have a clock coordinate while hit testing returns `-1` and candle inspection returns `null`.

A Flutter adapter can keep those state and scale rules in pure Dart, use a `CustomPainter` for the visible frame and map drag, pinch and inspection to logical plot coordinates. The runnable implementation is the browser engine. A native Flutter binding and physical-device profiling remain future work.

The reference server shares one upstream instrument among downstream readers. Each library instance can independently consume any supplied feed. The local desk switches the server’s instrument on selection. Public mode can pin the event symbol for all viewers. A multi-user terminal with independent live listings needs a provider subscription pool and per-listing routing.

## Chart evidence

A saved measurement records the instrument, revision, raw closes, candle count and price change between its endpoints. Both the chart and the agent API use those values, including when Heikin Ashi is selected for display.

Timeframe comparisons use the selected historical cutoff and include up to 20 completed candles per interval. Each interval reports its date range, high, low and return. Missing intervals are marked unavailable. The history cache loads native intervals on demand and incorporates provider corrections.

Shared snapshots remain available until eviction from memory or a server restart. The local MCP bridge can also read the current viewport. Research reports link simulated fills to their candles and record the entry, exit and execution assumptions.

## Research and decisions

| Tool studied | Observation and resulting decision |
| --- | --- |
| TradingView and Lightweight Charts | Synchronized panes and programmatic updates solve different needs. Keep a small embeddable surface, and bind measured evidence to the exact user view at the application layer. [Supercharts](https://www.tradingview.com/features/) · [Series API](https://tradingview.github.io/lightweight-charts/docs/api/interfaces/ISeriesApi) |
| Highcharts Stock | The navigator locates a view inside longer history. Keep one compact navigator beneath the main plot and sample its overview separately from actual candles. [Navigator](https://www.highcharts.com/docs/stock/navigator) |
| amCharts Stock | Stock controls can be assembled by use case. Give interval, chart style and indicator controls distinct entry points. Keep the engine free of toolbar state. [Stock toolbar](https://docs.amcharts.com/v5/charts/stock/toolbar/) |
| ECharts | Resize and disposal belong to the chart instance. Exercise mounting, bare canvases, hidden containers, pixel density changes and repeated destruction. [Chart sizing and lifecycle](https://echarts.apache.org/handbook/en/concepts/chart-size/) |
| uPlot | Its Canvas work and published benchmarks motivated a small renderer and a repeatable workload. Our timing measurements are specific to our own chart, device and data. [uPlot](https://github.com/leeoniya/uPlot) |
| D3 | Separating gesture transforms from rendering makes time-axis behavior testable. Keep the input interpreter independent of drawing and market-data policy. [D3 zoom](https://d3js.org/d3-zoom) |
| GPTChart and Twelve Data | GPTChart’s preview keeps the chart beside the analyst. Use that arrangement with a visible data cutoff, Twelve Data typography and brand colors, and local evidence links. [Product preview](https://gptchart.ai/) · [Brand assets](https://twelvedata.com/brand-assets) · [Candle semantics](https://twelvedata.com/docs/llms/market-data/time-series.md) |

During implementation, a tail-only update adapter lost prior-candle corrections, a shared global revision would have discarded an older update to a different candle, and an ordinal-only axis obscured missing time. The regression suite exercises all three. Full-history indicator recalculation on every tick was replaced with a bounded source window and checkpointed calculation. On the common path only the working candle is revised.

## Data exposure and verification

Hover or select a candle to see its status. A forming candle shows the open, high, low and last traded price. A closed candle can show its individual shape and a two- or three-candle pattern ending there. Shapes include doji variants, context-sensitive long wicks, spinning tops, high-wave candles and marubozu. Sequences include engulfing, harami and harami cross, inside and outside bars, piercing line and dark cloud cover, morning and evening stars, and three white soldiers or black crows. Ordinary candles describe where the close landed relative to the open. [Classification rules](public/candle-shape.js) · [Candlestick definitions](https://chartschool.stockcharts.com/table-of-contents/chart-analysis/candlestick-charts/candlestick-pattern-dictionary)

The rules use only confirmed candles through the selected interval. Directional names use five consecutive earlier closes to establish a material move. Missing intervals break the sequence. Daily candles on identified weekday cash markets can continue from Friday to Monday. Other closures, missing weekdays and 24/7 markets use their exact interval spacing. A price gap between adjacent candles can be part of a pattern, and piercing and dark cloud require one. In Heikin Ashi, the individual shape uses the smoothed series, while price facts and named sequences use traded prices. Twelve Analyst uses the same classifier for selected candles and historical scans.

Pattern scans can target a single interval, all supported intervals, or the default set of 15 minutes, one hour, four hours and one day. Dated scans use the chart’s display timezone and check up to 500 eligible candles per interval. A selected candle can set the historical cutoff. Results report the number of closed candles examined. Triangle and channel fits are candidates, and a matched candle must be loaded before the chart can mark it.

The provider credential stays on the server. Charts keep raw history in instance-owned memory. DOM text contains displayed values, and the application deliberately exposes chart evidence through its API. A browser user with access to a chart can inspect the data delivered to that browser. The standalone integration example loads a deterministic fixture from its static assets.

Run `npm test` in this directory. The [browser benchmark](BENCHMARK.md) specifies the hardware, data set, timing boundaries, warm and cold results, and teardown checks. Network delivery, a physical mobile display, and the eventual public production host require their own measurements.
