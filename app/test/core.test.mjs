import test from "node:test";
import assert from "node:assert/strict";
import { createChartCore } from "../public/chart-engine/core.js";
import { panPriceRange, zoomPriceRange } from "../public/chart-engine/scale.js";

function bar(time, close = 100, extra = {}) {
  return {
    time,
    open: close,
    high: close + 1,
    low: close - 1,
    close,
    ...extra,
  };
}

test("history sorts, deduplicates, validates, preserves studies, and owns its copy", () => {
  const core = createChartCore({ maxBars: 3 });
  const latest = bar(360, 107, { sma20: 103.2, volume: 80, complete: false });
  core.setHistory([
    latest,
    bar(0),
    bar(120),
    bar(180, 108),
    bar(180, 101),
    bar(480, 104, { high: 50 }),
    bar(540, NaN),
  ]);
  assert.deepEqual(
    core.getBars().map((row) => row.time),
    [120, 180, 360],
  );
  assert.equal(core.getBars()[1].close, 101);
  latest.close = 666;
  core.getBars().reverse();
  assert.deepEqual(core.getBars().at(-1), {
    time: 360,
    open: 107,
    high: 108,
    low: 106,
    close: 107,
    sma20: 103.2,
    volume: 80,
    complete: false,
  });
  assert.throws(() => {
    core.getBars().at(-1).close = 800;
  }, TypeError);
  assert.equal(
    core.setHistory([bar(120), bar(180, 101), core.getBars().at(-1)]),
    false,
  );
});

test("ordered and shuffled histories keep the latest valid duplicate and scalar study fields", () => {
  const metadata = {
    volume: 0,
    complete: false,
    signal: "flat",
    sma20: null,
    invalid: Infinity,
    notes: ["discard"],
    ["__proto__"]: "study label",
  };
  const latest = bar(120, 102, metadata);
  const invalid = bar(120, 103, { high: 100 });
  const end = bar(360, 104);
  const expected = [
    bar(120, 102, { volume: 0, complete: false, signal: "flat", sma20: null, ["__proto__"]: "study label" }),
    end,
  ];
  const core = createChartCore({ maxBars: 2 });
  core.setHistory([bar(0), bar(120, 101), latest, invalid, end]);
  assert.deepEqual(core.getBars(), expected);
  assert.ok(Object.isFrozen(core.getBars()[0]));
  assert.equal(core.setHistory([bar(120, 101), end, bar(0), latest, invalid]), false);
  assert.deepEqual(core.getBars(), expected);
});

test("revisioned updates can amend a different candle and preserve later revisions", () => {
  const core = createChartCore();
  core.setHistory([bar(0), bar(60), bar(180)], { revision: 10 });
  assert.equal(core.updateBars([bar(180, 106)], { revision: 12 }), true);
  assert.equal(
    core.updateBars([bar(180, 94), bar(120, 103)], { revision: 11 }),
    true,
  );
  assert.equal(
    core.updateBars([bar(120, 999), bar(180, 999)], { revision: 9 }),
    false,
  );
  assert.equal(core.updateBars([bar(180, 88)], { revision: 12 }), false);
  assert.deepEqual(
    core.getBars().map((row) => row.close),
    [100, 100, 103, 106],
  );
  assert.equal(core.setHistory([bar(180, 89)], { revision: 10 }), false);
  assert.equal(
    core.setHistory([bar(180, 109)], { revision: 1, resetRevision: true }),
    true,
  );
  assert.equal(core.updateBars([bar(240, 110)], { revision: 2 }), true);
  assert.deepEqual(
    core.getBars().map((row) => row.close),
    [109, 110],
  );
});

test("raw ticks use order, reserve missing periods, retain late corrections, and bound history", () => {
  const core = createChartCore({ maxBars: 3 });
  for (const tick of [
    { time: 126, price: 98, id: "second" },
    { time: 126, price: 5000, id: "second" },
    { time: 128, price: 104 },
    { time: 125, price: 97 },
    { time: 128, price: 104 },
    { time: 320, price: 112 },
    { time: 129, price: 101 },
    { time: 366, price: 109 },
  ])
    core.pushTick(tick);
  assert.deepEqual(core.getBars(), [
    { time: 120, open: 97, high: 104, low: 97, close: 101, complete: true },
    { time: 300, open: 112, high: 112, low: 112, close: 112, complete: true },
    { time: 360, open: 109, high: 109, low: 109, close: 109, complete: false },
  ]);
  assert.equal(core.pushTick({ time: 61, price: 89 }), false);
  assert.equal(core.pushTick({ time: 420, price: 117 }), true);
  assert.deepEqual(
    core.getBars().map((row) => row.time),
    [300, 360, 420],
  );
});

test("raw ticks respect a history watermark and explicit sequence on timestamp ties", () => {
  const core = createChartCore();
  core.setHistory([bar(120, 95, { open: 94, low: 93 })], {
    confirmedThrough: 134,
  });
  assert.equal(core.pushTick({ time: 134, price: 1 }), false);
  assert.equal(core.pushTick({ time: 135, price: 100, sequence: 20 }), true);
  assert.equal(core.pushTick({ time: 135, price: 90, sequence: 19 }), true);
  assert.equal(core.pushTick({ time: 136, price: 102, sequence: 21 }), true);
  assert.equal(core.pushTick({ time: 135, price: 83, sequence: 18 }), true);
  assert.deepEqual(core.getBars().at(-1), {
    time: 120,
    open: 94,
    high: 102,
    low: 83,
    close: 102,
    complete: false,
  });
});

test("a pinned viewport survives prepends, new candles, resize and a series switch", () => {
  const core = createChartCore({ key: "BTC/USD", visibleBars: 5, maxBars: 20 });
  core.setHistory(Array.from({ length: 10 }, (_, i) => bar(300 + 60 * i)));
  assert.equal(core.pan(-2), true);
  assert.deepEqual(
    core.getVisibleBars().map((r) => r.time),
    [480, 540, 600, 660, 720],
  );
  const old = core.getViewport();
  core.updateBars([bar(60), bar(900), bar(960)]);
  assert.deepEqual(
    core.getVisibleBars().map((r) => r.time),
    [480, 540, 600, 660, 720],
  );
  assert.equal(core.getFrame({ width: 900, height: 500 }).to, old.to);
  assert.equal(core.getFrame({ width: 460, height: 240 }).from, old.from);
  assert.equal(core.latest(), true);
  assert.deepEqual(
    core.getVisibleBars().map((r) => r.time),
    [720, 780, 840, 900, 960],
  );
  core.pan(-2);
  assert.equal(core.setSeries({ intervalSeconds: 120 }), true);
  assert.equal(core.getBars().length, 0);
  core.setHistory(Array.from({ length: 9 }, (_, i) => bar(i * 120)));
  assert.equal(core.getViewport().to, 840);
  assert.equal(core.getViewport().follow, false);
  core.setSeries({ key: "ETH/USD", intervalSeconds: 60 });
  core.setHistory([bar(2000), bar(2060)]);
  assert.equal(core.getViewport().key, "ETH/USD");
  assert.equal(core.getViewport().follow, true);
  assert.equal(core.getViewport().to, 2060);
});

test("zoom preserves a pointer anchor to within a bar and oldest views clamp after eviction", () => {
  const core = createChartCore({ visibleBars: 8, maxBars: 12 });
  core.setHistory(Array.from({ length: 12 }, (_, i) => bar(i * 60)));
  core.pan(-2);
  const before = core.getViewport(),
    pivot = (before.startIndex + before.endIndex) / 2;
  assert.equal(core.zoom(0.5, 0.5), true);
  const after = core.getViewport();
  assert.ok(Math.abs(pivot - (after.startIndex + after.endIndex) / 2) <= 1);
  core.pan(-20);
  core.updateBars([bar(720), bar(780)]);
  assert.equal(core.getViewport().from, 120);
  assert.equal(core.getViewport().to, 300);
  assert.equal(core.getViewport().follow, false);
});

test("an explicit timestamp range retains both dates when a missing interior candle is filled", () => {
  const core = createChartCore({ maxBars: 12 });
  core.setHistory([0, 60, 180, 240, 300, 360, 480].map((time) => bar(time)));
  core.setViewport({ from: 60, to: 300 });
  core.updateBars([bar(120), bar(420), bar(540)]);
  assert.deepEqual(
    core.getVisibleBars().map((row) => row.time),
    [60, 120, 180, 240, 300],
  );
  core.pan(1);
  assert.deepEqual(
    core.getVisibleBars().map((row) => row.time),
    [120, 180, 240, 300, 360],
  );
});

test("ordinal and elapsed frames map price and time with explicit gaps", () => {
  const core = createChartCore({ intervalSeconds: 60 });
  core.setHistory([bar(0), bar(60), bar(300)]);
  const dimensions = { left: 10, top: 20, width: 300, height: 200, padding: 0 };
  const compact = core.getFrame(dimensions);
  assert.deepEqual(compact.domain, { low: 99, high: 101 });
  assert.equal(compact.xAt(0), 60);
  assert.equal(compact.xForTime(120), null);
  assert.equal(compact.timeAt(160), 60);
  assert.equal(compact.priceAt(compact.yForPrice(99.75)), 99.75);
  assert.equal(compact.indexAt(0), -1);
  core.setSeries({ timeMode: "elapsed" });
  const elapsed = core.getFrame({ ...dimensions, priceValues: [60, NaN] });
  assert.equal(elapsed.domain.low, 60);
  assert.equal(elapsed.indexAt(elapsed.xAt(2)), 2);
  assert.equal(elapsed.indexAt(elapsed.xForTime(180)), -1);
  assert.equal(elapsed.timeAt(elapsed.xForTime(240)), null);
  assert.equal(core.getBars().length, 3);
});

test("manual price ranges override studies and survive updates, layout and time mode", () => {
  const core = createChartCore({ key: "AAPL" });
  const layout = {
    left: 10, top: 20, width: 300, height: 200, priceValues: [85, 106],
  };
  const range = { low: 98, high: 102 };
  core.setHistory([bar(0)]);
  assert.equal(core.getPriceRange(), null);
  assert.equal(core.setPriceRange(range), true);
  assert.equal(core.setPriceRange({ low: 98, high: 102 }), false);
  range.high = 110;
  core.getPriceRange().low = 10;
  const initial = core.getFrame(layout);
  assert.deepEqual(initial.domain, { low: 98, high: 102 });
  assert.equal(initial.yForPrice(102), 20);
  assert.equal(initial.yForPrice(98), 220);
  assert.equal(initial.priceAt(170), 99);
  initial.domain.high = 120;
  assert.equal(core.getPriceRange().high, 102);

  core.pushTick({ time: 63, price: 108 });
  assert.equal(core.getVisibleBars().at(-1).close, 108);
  core.updateBars([bar(120, 111)]);
  core.setHistory([bar(60, 109), bar(120, 112)]);
  assert.equal(core.setSeries({ key: "AAPL", intervalSeconds: 60 }), false);
  assert.equal(core.setSeries({ timeMode: "elapsed" }), true);
  const resized = core.getFrame({ ...layout, width: 180, height: 100 });
  assert.deepEqual(resized.domain, { low: 98, high: 102 });
  assert.equal(resized.yForPrice(98), 120);
  assert.equal(resized.priceAt(45), 101);

  assert.equal(core.setPriceRange(null), true);
  assert.equal(core.setPriceRange(null), false);
  assert.deepEqual(core.getFrame({ ...layout, padding: 0 }).domain, {
    low: 85, high: 113,
  });
});

test("manual price range resets when the symbol or interval changes", () => {
  const core = createChartCore({ key: "AAPL", intervalSeconds: 60 });
  const layout = { width: 300, height: 200, padding: 0 };
  core.setHistory([bar(0)]);
  core.setPriceRange({ low: 25, high: 55 });
  assert.equal(core.setSeries({ key: "MSFT", preserveViewport: true }), true);
  assert.equal(core.getPriceRange(), null);
  core.setHistory([bar(0, 300)]);
  assert.deepEqual(core.getFrame(layout).domain, { low: 299, high: 301 });
  core.setPriceRange({ low: 270, high: 320 });
  assert.equal(core.setSeries({ intervalSeconds: 300 }), true);
  assert.equal(core.getPriceRange(), null);
  core.setHistory([bar(0, 320)]);
  assert.deepEqual(core.getFrame(layout).domain, { low: 319, high: 321 });
});

test("invalid manual price bounds leave the last range intact", () => {
  const core = createChartCore();
  const range = { low: 1, high: 1e307 };
  core.setPriceRange(range);
  for (const invalid of [
    undefined, { low: 0 }, { low: "0", high: 5 }, { low: 6, high: 6 },
    { low: 7, high: 6 }, { low: NaN, high: 5 }, { low: 0, high: Infinity },
    { low: -Number.MAX_VALUE, high: Number.MAX_VALUE },
  ]) {
    assert.throws(() => core.setPriceRange(invalid), RangeError);
    assert.deepEqual(core.getPriceRange(), range);
  }
  const frame = core.getFrame({ top: 20, width: 300, height: 200 });
  assert.equal(frame.yForPrice(1), 220);
  assert.equal(frame.priceAt(220), 1);
  assert.equal(frame.yForPrice(5e306), 120);
  assert.equal(frame.priceAt(120), 5e306);
});

test("vertical zoom preserves the price beneath its anchor and vertical pan preserves span", () => {
  const range = { low: 90, high: 110 };
  const zoomed = zoomPriceRange(range, 2, 0.25);
  assert.deepEqual(zoomed, { low: 97.5, high: 107.5 });
  assert.equal(zoomed.high - 0.25 * (zoomed.high - zoomed.low), 105);
  assert.deepEqual(zoomPriceRange(zoomed, 0.5, 0.25), range);
  assert.deepEqual(panPriceRange(range, 0.25), { low: 95, high: 115 });
  assert.deepEqual(panPriceRange(range, -0.25), { low: 85, high: 105 });
  assert.equal(zoomPriceRange(range, Number.MAX_VALUE), null);
  assert.equal(zoomPriceRange(range, Number.MIN_VALUE), null);
  assert.equal(panPriceRange(range, Number.MAX_VALUE), null);
});

test("integrators provide exchange-aligned or calendar-aligned tick bucket starts", () => {
  const core = createChartCore({
    intervalSeconds: 3600,
    bucketStart: (time, interval) =>
      Math.floor((time - 1800) / interval) * interval + 1800,
  });
  core.pushTick({ time: 5405, price: 20 });
  core.pushTick({ time: 5500, price: 21 });
  core.pushTick({ time: 9100, price: 22 });
  assert.deepEqual(
    core.getBars().map((row) => row.time),
    [5400, 9000],
  );
});

test("raw monthly ticks use the actual leap-February boundary and shared history labels", () => {
  const at = (iso) => Date.parse(iso) / 1000;
  const february = at("2024-02-01T00:00:00Z");
  const march = at("2024-03-01T00:00:00Z");
  const bucketStart = (time) => {
    const date = new Date(time * 1000);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 1000;
  };
  const core = createChartCore({ intervalSeconds: 30 * 86400, bucketStart });
  const confirmedThrough = march - 60;
  core.setHistory([bar(february, 90, { complete: false })], { confirmedThrough });
  assert.equal(core.pushTick({ time: confirmedThrough, price: 99 }), false);
  assert.equal(core.pushTick({ time: march - 0.25, price: 93 }), true);
  assert.equal(core.pushTick({ time: march, price: 101 }), true);
  assert.equal(core.pushTick({ time: march - 0.5, price: 87 }), true);
  assert.deepEqual(core.getBars(), [
    { time: february, open: 90, high: 93, low: 87, close: 93, complete: true },
    { time: march, open: 101, high: 101, low: 101, close: 101, complete: false },
  ]);
  core.updateBars([bar(february, 92, { complete: true })]);
  assert.equal(core.pushTick({ time: march - 0.1, price: 150 }), false);
  assert.equal(core.getBars()[0].close, 92);
});

test("calendar DST and irregular sessions share their exact native bounds with raw ticks", () => {
  const at = (iso) => Date.parse(iso) / 1000;
  const fixtures = [
    [7 * 86400, [
      ["2026-03-02T05:00:00Z", "2026-03-09T04:00:00Z"],
      ["2026-03-09T04:00:00Z", "2026-03-16T04:00:00Z"],
    ]],
    [30 * 86400, [
      ["2026-03-01T05:00:00Z", "2026-04-01T04:00:00Z"],
      ["2026-04-01T04:00:00Z", "2026-05-01T04:00:00Z"],
    ]],
    [86400, [
      ["2026-11-27T14:30:00Z", "2026-11-27T18:00:00Z"],
      ["2026-11-30T14:30:00Z", "2026-11-30T21:00:00Z"],
    ]],
  ];
  for (const [intervalSeconds, ranges] of fixtures) {
    const sessions = ranges.map(([start, end]) => [at(start), at(end)]);
    const [[first, close], [next]] = sessions;
    const core = createChartCore({ intervalSeconds });
    const bucketStart = (time, intervalHint) => {
      assert.equal(intervalHint, intervalSeconds);
      return sessions.find(([start, end]) => time >= start && time < end)?.[0] ?? null;
    };
    assert.equal(core.setSeries({ bucketStart }), true);
    core.setHistory([bar(first, 90, { complete: false })]);
    if (close < next) assert.equal(core.pushTick({ time: close, price: 120 }), false);
    assert.equal(core.pushTick({ time: close - 1, price: 93 }), true);
    assert.equal(core.pushTick({ time: next, price: 101 }), true);
    assert.equal(core.pushTick({ time: close - 0.5, price: 92 }), true);
    assert.deepEqual(core.getBars().map(({ time, close, complete }) => [time, close, complete]), [
      [first, 92, true],
      [next, 101, false],
    ]);
  }
});

test("a new bucket resolver resets series identity and null restores fixed intervals", () => {
  const bySession = (time) => time < 7 ? null : 7;
  const core = createChartCore({ intervalSeconds: 10, bucketStart: bySession });
  core.setHistory([bar(6)], { revision: 5, confirmedThrough: 8 });
  assert.equal(core.getBars()[0].time, 6, "authoritative history keeps provider labels");
  assert.equal(core.pushTick({ time: 8, price: 30 }), false);
  assert.equal(core.pushTick({ time: 9, price: 21, id: "same" }), true);
  assert.equal(core.setSeries({ bucketStart: bySession }), false);
  assert.equal(core.setSeries({ bucketStart: undefined }), false);
  assert.equal(core.pushTick({ time: 9, price: 24, id: "same" }), false);
  assert.throws(() => core.setSeries({ bucketStart: 0 }), TypeError);
  assert.deepEqual(core.getBars().map(({ time }) => time), [6, 7]);

  assert.equal(core.setSeries({ bucketStart: null }), true);
  assert.deepEqual(core.getBars(), []);
  assert.equal(core.setSeries({ bucketStart: null }), false);
  assert.equal(core.pushTick({ time: 3, price: 30, id: "same" }), true);
  assert.equal(core.getBars()[0].time, 0);
  assert.equal(core.setHistory([bar(0, 20)], { revision: 1 }), true);
  assert.equal(core.updateBars([bar(7)]), true, "native updates keep their supplied timestamps");

  const invalid = [null, undefined, NaN, Infinity, 1.25, 100, Number.MAX_SAFE_INTEGER + 1];
  const rejected = createChartCore({
    bucketStart: (time) => time < invalid.length ? invalid[time] : 9,
  });
  for (const time of invalid.keys()) {
    assert.equal(rejected.pushTick({ time, price: 30, id: "valid" }), false);
    assert.deepEqual(rejected.getBars(), []);
  }
  assert.equal(rejected.pushTick({ time: 10, price: 30, id: "valid" }), true);
  assert.equal(createChartCore({ bucketStart: null }).pushTick({ time: 3, price: 4 }), true);
});

test("elapsed zoom keeps the observed candle under the cursor across a two-day gap", () => {
  const core = createChartCore({ visibleBars: 40, timeMode: "elapsed" });
  const rows = Array.from({ length: 60 }, (_, i) =>
    bar(i * 60 + (i >= 30 ? 172800 : 0)),
  );
  core.setHistory(rows);
  const layout = { left: 15, width: 1000, height: 300 };
  const time = rows[22].time,
    before = core.getFrame(layout);
  const x = before.xForTime(time);
  assert.equal(before.timeAt(x), time);
  assert.equal(core.zoom(0.5, (x - layout.left) / layout.width), true);
  const after = core.getFrame(layout);
  assert.equal(after.bars.length, 20);
  assert.ok(Math.abs(after.xForTime(time) - x) <= after.step);
  assert.equal(after.timeAt(x), time);
  assert.equal(after.indexAt(after.xForTime(1800)), -1);
  assert.equal(after.timeAt(after.xForTime(1800)), null);
});

test("elapsed drag moves a real candle by screen fraction and respects loaded edges", () => {
  const core = createChartCore({ visibleBars: 40, timeMode: "elapsed" });
  const rows = Array.from({ length: 60 }, (_, i) =>
    bar(i * 60 + (i >= 30 ? 1200 : 0)),
  );
  core.setHistory(rows);
  const layout = { width: 1000, height: 300 };
  const time = rows[35].time,
    before = core.getFrame(layout);
  const anchor = before.xForTime(time) / layout.width;
  assert.equal(core.panBetween(anchor, anchor - 0.12), false);
  assert.equal(core.getViewport().follow, true);
  assert.equal(core.panBetween(anchor, anchor + 0.12), true);
  const after = core.getFrame(layout);
  assert.ok(
    Math.abs(after.xForTime(time) - (anchor + 0.12) * layout.width) <=
      after.step,
  );
  assert.equal(after.bars.length, before.bars.length);
  assert.equal(core.getViewport().follow, false);
  assert.ok(core.getViewport().to < before.to);
  core.latest();
  assert.equal(core.getViewport().to, rows.at(-1).time);
});

test("elapsed drag reuses the original clock time across small pointer movements", () => {
  const core = createChartCore({ visibleBars: 40, timeMode: "elapsed" });
  const rows = Array.from({ length: 60 }, (_, i) =>
    bar(i * 60 + (i >= 30 ? 1200 : 0)),
  );
  core.setHistory(rows);
  const layout = { width: 1000, height: 300 };
  const time = rows[35].time,
    before = core.getFrame(layout);
  const x = before.xForTime(time);
  let previous = x / layout.width;
  for (let step = 1; step <= 12; step++) {
    const next = (x + step * 10) / layout.width;
    core.panBetween(previous, next, before.elapsedTimeAt(x));
    previous = next;
  }
  const after = core.getFrame(layout);
  assert.ok(Math.abs(after.xForTime(time) - (x + 120)) <= after.step / 2);
  const gapX = after.xForTime(2400);
  assert.ok(gapX != null);
  assert.equal(after.elapsedTimeAt(gapX), 2400);
  assert.equal(after.timeAt(gapX), null);
});
