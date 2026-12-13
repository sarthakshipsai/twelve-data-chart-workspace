import test from "node:test";
import assert from "node:assert/strict";
import { createChartAnalystData } from "../chart-analyst-data.mjs";
import { askChartModel } from "../research-model.mjs";

const capturedAt = Date.parse("2026-12-10T10:37:00Z") / 1000;
const localNow = () => (capturedAt + 5) * 1000;
const latest = Date.parse("2026-12-10T10:00:00Z") / 1000;
const quote = (time, close, complete = true) => ({ time, open: close, high: close + 1, low: close - 1, close, complete });
const chart = {
  symbol: "AAPL@XNAS", source: "provider", name: "Apple", instrument: { exchange_timezone: "America/New_York" },
  priceCurrency: "USD", intervalMinutes: 60, displayZone: "Asia/Dubai", asOf: capturedAt, latestCandleTime: latest,
  candles: [quote(latest - 3600, 250), quote(latest, 252, false)],
};

function stub(handler, { plan = "basic", model } = {}) {
  const calls = [], charges = [];
  const access = {
    getKey: () => "fixture-private-key", getPlan: () => ({ plan }), reserve: (...values) => charges.push(values), now: localNow, model,
    query(key, route, params, charge) {
      charge();
      calls.push({ key, route, params });
      return handler(route, params);
    },
  };
  return { calls, charges, access };
}

test("historical chart research binds the actual listing, gates current-only routes, and clips provider OHLC using native period closes", async () => {
  const { calls, charges, access } = stub(() => ({
    meta: { symbol: "AAPL", mic_code: "XNAS" },
    values: [
      { datetime: "2026-12-09", open: 240, high: 245, low: 238, close: 243, volume: "0" },
      { datetime: "2026-12-10", open: 245, high: 249, low: 242, close: 247, volume: null },
      { datetime: "2026-12-11", open: 247, high: 250, low: 245, close: 249 },
    ],
  }));
  const tool = createChartAnalystData(chart, latest, access);
  assert.equal(tool.scope.allowCurrent, false);
  assert.equal(tool.scope.cutoff, capturedAt);
  const routes = await tool.run({ tool: "discover", search: "price rsi" });
  assert.ok(routes.some(({ route }) => route === "/rsi"));
  assert.ok(routes.every(({ route }) => route !== "/price"));
  await assert.rejects(tool.run({ tool: "fetch", route: "/price" }), { status: 400 });
  await assert.rejects(tool.run({ tool: "fetch", route: "/time_series", params: { symbol: "MSFT" } }), { status: 400 });
  await assert.rejects(tool.run({ tool: "fetch", route: "/time_series", params: { end_date: "2026-12-12" } }), { status: 400 });
  await assert.rejects(tool.run({ tool: "fetch", route: "https://elsewhere.example/price" }), { status: 400 });
  assert.equal(calls.length, 0);
  const request = { tool: "fetch", route: "/time_series", params: { interval: 1440, outputsize: 3 } };
  const result = await tool.run(request);
  assert.deepEqual(await tool.run(request), result);
  assert.deepEqual(calls, [{ key: "fixture-private-key", route: "time_series", params: {
    interval: "1day", outputsize: "5", symbol: "AAPL", mic_code: "XNAS", timezone: "UTC",
    order: "asc", format: "JSON", adjust: "splits", end_date: "2026-12-10",
  } }]);
  assert.deepEqual(charges, [["fixture-private-key", "basic", 1]]);
  assert.deepEqual(result.data.map(({ close, volume }) => [close, volume]), [[243, 0]]);
  assert.doesNotMatch(JSON.stringify(result), /fixture-private-key/);
});

test("a fresh current chart uses eligible instrument reads, enforces plan cost, and rejects a mismatched provider response", async () => {
  const { calls, charges, access } = stub((route) => route === "profile"
    ? { symbol: "AAPL", exchange: "NASDAQ", name: "Apple", api_key: "must-not-escape" }
    : { symbol: "MSFT", price: "37" }, { plan: "grow" });
  const tool = createChartAnalystData(chart, null, access);
  assert.equal(tool.scope.allowCurrent, true);
  const result = await tool.run({ tool: "fetch", route: "/profile" });
  assert.equal(result.data.name, "Apple");
  assert.equal(result.data.api_key, undefined);
  assert.equal(result.retrievedAt, capturedAt + 5);
  assert.deepEqual(charges, [["fixture-private-key", "grow", 10]]);
  await assert.rejects(tool.run({ tool: "fetch", route: "/statistics" }), { status: 403 });
  await assert.rejects(tool.run({ tool: "fetch", route: "/price" }), { status: 502 });
  assert.equal(calls.length, 2);
  const panned = { ...chart, candles: chart.candles.slice(0, 1) };
  assert.equal(createChartAnalystData(panned, null, access).scope.allowCurrent, false);
});

test("the chart model chooses a provider indicator and receives clipped real values before a structured answer", async () => {
  const modelTurns = [];
  const { calls, access } = stub(() => ({ values: [
    { datetime: "2026-12-10 09:00:00", rsi: "47.5", invented: false },
    { datetime: "2026-12-10 10:00:00", rsi: "8" },
    { datetime: "2026-12-10 11:00:00", rsi: "1" },
  ] }), { model: async (_instructions, input) => {
    modelTurns.push(input);
    if (!input.toolResults) return JSON.stringify({ tool: "fetch", route: "/rsi", params: { interval: "1h", time_period: 14, outputsize: 2 } });
    const rows = input.toolResults[0].result.data;
    assert.deepEqual(rows, [{ time: latest - 3600, rsi: 47.5, complete: true }]);
    return JSON.stringify({ title: "RSI stayed near the midpoint", body: "The latest closed one-hour reading was 47.5.", facts: [["RSI (14)", 47.5]] });
  } });
  const conversation = Array.from({ length: 7 }, () => ({ role: "user", text: "é".repeat(1800) }));
  const result = await askChartModel({ question: "Q".repeat(8000), conversation }, chart, undefined, access);
  assert.equal(modelTurns.length, 2);
  assert.equal(modelTurns[0].recent.length, 6);
  assert.ok(modelTurns[0].recent.every(({ text }) => text.length === 1600));
  assert.equal(calls[0].params.end_date, "2026-12-10T10:37:00");
  assert.deepEqual(result.facts, [["RSI (14)", "47.5"]]);
  assert.match(result.text, /The latest closed one-hour reading was 47.5/);
  await assert.rejects(askChartModel({ question: "Q".repeat(8001) }, chart, undefined, access), { status: 400 });
});

test("a sufficient answer stops after one model turn without data access, and rate failures stop further lookups", async () => {
  let turns = 0;
  const { calls, access } = stub(() => { throw Object.assign(new Error("Rate limit reached."), { status: 429 }); });
  access.model = (_instructions, input) => {
    turns++;
    if (input.question === "Read this chart") return "The last observation was 252.";
    if (input.finish) {
      assert.equal(input.toolResults[0].error, "Rate limit reached.");
      return '{"title":"Price unavailable","body":"I could not verify a current price.","facts":[]}';
    }
    return '{"tool":"fetch","route":"/price"}';
  };
  assert.deepEqual(await askChartModel({ question: "Read this chart" }, chart, undefined, access), { text: "The last observation was 252." });
  assert.equal(turns, 1);
  assert.equal(calls.length, 0);
  const result = await askChartModel({ question: "Verify current price" }, chart, undefined, access);
  assert.equal(result.title, "Price unavailable");
  assert.equal(calls.length, 1);
  assert.equal(turns, 3);
});
