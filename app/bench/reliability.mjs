import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createChartCore } from "../public/chart-engine/core.js";
import { chartService } from "../chart-service.mjs";
import { deskSeries } from "../public/desk-series.js";
import { withStudies } from "../public/studies.js";

// Run with node --test bench/reliability.mjs from app.
// This diagnostic generates deterministic inputs and uses a stub REST client,
// stub WebSocket and in-process SSE response sinks. It makes no network calls.
const seed = 0x60c0ffee;
function random(restart = seed) {
  let state = restart;
  return (upto) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 4294967296) * upto);
  };
}
const base = 1794561600;
const price = (i) => 100 + (i % 113);
function bar(i, p = price(i)) {
  return {
    time: base + i * 60,
    open: p,
    high: p + 6,
    low: p - 6,
    close: p + 2,
    complete: true,
  };
}
const retained = (map, max = 5000) =>
  Array.from(map.values())
    .sort((a, b) => a.time - b.time)
    .slice(-max);
const size = 5000;
test("12,000 shuffled OHLC deliveries against independent greatest-version oracle", () => {
  const rng = random(),
    core = createChartCore({ maxBars: size });
  const initial = Array.from({ length: size }, (_, i) => bar(i * 2));
  core.setHistory(initial, { revision: 100 });
  const byTime = new Map(initial.map((b) => [b.time, b]));
  const revision = new Map(initial.map((b) => [b.time, 100]));
  let worstRoundTripError = 0;
  let high = initial.at(-1).time;
  let cutoff = initial[0].time;
  for (let i = 0; i < 12000; i++) {
    const append = i % 13 === 0;
    if (append) high += 60;
    const time = append ? high : high - rng(8000) * 60;
    const row = { ...bar(0, 100 + rng(10000)), time };
    const version = rng(510) + 1;
    if (
      time >= cutoff &&
      version >= 100 &&
      version > (revision.get(time) ?? -1)
    ) {
      byTime.set(time, row);
      revision.set(time, version);
      if (byTime.size > size) {
        cutoff = retained(byTime)[0].time;
        for (const k of byTime.keys())
          if (k < cutoff) {
            byTime.delete(k);
            revision.delete(k);
          }
      }
    }
    core.updateBars([row], { revision: version });
    if (i % 7 === 0)
      assert.equal(core.updateBars([row], { revision: version }), false);
    if (i % 150 === 0) {
      assert.deepEqual(core.getBars(), retained(byTime));
      const mode = i % 300 === 0 ? "elapsed" : "ordinal";
      core.setSeries({ timeMode: mode });
      core.pan(rng(350) - 175);
      core.zoom(0.7 + rng(9) / 10, rng(1000) / 1000);
      const width = 320 + rng(1100);
      const frame = core.getFrame({ left: 10, top: 10, width, height: 240 });
      for (let j = 0; j < frame.bars.length; j++) {
        assert.equal(frame.indexAt(frame.xAt(j)), j);
        const value = frame.bars[j].close;
        worstRoundTripError = Math.max(
          worstRoundTripError,
          Math.abs(frame.priceAt(frame.yForPrice(value)) - value),
        );
        if (
          mode === "elapsed" &&
          frame.bars[j + 1]?.time - frame.bars[j].time > 60
        ) {
          const missing = frame.bars[j].time + 60;
          assert.equal(frame.indexAt(frame.xForTime(missing)), -1);
        }
      }
    }
  }
  assert.deepEqual(core.getBars(), retained(byTime));
  assert.ok(worstRoundTripError < 1e-9);
  console.log(
    "Verifiable frame mapping error",
    worstRoundTripError,
    "retained",
    core.getBars().length,
  );
});
test("36,000 raw deliveries with duplicates, sequence-tied timestamps, shuffled minutes and missing periods", () => {
  const rng = random(seed + 1),
    core = createChartCore({ maxBars: 5000, maxTickIds: 8192 });
  const events = [];
  for (let i = 0; i < 6000; i++)
    for (let j = 0; j < 4; j++) {
      const minute = i + Math.floor(i / 7),
        time = base + minute * 60 + 20 + Math.floor(j / 2);
      const e = {
        id: String(i) + "/" + j,
        time,
        sequence: i * 4 + j,
        price: 610 + rng(310),
      };
      events.push(e);
    }
  const expected = [];
  for (let i = 0; i < events.length; i += 4) {
    const group = events.slice(i, i + 4);
    const time = Math.floor(group[0].time / 60) * 60;
    expected.push({
      time,
      open: group[0].price,
      high: Math.max(...group.map((e) => e.price)),
      low: Math.min(...group.map((e) => e.price)),
      close: group[3].price,
      complete: true,
    });
  }
  expected.at(-1).complete = false;
  for (let start = 0; start < events.length; start += 80) {
    const block = events.slice(start, start + 80);
    for (let i = block.length - 1; i > 0; i--) {
      const j = rng(i + 1);
      [block[i], block[j]] = [block[j], block[i]];
    }
    for (const e of block) {
      core.pushTick(e);
      if (e.sequence % 2 === 0)
        assert.equal(core.pushTick({ ...e, price: 0.25 }), false);
    }
  }
  assert.deepEqual(core.getBars(), expected.slice(-5000));
});
test("512 study revisions against complete batch recalculation", () => {
  const rng = random(seed + 2);
  const ids = [
    "ema9",
    "sma20",
    "rsi14",
    "macd12x26x9",
    "atr14",
    "bb20",
    "wma20",
  ];
  const adapter = deskSeries(ids, true),
    raw = Array.from({ length: 5000 }, (_, i) => bar(i * 2));
  adapter.history(raw, 1);
  let timeIndex = 10000,
    checked = 0;
  for (let i = 2; i <= 513; i++) {
    const row =
      i % 4 === 0
        ? bar((timeIndex += 2), 100 + rng(200))
        : {
            ...bar(0, 100 + rng(200)),
            time: raw[raw.length - 1 - (i % 5 === 0 ? rng(5000) : 0)].time,
          };
    const index = raw.findIndex((b) => b.time === row.time);
    if (index < 0) {
      raw.push(row);
      raw.shift();
    } else raw[index] = row;
    const actual = adapter.apply([row], i, raw[0].time).rows;
    if (i % 8 === 0) {
      assert.deepEqual(
        actual.map(({ haOpen, haClose, haHigh, haLow, ...row }) => row),
        withStudies(raw, ids),
      );
      let prev = null;
      for (let j = 0; j < raw.length; j++) {
        const b = raw[j];
        const close = (b.open + b.high + b.low + b.close) / 4;
        const open = prev
          ? (prev.open + prev.close) / 2
          : (b.open + b.close) / 2;
        assert.deepEqual(
          [
            actual[j].haOpen,
            actual[j].haClose,
            actual[j].haHigh,
            actual[j].haLow,
          ],
          [
            open,
            close,
            Math.max(b.high, open, close),
            Math.min(b.low, open, close),
          ],
        );
        prev = { open, close };
      }
      checked++;
    }
  }
  console.log("Exact full-history comparisons", checked);
});

class Stream extends EventEmitter {
  latest = null;
  map = new Map();
  writableLength = 0;
  ended = false;
  writeHead() {}
  write(event) {
    if (!event.startsWith("event: ")) return;
    const [name, msg] = event.split("\n");
    const data = JSON.parse(msg.slice(6));
    if (name === "event: frame")
      this.map = new Map(data.candles.map((row) => [row.time, row]));
    else {
      assert.ok(data.revision > this.latest.revision);
      assert.equal(data.streamId, this.latest.streamId);
      for (const row of data.bars) this.map.set(row.time, row);
      for (const time of this.map.keys())
        if (time < data.firstTime) this.map.delete(time);
    }
    this.latest = data;
  }
  end() {
    this.ended = true;
    this.emit("close");
  }
}
const view = (interval) =>
  new URL(
    "https://app.invalid/api/v1/chart?symbol=BTC%2FUSD&interval=" +
      interval +
      "&indicators=",
  );
test("32 simulated SSE readers and 360 provider batches across native intervals", async (t) => {
  t.mock.timers.enable({
    apis: ["Date", "setInterval", "setTimeout"],
    now: (base + 5000 * 60) * 1000,
  });
  const rng = random(seed + 3);
  const sockets = [];
  const history = (interval) =>
    Array.from({ length: 5000 }, (_, i) => {
      const time =
        base + (i - 5000 + Math.floor(5000 / interval) + 1) * 60 * interval;
      return {
        ...bar(i),
        datetime: new Date(time * 1000).toISOString().slice(0, 19),
      };
    });
  let providerReads = 0;
  const service = chartService({
    getKey: async () => "fixture",
    getPlan: async () => ({ plan: "basic" }),
    query: async (_, __, params) => {
      providerReads++;
      const interval = params.interval === "1min" ? 1 : 5;
      return { meta: { exchange_timezone: "UTC" }, values: history(interval) };
    },
    openSocket() {
      const socket = {
        readyState: 1,
        close() {
          this.readyState = 3;
        },
        tick(timestamp, price) {
          this.onmessage({
            data: JSON.stringify({
              event: "price",
              symbol: "BTC/USD",
              timestamp,
              price,
            }),
          });
        },
      };
      sockets.push(socket);
      return socket;
    },
  });
  t.after(() => service.close());
  await service.connect("BTC/USD");
  await service.ensureInterval("BTC/USD", 5);
  const groups = [
    { interval: 1, count: 17 },
    { interval: 5, count: 15 },
  ];
  for (const group of groups) {
    group.streams = Array.from({ length: group.count }, () => new Stream());
    for (const c of group.streams) service.subscribe(view(group.interval), c);
  }
  let observed = 0,
    transmitted = 0;
  for (let i = 0; i < 360; i++) {
    t.mock.timers.tick(10_000);
    const now = Date.now() / 1000;
    sockets[0].tick(now, 120 + rng(110));
    const oldPrice = 120 + rng(110);
    sockets[0].tick(now - 5 - rng(100), oldPrice);
    sockets[0].tick(now - 2, oldPrice);
    sockets[0].tick(now - 2, oldPrice);
    transmitted += 4;
    t.mock.timers.tick(50);
    if (i === 30) {
      groups[0].streams[0].writableLength = 110000;
      continue;
    }
    if (i === 31) {
      assert.equal(groups[0].streams[0].ended, true);
      groups[0].streams.shift();
    }
    if (i % 30 === 0) {
      for (const { interval, streams } of groups) {
        const expected = service.read(view(interval));
        for (const c of streams) {
          assert.equal(c.latest.revision, expected.revision);
          assert.deepEqual(retained(c.map), expected.candles);
          observed++;
        }
      }
    }
  }
  assert.equal(providerReads, 2);
  console.log(
    "wire batches=",
    360,
    "provider events=",
    transmitted,
    "readers=",
    groups[0].streams.length + groups[1].streams.length,
    "full candle equality checks=",
    observed,
    "fixture provider reads=",
    providerReads,
  );
});

test("late gap insertion keeps the right boundary and raw updates form a working candle", () => {
  const core = createChartCore({ visibleBars: 4 });
  core.setHistory([0, 1, 3, 5, 6, 7].map((i) => bar(i)));
  core.pan(-2);
  const initial = core.getViewport();
  core.updateBars([bar(4)]);
  const after = core.getViewport();
  assert.equal(after.to, initial.to);
  assert.equal(after.bars, initial.bars);
  console.log("late gap fill keeps right edge but can shift left", {
    before: [initial.from - base, initial.to - base],
    after: [after.from - base, after.to - base],
  });
  // A subscription adapter has to supply the history watermark if using mixed historical and raw sources.
  const raw = createChartCore();
  raw.setHistory([bar(0, 97)]);
  raw.pushTick({ time: base + 61, price: 101 });
  raw.pushTick({ time: base + 121, price: 102 });
  assert.equal(raw.getBars().at(-1).complete, false);
});
