import test from "node:test";
import assert from "node:assert/strict";
import { chartService } from "../chart-service.mjs";
import { formation } from "../public/chart-tools.js";
import { scanClosedPatterns, scanPatternName } from "../pattern-scan.mjs";

const now = Date.UTC(2026, 11, 14, 12) / 1000;
const wait = () => new Promise((resolve) => setImmediate(resolve));
const bar = (time, open, high, low, close) => ({ time, open, high, low, close, complete: true });
const values = (rows) => rows.map(({ time, complete: _, ...prices }) => ({
  ...prices, datetime: new Date(time * 1000).toISOString().slice(0, 19).replace("T", " "),
}));
const packet = (rows) => ({ values: values(rows), meta: { exchange_timezone: "UTC", type: "Digital Currency" } });
const gravestone = (time) => bar(time, 100, 110, 100, 100.2);
const defaultPacket = () => packet([gravestone(now - 2 * 86400)]);

function fixture(t, handler = defaultPacket) {
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: now * 1000 });
  const requests = [], charges = [];
  const service = chartService({
    getKey: () => "fixture-key",
    getPlan: () => ({ plan: "basic" }),
    limit: (...charge) => charges.push(charge),
    query: async (key, endpoint, params, charge) => {
      assert.equal(key, "fixture-key");
      assert.equal(endpoint, "time_series");
      charge();
      requests.push(params);
      return handler(params);
    },
    openSocket: () => ({ readyState: 1, close() { this.readyState = 3; } }),
  });
  t.after(() => service.close());
  return { service, requests, charges };
}

test("named closed patterns outrank later inside bars; aliases filter real candle geometry", () => {
  const first = gravestone(now - 240);
  const ordinary = bar(now - 180, 120, 128, 114, 124);
  const inside = bar(now - 120, 120, 127, 115, 124);
  const rows = [first, ordinary, inside];
  const result = scanClosedPatterns(rows, 1, {}, 3, null);
  assert.equal(result.examined, 3);
  assert.equal(result.strongest.name, "Gravestone doji");
  assert.equal(result.latest.name, "Inside bar");
  const exact = scanClosedPatterns(rows, 1, {}, 3, scanPatternName("graveyard"));
  assert.equal(exact.latest, null);
  assert.equal(exact.recent.to, first.time);
  assert.equal(exact.strongest.from, first.time);
  assert.equal(exact.strongest.geometry.candles[0].high, first.high);
  assert.equal(exact.strongest.geometry.candles[0].low, first.low);
  assert.ok(exact.strongest.geometry.candles[0].upperWickFraction > 0.9);
  assert.throws(() => scanPatternName("dragon candle"), { status: 400 });
});

test("the formation scan reports confirmed swing geometry from the shared classifier", () => {
  const rows = Array.from({ length: 80 }, (_, i) => {
    const price = 100 + Math.sin(i * Math.PI / 4) * (10 - i * 0.09);
    return bar(now - (80 - i) * 60, price, price + 0.4, price - 0.4, price);
  });
  const result = scanClosedPatterns(rows, 1, {}, 1, "triangle");
  const match = result.latest;
  assert.equal(match.kind, "triangle");
  assert.equal(match.candidate, true);
  assert.equal(match.to, rows.at(-1).time);
  const expected = formation(rows.filter((row) => row.time >= match.from));
  assert.deepEqual(match.geometry.boundaries, expected.boundaries);
  for (const boundary of Object.values(match.geometry.boundaries))
    assert.ok(boundary.touches.every(({ time }) => time <= match.to - 120));
});

test("fresh scan shares retained native history and excludes future and forming OHLC", async (t) => {
  const { service, requests, charges } = fixture(t, ({ interval }) => interval === "15min"
    ? packet([gravestone(now - 1800), gravestone(now - 900), gravestone(now), gravestone(now + 900)])
    : defaultPacket());
  await service.connect("BTC/USD");
  const [a, b] = await Promise.all([
    service.patternScan("BTC/USD", [15], { lookback: 20, name: "gravestone" }),
    service.patternScan("BTC/USD", [15], { lookback: 20, name: "gravestone" }),
  ]);
  assert.deepEqual(a, b);
  assert.deepEqual(requests.map(({ interval }) => interval), ["1min", "15min"]);
  assert.deepEqual(charges, [["fixture-key", "basic", 1], ["fixture-key", "basic", 1]]);
  assert.deepEqual(await service.patternScan("BTC/USD", [15], { lookback: 20, name: "gravestone" }), a);
  assert.equal(requests.length, 2);
  assert.equal(a.cutoff, now);
  assert.equal(a.results[0].examined, 2);
  assert.equal(a.results[0].latest.to, now - 900);
  assert.equal(a.results[0].candles, undefined);
});

test("an older saved view searches provider history ending at the common cutoff across a market switch", async (t) => {
  const past = now - 120 * 86400;
  const { service, requests } = fixture(t, (params) => {
    if (params.end_date) return packet([gravestone(past - 3600), gravestone(past), gravestone(now)]);
    if (params.symbol === "BTC/USD") return packet([gravestone(past), gravestone(now - 3600)]);
    return defaultPacket();
  });
  await service.connect("BTC/USD");
  const url = new URL("http://local/api/v1/snapshot?symbol=BTC%2FUSD&interval=1&from=" + past + "&to=" + past);
  url.searchParams.set("revision", service.read(url).revision);
  const { id } = service.snapshot(url);
  await service.connect("ETH/USD");
  const result = await service.patternScan("BTC/USD", [60], { lookback: 10, snapshot: id, name: "graveyard" });
  assert.equal(result.cutoff, past + 60);
  assert.equal(result.results[0].latest.to, past - 3600);
  assert.equal(requests.at(-1).symbol, "BTC/USD");
  assert.equal(requests.at(-1).end_date, new Date((past + 60) * 1000).toISOString().slice(0, 19));
  assert.equal(service.current().symbol, "ETH/USD");
  await assert.rejects(service.patternScan("ETH/USD", [60], { snapshot: id }), { status: 400 });
  await assert.rejects(service.patternScan("BTC/USD", [60], { snapshot: id, cutoff: past + 61 }), { status: 400 });
});

test("the scan limits provider concurrency, keeps successful intervals and skips uncached work after a real limit", async (t) => {
  const fifteen = Promise.withResolvers(), hour = Promise.withResolvers();
  const { service, requests } = fixture(t, ({ interval }) => {
    if (interval === "15min") return fifteen.promise;
    if (interval === "1h") return hour.promise;
    return defaultPacket();
  });
  await service.connect("BTC/USD");
  const pending = service.patternScan("BTC/USD", [15, 60, 240, 1440, 1], { lookback: 10 });
  await wait();
  assert.deepEqual(requests.map(({ interval }) => interval), ["1min", "15min", "1h"]);
  fifteen.reject(Object.assign(new Error("Credit limit reached."), { status: 429 }));
  await wait();
  hour.resolve(defaultPacket());
  const { results } = await pending;
  assert.deepEqual(results.map(({ status }) => status), ["unavailable", "ok", "skipped", "skipped", "ok"]);
  assert.equal(results[0].message, "Credit limit reached.");
  assert.equal(requests.length, 3);
});

test("a bounded daily scan can read a verified archive without a connection", async (t) => {
  const archive = async (_symbol, interval) => interval === 1440 ? {
    raw: packet(Array.from({length: 50}, (_, day) => gravestone(Date.UTC(2026, 7, 4 + day) / 1000))),
    historySource: {kind: "archive"},
  } : null;
  const service = chartService({ archive, getKey() { assert.fail("Archive must not read the current provider key."); } });
  t.after(() => service.close());
  const start = Date.parse("2026-09-18") / 1000, cutoff = Date.parse("2026-09-22") / 1000;
  const result = await service.patternScan("BTC/USD", [1440, 60], { start, cutoff, lookback: 40 });
  assert.equal(result.results[0].historySource.kind, "archive");
  assert.equal(result.results[0].examined, 4);
  assert.equal(result.results[0].from, start);
  assert.equal(result.results[0].to, cutoff - 86400);
  assert.equal(result.results[1].status, "unavailable");
  assert.match(result.results[1].message, /No archived history/);
});

test("a cancelled scan or market change abandons outstanding results and adds no queued requests", async (t) => {
  const blocker = Promise.withResolvers();
  const { service, requests } = fixture(t, ({ interval }) => interval === "15min" || interval === "1h"
    ? blocker.promise : defaultPacket());
  await service.connect("BTC/USD");
  const controller = new AbortController();
  const cancelled = assert.rejects(service.patternScan("BTC/USD", [15, 60, 240], { signal: controller.signal }), { name: "AbortError" });
  const stale = assert.rejects(service.patternScan("BTC/USD", [15, 60, 240]), { status: 409 });
  await wait();
  controller.abort();
  await service.connect("ETH/USD");
  blocker.resolve(defaultPacket());
  await Promise.all([cancelled, stale]);
  assert.equal(requests.some(({ interval }) => interval === "4h"), false);
});
