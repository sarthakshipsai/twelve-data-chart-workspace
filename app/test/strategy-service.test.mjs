import assert from "node:assert/strict";
import test from "node:test";
import { intervals } from "../public/chart-tools.js";
import { candleContextBars } from "../public/candle-shape.js";
import { examples } from "../public/strategy-catalog.js";
import { planFromPrompt } from "../public/strategy-intent.js";
import { strategyRule } from "../public/strategy-rules.js";
import { withStudies } from "../public/studies.js";
import { measuredStrategyAnswer } from "../strategy-answer.mjs";
import {
  evaluateStrategy,
  getStrategyRun,
  runStrategy,
  strategySignals,
  validatePlan,
} from "../strategy-service.mjs";

const start = Date.UTC(2026, 2, 1) / 1000;
const time = (index) => start + index * 60;
const candle = (index, close, open = close) => ({
  time: time(index),
  open,
  high: Math.max(open, close) + 1,
  low: Math.min(open, close) - 1,
  close,
  complete: true,
});
const prior = Array.from({ length: 20 }, (_, index) => ({
  ...candle(index, 100),
  high: 105,
  low: index === 0 ? 1 : 90,
}));
const rise = candle(20, 110, 100);
const held = candle(21, 132, 120);
const fall = candle(22, 80, 119);
const sold = candle(25, 82, 70);
const plan = {
  mode: "backtest",
  strategy: "channel",
  symbols: ["AAPL@XNAS"],
  interval: 1,
  bars: 4,
  feeBps: 100,
};
const closeEnough = (value, expected) =>
  assert.ok(Math.abs(value - expected) < 1e-10, value + " differs from " + expected);

function providerHistory(history, meta = {}) {
  // The provider supplies strings in its own timestamp format. Exercise the
  // normalization and chronological ordering as well as the calculations.
  return {
    meta: { currency: "USD", exchange: "NASDAQ", exchange_timezone: "UTC", ...meta },
    values: history.slice().reverse().map(({ time, open, high, low, close, volume }) => ({
      datetime: new Date(time * 1000).toISOString().slice(0, 19).replace("T", " "),
      open: String(open),
      high: String(high),
      low: String(low),
      close: String(close),
      ...(volume == null ? {} : { volume: String(volume) }),
    })),
  };
}

const fakeKey = "offline-fixture";
function dependencies(query, reserve = () => {}) {
  return {
    getKey: () => fakeKey,
    getPlan: () => ({ plan: "basic" }),
    query,
    reserve,
  };
}

test("every showcased screen and backtest runs its reviewed plan through the provider fixture", async () => {
  for (const [mode, cards] of Object.entries(examples)) {
    for (const [label, question] of cards) {
      const { plan } = planFromPrompt(question, mode);
      const rule = strategyRule(plan);
      const step = plan.interval * 60;
      const forming = Date.UTC(2026, 0, 5) / 1000;
      const size = plan.bars + rule.warmup + 1;
      const history = Array.from({length:size}, (_, index) => {
        const phase = index % 120;
        const close = 100 + Math.min(phase, 120 - phase) * 1.3;
        return { ...candle(index, close), time:forming - (size - index - 1) * step };
      });
      const result = await runStrategy(plan, dependencies((_key, endpoint, params) => {
        assert.equal(endpoint, "time_series");
        assert.equal(params.interval, intervals[plan.interval]);
        assert.equal(params.outputsize, String(size + (plan.strategy === "rsi" ? 250 : 0)));
        assert.equal(params.adjust, "splits");
        return providerHistory(history);
      }), (forming + step - 1) * 1000);
      assert.deepEqual(result.plan, plan, label);
      assert.deepEqual(result.rows.map(row => row.symbol), plan.symbols, label);
      for (const row of result.rows) {
        assert.equal(row.error, undefined, label);
        assert.equal(row.bars, plan.bars, label);
        assert.equal(row.warmupBars, rule.warmup, label);
        assert.equal(row.to, forming - step, label);
        assert.ok(row.series.some(point => point.signalEvidence), label);
        if (mode === "backtest") {
          assert.ok(row.trades.length, label);
          assert.ok(Number.isFinite(row.buyHoldPct), label);
          for (const trade of row.trades) {
            assert.equal(trade.entryTime - trade.entrySignal, step, label);
            assert.equal(trade.exitTime - trade.exitSignal, step, label);
          }
        }
      }
    }
  }
});

test("SMA crossover uses two completed pairs and fills at the next available open with costs", () => {
  const crossover = validatePlan({ ...plan, symbols:["AAPL"], bars:4, feeBps:10, strategy:"custom", rules:{
    entry:{kind:"smaCross", fast:2, slow:3}, exit:{kind:"smaCross", fast:2, slow:3},
  } });
  const result = evaluateStrategy([
    candle(0,100), candle(1,100), candle(2,100), candle(3,103),
    candle(4,104,110), candle(5,97), candle(9,98,90), { ...candle(10, 120), complete:false },
  ], crossover);
  assert.equal(result.warmupBars, 3);
  assert.equal(result.to, time(9));
  assert.deepEqual(result.series[0].signalEvidence, {
    indicator:"smaCross", fastPeriod:2, slowPeriod:3, previousFast:100, previousSlow:100, fast:101.5, slow:101,
  });
  assert.equal(result.series[2].signal, "exit");
  const [trade] = result.trades;
  assert.equal(trade.entryTime, time(4));
  assert.equal(trade.exitTime, time(9));
  closeEnough(trade.returnPct, (90 / 110 * 0.999 / 1.001 - 1) * 100);
  const answer = measuredStrategyAnswer("What triggered the last trade to close?", {
    plan:crossover, rows:[{ ...result, symbol:"AAPL" }],
  }, "UTC");
  assert.match(answer.text, /SMA\(2\).*crossing below SMA\(3\)/);
  assert.equal(answer.focus.time, time(5));
});

test("strategy plans validate exact rule IDs, range limits and venue-qualified symbols", () => {
  assert.deepEqual(validatePlan({ ...plan, symbols: ["AAPL@XNAS", "AAPL@XNAS", "AAPL:BATS"] }), {
    ...plan, symbols: ["AAPL@XNAS", "AAPL:BATS"],
  });
  for (const edits of [
    { strategy: ["rsi"] }, { strategy: "constructor" }, { mode: "trade" },
    { feeBps: -1 }, { feeBps: 101 }, { feeBps: "10" }, { feeBps: Infinity },
    { symbols: ["AAPL,MSFT"] }, { symbols: [] }, { interval: 2 }, { interval: "60" },
    { bars: 1 }, { bars: 1001 }, { bars: 10.5 },
  ])
    assert.throws(() => validatePlan({ ...plan, ...edits }), { status: 400 });
});

test("Donchian tests the prior 20 highs and 10 lows, with strict comparisons", () => {
  const sample = strategySignals([...prior, rise, held, fall, sold], "channel");
  assert.deepEqual(sample.slice(0, 20), Array(20).fill(null));
  assert.deepEqual(sample[20], { enter: true, exit: false, upper: 105, lower: 90 });
  assert.deepEqual(sample[22], { enter: false, exit: true, upper: 133, lower: 90 });
  assert.deepEqual(
    strategySignals([...prior, candle(20, 105)], "channel").at(-1),
    { enter: false, exit: false, upper: 105, lower: 90 },
  );
  assert.deepEqual(
    strategySignals([...prior, candle(20, 90)], "channel").at(-1),
    { enter: false, exit: false, upper: 105, lower: 90 },
  );
  assert.throws(() => evaluateStrategy(prior, plan), { status: 422 });
});

test("backtest fills at the next open with two side fees and a flat start", () => {
  const history = [...prior, rise, held, fall, sold];
  const result = evaluateStrategy(history, plan);
  const multiple = (70 / 120) * (0.99 / 1.01);
  assert.equal(result.from, rise.time);
  assert.equal(result.to, sold.time);
  assert.equal(result.bars, 4);
  assert.equal(result.warmupBars, 20);
  assert.equal(result.close, 82);
  assert.equal(result.signal, "No new signal");
  assert.equal(result.openPosition, null);
  assert.equal(result.trades.length, 1);
  const { returnPct, realizedPnlPct, ...trade } = result.trades[0];
  assert.deepEqual(trade, {
    entrySignal: time(20), entryTime: time(21), entryPrice: 120,
    exitSignal: time(22), exitTime: time(25), exitPrice: 70,
  });
  closeEnough(returnPct, 100 * (multiple - 1));
  closeEnough(realizedPnlPct, result.returnPct);
  closeEnough(result.returnPct, returnPct);
  closeEnough(result.buyHoldPct, 100 * (82 / 101 - 1));
  closeEnough(result.maxDrawdownPct, 100 * (1 - (70 * 0.99) / 132));
  assert.equal(result.metrics.wins, 0);
  assert.equal(result.metrics.losses, 1);
  assert.equal(result.metrics.profitFactor, 0);
  assert.equal(result.metrics.avgWinPct, null);
  assert.equal(result.metrics.unavailable.avgWinPct, "No winning trades.");
  closeEnough(result.metrics.avgLossPct, result.returnPct);

  const clipped = evaluateStrategy(history, { ...plan, bars: 2 });
  assert.equal(clipped.from, fall.time);
  assert.equal(clipped.warmupBars, 22);
  assert.deepEqual(clipped.trades, []);
  assert.equal(clipped.openPosition, null);
  assert.equal(clipped.returnPct, 0, "A signal before the window does not cause a trade");
});

test("realized trade metrics use initial capital consistently and group only exit days", () => {
  const history = [
    ...prior, rise, candle(21, 110, 100), candle(22, 80), candle(23, 80, 120),
    candle(24, 130), candle(25, 130, 100), candle(26, 50), candle(27, 60, 90),
    candle(28, 140), candle(29, 140, 100), candle(30, 35),
    { ...candle(31, 50, 100), time: time(31) + 86400 },
  ];
  const run = evaluateStrategy(history, { ...plan, bars: 12, feeBps: 0 }, "America/New_York");
  assert.equal(run.trades.length, 3);
  closeEnough(run.trades[0].realizedPnlPct, 20);
  closeEnough(run.trades[1].returnPct, -10);
  closeEnough(run.trades[1].realizedPnlPct, -12);
  assert.equal(run.trades[2].realizedPnlPct, 0);
  const { metrics } = run;
  assert.deepEqual([metrics.wins, metrics.losses, metrics.breakevens], [1, 1, 1]);
  closeEnough(metrics.winRatePct, 100 / 3);
  closeEnough(metrics.profitFactor, 20 / 12);
  closeEnough(metrics.avgWinPct, 20);
  closeEnough(metrics.avgLossPct, -12);
  closeEnough(metrics.expectancyPct, 8 / 3);
  closeEnough(metrics.realizedPnlPct, 8);
  assert.equal(metrics.tradeExitDayZone, "America/New_York");
  assert.equal(metrics.tradeExitDays, 2);
  assert.equal(metrics.winningTradeExitDays, 1);
  assert.equal(metrics.tradeExitDayWinRatePct, 50);
  assert.deepEqual(metrics.unavailable, {});
  const weekly = evaluateStrategy(history, { ...plan, bars: 12, feeBps: 0, interval: 10080 });
  assert.equal(weekly.metrics.tradeExitDayWinRatePct, null);
  assert.match(weekly.metrics.unavailable.tradeExitDayWinRatePct, /daily or intraday/);
  closeEnough(weekly.metrics.profitFactor, 20 / 12);
  const winnersOnly = evaluateStrategy(history.slice(0, 24), { ...plan, bars: 4, feeBps: 0 });
  assert.equal(winnersOnly.metrics.profitFactor, null);
  assert.equal(winnersOnly.metrics.unavailable.profitFactor, "No losing trades.");
  assert.equal(winnersOnly.metrics.tradeExitDayWinRatePct, 100);
});

test("report candles, signals, open fills and close returns are chronological and prefix-stable", () => {
  const history = [...prior, rise, { ...held, volume: 0 }, fall, sold];
  const result = evaluateStrategy(history, plan);
  const { series } = result;
  assert.deepEqual(series.map(({ time, signal, fill }) => [time, signal, fill]), [
    [time(20), "entry", undefined],
    [time(21), "entry", "entry"],
    [time(22), "exit", undefined],
    [time(25), undefined, "exit"],
  ]);
  assert.deepEqual(series.map(({ open, high, low, close }) => [open, high, low, close]),
    history.slice(20).map(({ open, high, low, close }) => [open, high, low, close]));
  assert.equal(series[1].volume, 0);
  assert.equal(Object.hasOwn(series[0], "volume"), false);
  assert.equal(series[0].equityPct, 0, "The first close's signal can only fill on a future open");
  closeEnough(series[0].buyHoldPct, 100 * (110 / 101 - 1));
  closeEnough(series[1].equityPct, 100 * (132 / 121.2 - 1));
  closeEnough(series[2].equityPct, 100 * (80 / 121.2 - 1));
  assert.equal(series.at(-1).equityPct, result.returnPct);
  assert.equal(series.at(-1).buyHoldPct, result.buyHoldPct);
  for (let count = 1; count < series.length; count++) {
    const prefix = evaluateStrategy(history.slice(0, 20 + count), plan);
    assert.deepEqual(prefix.series, series.slice(0, count), "Future closes do not alter earlier readings or fills");
  }
});

test("an open trade uses the last completed close and the last signal alone never fills", () => {
  const result = evaluateStrategy([...prior, rise, held, fall, { ...sold, complete: false }], plan);
  assert.equal(result.to, fall.time);
  assert.equal(result.signal, "Exit signal");
  assert.deepEqual(result.trades, []);
  assert.deepEqual(result.openPosition, { time: time(21), price: 120, signalTime: time(20) });
  closeEnough(result.returnPct, 100 * (80 / 121.2 - 1));
  assert.equal(result.openPositionMark.time, fall.time);
  assert.equal(result.openPositionMark.close, 80);
  assert.equal(result.openPositionMark.entryFeeBps, 100);
  closeEnough(result.openPositionMark.grossReturnPct, 100 * (80 / 120 - 1));
  closeEnough(result.openPositionMark.returnPct, result.returnPct);
  assert.equal(result.metrics.realizedPnlPct, 0);
  assert.equal(result.metrics.expectancyPct, null);
  assert.equal(result.metrics.winRatePct, null);
  assert.equal(result.metrics.unavailable.winRatePct, "No closed trades.");
  closeEnough(result.maxDrawdownPct, 100 * (1 - 80 / 132));
  const latestEntry = evaluateStrategy([...prior, rise, { ...held, complete: false }], plan);
  assert.equal(latestEntry.signal, "Entry signal");
  assert.equal(latestEntry.to, rise.time);
  assert.equal(latestEntry.openPosition, null);
  assert.equal(latestEntry.returnPct, 0);
  assert.deepEqual(latestEntry.trades, []);
});

test("Wilder RSI seeds on 14 changes and triggers both crossing directions", () => {
  const decline = Array.from({ length: 15 }, (_, index) => candle(index, 100 - index));
  const recovery = [
    ...decline,
    candle(15, 92),
    candle(16, 132, 94),
    candle(17, 117),
    candle(18, 120, 123),
  ];
  const rsi = strategySignals(recovery, "rsi");
  assert.deepEqual(rsi.slice(0, 15), Array(15).fill(null));
  assert.equal(rsi[15].before, 0);
  assert.equal(rsi[15].enter, true);
  assert.equal(rsi[15].exit, false);
  closeEnough(rsi[15].value, 100 * 6 / 19);
  closeEnough(rsi[16].value, 100 * 638 / 807);
  closeEnough(rsi[17].value, 100 * 8294 / 13431);
  assert.equal(rsi[17].exit, true);
  assert.equal(rsi[17].enter, false);
  const flat = strategySignals(Array.from({ length: 16 }, (_, index) => candle(index, 100)), "rsi");
  assert.deepEqual(flat[15], { enter: false, exit: false, value: 50, before: 50 });
  const testRun = evaluateStrategy(recovery, { ...plan, feeBps: 0, strategy: "rsi" });
  assert.equal(testRun.trades.length, 1);
  assert.equal(testRun.trades[0].entryPrice, 94);
  assert.equal(testRun.trades[0].exitPrice, 123);
  closeEnough(testRun.returnPct, 100 * (123 / 94 - 1));
});

test("RSI screens request earlier warmup in the same read, preserve their window, and exclude the forming candle", async () => {
  const closes = [
    ...Array.from({ length: 100 }, (_, i) => 100 + i * 4),
    ...Array.from({ length: 17 }, (_, i) => 495 - i),
    485,
  ];
  const completed = closes.map((close, index) => candle(index, close));
  const forming = candle(completed.length, 1000);
  const input = { ...plan, mode: "screen", strategy: "rsi", bars: 2 };
  const posted = [], charges = [];
  const strategyFixture = (available) => dependencies((key, endpoint, params, charge) => {
    posted.push({ key, endpoint, outputsize: params.outputsize });
    charge();
    return providerHistory(available.slice(-Number(params.outputsize)));
  }, (...charge) => charges.push(charge));
  const now = (forming.time + 30) * 1000;
  const [full] = (await runStrategy(input, strategyFixture([...completed, forming]), now)).rows;
  const [limited] = (await runStrategy(input, strategyFixture([...completed, forming].slice(-18)), now)).rows;
  const [before, latest] = withStudies(completed, ["rsi14"]).slice(-2);
  assert.deepEqual(posted, Array(2).fill({ key: fakeKey, endpoint: "time_series", outputsize: "268" }));
  assert.deepEqual(charges, Array(2).fill([fakeKey, "basic", 1]));
  assert.deepEqual(full.series.map((bar) => bar.time), [before.time, latest.time]);
  assert.deepEqual(limited.series.map((bar) => bar.time), [before.time, latest.time]);
  assert.equal(full.warmupBars, completed.length - 2);
  assert.equal(limited.warmupBars, 15);
  assert.equal(full.signal, "No new signal");
  assert.equal(limited.signal, "Entry signal");
  assert.equal(full.evidence.before, before.rsi14);
  assert.equal(full.evidence.value, latest.rsi14);
});

test("a custom RSI exit scales the warmup without exceeding the provider's candle cap", async () => {
  const available = Array.from({ length: 210 }, (_, index) => candle(index, 100 + index));
  const input = { ...plan, mode: "screen", strategy: "custom", bars: 1000, rules: {
    entry: { kind: "donchian", period: 20 },
    exit: { kind: "rsi", period: 200, threshold: 70 },
  } };
  const sizes = [];
  const result = await runStrategy(input, dependencies((_key, _endpoint, params) => {
    sizes.push(Number(params.outputsize));
    return providerHistory(available);
  }), (available.at(-1).time + 60) * 1000);
  assert.deepEqual(sizes, [4602]);
  assert.equal(result.rows[0].warmupBars, 201);
  assert.equal(result.rows[0].bars, 9);
  assert.equal(result.rows[0].to, available.at(-1).time);
});

test("one frozen cutoff excludes a forming provider candle and screens without backtest fields", async () => {
  const requests = [], charges = [];
  const input = { ...plan, mode: "screen" };
  const source = providerHistory([...prior, rise, { ...held, volume: 0 }, fall]);
  const cut = (fall.time + 30) * 1000;
  const stub = dependencies((key, route, params, charge) => {
    requests.push({ key, route, params });
    charge();
    return source;
  }, (...charge) => charges.push(charge));
  const output = await runStrategy(input, stub, cut);
  assert.deepEqual(requests, [{
    key: fakeKey, route: "time_series",
    params: { symbol: "AAPL", mic_code: "XNAS", interval: "1min", timezone: "UTC", order: "asc", outputsize: "25", adjust: "splits" },
  }]);
  assert.deepEqual(charges, [[fakeKey, "basic", 1]]);
  assert.equal(output.asOf, cut / 1000);
  assert.deepEqual(output.rows, [{
    symbol: "AAPL@XNAS", exchange: "NASDAQ", currency: "USD", from: rise.time, to: held.time,
    bars: 2, warmupBars: 20, close: 132, signal: "Entry signal",
    evidence: { enter: true, exit: false, upper: 111, lower: 90 },
    series: [
      { time: rise.time, open: 100, high: 111, low: 99, close: 110, complete:true, signal: "entry",
        signalEvidence: { indicator: "donchian", lookback: 20, level: 105 } },
      { time: held.time, open: 120, high: 133, low: 119, close: 132, complete:true, volume: 0, signal: "entry",
        signalEvidence: { indicator: "donchian", lookback: 20, level: 111 } },
    ],
    candleContext: prior.slice(-candleContextBars),
    lastTrigger: { time:held.time, signal:"entry", close:held.close,
      signalEvidence:{ indicator:"donchian", lookback:20, level:111 }, barsAgo:0 },
  }]);
  assert.equal(getStrategyRun(output.id), output);
  assert.equal(getStrategyRun("absent"), null);
  const atBoundary = await runStrategy(input, stub, (fall.time + 60) * 1000);
  assert.equal(atBoundary.rows[0].to, fall.time);
  assert.equal(atBoundary.rows[0].signal, "Exit signal");
  assert.deepEqual(getStrategyRun(output.id).rows[0].series, output.rows[0].series, "Later reports leave the saved chart intact");
});

test("daily cutoffs use the exchange’s next period even after the UTC date changes", async () => {
  const history = [...prior, rise, held].map((bar, index) => ({
    ...bar,
    time: Date.UTC(2026, 2, 1 + index) / 1000,
  }));
  const source = providerHistory(history, { exchange_timezone: "America/New_York" });
  const input = { ...plan, interval: 1440, mode: "screen" };
  const stub = dependencies(() => source);
  const stillSameDate = await runStrategy(input, stub, Date.parse("2026-03-23T03:59:59Z"));
  assert.equal(stillSameDate.rows[0].to, history.at(-2).time);
  const nextDate = await runStrategy(input, stub, Date.parse("2026-03-23T04:00:00Z"));
  assert.equal(nextDate.rows[0].to, history.at(-1).time);
});

test("dated research keeps the inclusive final market day and clips the provider overlap", async () => {
  const timeOn = (date) => Date.parse(date) / 1000;
  const history = [
    ...prior.map((bar, index) => ({ ...bar, time: Date.UTC(2026, 10, index + 1) / 1000 })),
    { ...rise, time: timeOn("2026-11-27") },
    { ...held, time: timeOn("2026-11-30") },
    { ...fall, time: timeOn("2026-12-01") },
  ];
  const input = { ...plan, interval: 1440, dateRange: { from: "2026-11-27", to: "2026-11-30" } };
  const fixture = (includesBoundary = false) => dependencies((key, endpoint, params) => {
    const upper = timeOn(params.end_date);
    const supplied = history.filter((bar) => bar.time < upper || (includesBoundary && bar.time === upper));
    return providerHistory(supplied, { exchange_timezone: "America/New_York" });
  });
  const asOf = Date.parse("2026-12-13T10:00:00Z");
  const run = await runStrategy(input, fixture(), asOf);
  assert.equal(run.queries[0].params.end_date, "2026-12-01");
  assert.deepEqual(run.plan.dateRange, input.dateRange);
  assert.deepEqual(run.rows[0].series.map(({ time }) => time), [timeOn("2026-11-27"), timeOn("2026-11-30")]);
  assert.equal(run.rows[0].close, held.close);
  assert.equal(run.rows[0].openPosition.time, timeOn("2026-11-30"));
  assert.equal(run.rows[0].openPositionMark.time, timeOn("2026-11-30"));
  const overlap = await runStrategy(input, fixture(true), asOf);
  assert.deepEqual(overlap.rows[0].series, run.rows[0].series);
  const stillForming = await runStrategy(input, fixture(), Date.parse("2026-11-30T20:30:00Z"));
  assert.equal(stillForming.rows[0].to, timeOn("2026-11-27"));
  assert.equal(stillForming.rows[0].openPosition, null);
});

test("per-symbol failures preserve successful research and a quota error skips remaining requests", async () => {
  const output = [], ledger = [];
  const source = providerHistory([...prior, rise, held]);
  const stub = dependencies((key, route, params, charge) => {
    output.push(params.symbol);
    charge();
    if (params.symbol === "TSLA") throw Object.assign(new Error("Listing unavailable"), { status: 403 });
    return source;
  }, (key, tier, credits) => {
    ledger.push({ key, tier, credits });
    if (ledger.length === 3) throw Object.assign(new Error("History credits exhausted"), { status: 429 });
  });
  const input = { ...plan, symbols: ["AAPL@XNAS", "TSLA", "BTC/USD", "ETH/USD"] };
  const done = await runStrategy(input, stub, (held.time + 60) * 1000);
  assert.deepEqual(output, ["AAPL", "TSLA", "BTC/USD"]);
  assert.deepEqual(ledger, Array(3).fill({ key: fakeKey, tier: "basic", credits: 1 }));
  assert.equal(done.rows[0].openPosition.price, 120);
  assert.deepEqual(done.rows.slice(1), [
    { symbol: "TSLA", error: "Listing unavailable" },
    { symbol: "BTC/USD", error: "History credits exhausted" },
    { symbol: "ETH/USD", error: "Skipped after the provider credit limit." },
  ]);
  assert.equal(getStrategyRun(done.id), done);
});

test("missing credentials, insufficient data and lost access have distinct failure paths", async () => {
  const stub = dependencies(() => assert.fail("Unexpected provider request"));
  await assert.rejects(runStrategy(plan, { ...stub, getKey: () => "" }), { status: 409 });
  const samples = providerHistory(prior);
  const shortRun = await runStrategy(plan, dependencies(() => samples), time(21) * 1000);
  assert.match(shortRun.rows[0].error, /Too few completed candles/);
  const attempted = [];
  const stopped = await runStrategy(
    { ...plan, symbols: ["AAPL", "MSFT", "BTC/USD"] },
    dependencies((key, route, { symbol }) => {
      attempted.push(symbol);
      if (symbol === "AAPL") throw null;
      throw Object.assign(new Error("Provider rejected credentials"), { status: 401 });
    }),
  );
  assert.deepEqual(attempted, ["AAPL", "MSFT"]);
  assert.deepEqual(stopped.rows.map(({ error }) => error), [
    "The provider could not supply usable candle history.",
    "Provider rejected credentials",
    "Skipped after the provider sign-in error.",
  ]);
});

test("saved run retention evicts old chart data under candle pressure and keeps the newest reports", async () => {
  const maxPlan = { ...plan, mode: "screen", bars: 1000, symbols: ["AAPL", "MSFT", "NVDA", "GOOGL", "TSLA", "AMZN"] };
  const history = Array.from({ length: 1030 }, (_, index) => candle(index, 100 + (index % 7)));
  const source = providerHistory(history);
  const fixture = dependencies(() => source);
  const created = [];
  for (let i = 0; i < 17; i++) {
    const run = await runStrategy(maxPlan, fixture, time(1031) * 1000);
    assert.equal(run.rows.flatMap((row) => row.series).length, 6000);
    assert.equal(run.rows[0].series[0].time, time(30), "Warmup candles stay outside the report");
    assert.equal(run.rows[0].series.at(-1).time, time(1029));
    created.push(run.id);
    assert.ok(getStrategyRun(run.id));
  }
  assert.equal(getStrategyRun(created[0]), null, "The candle budget applies before the run-count limit");
  assert.equal(getStrategyRun(created.at(-2)).rows[0].series.length, 1000);
  assert.equal(getStrategyRun(created.at(-1)).rows[0].series.length, 1000);
});

test("cancelled research stops between provider calls and never saves an orphan report", async () => {
  const controller = new AbortController();
  const held = Promise.withResolvers();
  const started = Promise.withResolvers();
  const requested = [];
  const run = runStrategy({ ...plan, symbols: ["AAPL", "MSFT", "ETH/USD"] }, {
    ...dependencies((_key, _route, { symbol }) => {
      requested.push(symbol);
      started.resolve();
      return held.promise;
    }),
    signal: controller.signal,
    runStore: { save: () => assert.fail("A cancelled result must not be saved") },
  });
  const cancelled = assert.rejects(run, { name: "AbortError" });
  await started.promise;
  controller.abort();
  held.resolve(providerHistory(prior));
  await cancelled;
  assert.deepEqual(requested, ["AAPL"]);
});
