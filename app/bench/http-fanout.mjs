// Measure the real SSE serialization and HTTP read path on loopback, using a
// controlled provider. Each reader retains its streaming decoder across updates.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { chartService } from "../chart-service.mjs";

const symbol = "BTC/USD";
const count = 32;
const steps = 12;
const historySize = 5000;
const lastMinute = Math.floor(Date.now() / 60000) * 60;
const history = Array.from({ length: historySize }, (_, index) => ({
  datetime: new Date((lastMinute - (historySize - index - 1) * 60) * 1000).toISOString().slice(0, 19),
  open: 100, high: 101, low: 99, close: 100, volume: 10,
}));
let socket, historyReads = 0, socketCount = 0;
const service = chartService({
  getKey: async () => "fixture",
  getPlan: async () => ({ plan: "basic" }),
  query: async () => {
    historyReads++;
    return { meta: { symbol, type: "Digital Currency", exchange_timezone: "UTC" }, values: history };
  },
  openSocket() {
    socketCount++;
    socket = { readyState: 1, send() {}, close() { this.readyState = 3; } };
    return socket;
  },
});
const server = createServer((req, res) => service.subscribe(new URL(req.url, "http://localhost"), res));
const abort = new AbortController();
const deadline = setTimeout(() => abort.abort(Error("Reader timed out")), 20000);
const readers = [];
const p95 = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return +sorted[Math.ceil(0.95 * sorted.length) - 1].toFixed(2);
};
async function* readEvents(response) {
  let buffer = "";
  const decoder = new TextDecoder();
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    for (let end; (end = buffer.indexOf("\n\n")) >= 0;) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const line = frame.split("\n").find(line => line.startsWith("data: "));
      if (line) yield JSON.parse(line.slice(6));
    }
  }
}
try {
  await service.connect(symbol);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port + "/api/v1/stream?symbol=BTC%2FUSD&interval=1&indicators=";
  const latencies = [];
  const start = performance.now();
  await Promise.all(Array.from({ length: count }, async (_, index) => {
    const studies = index % 2 ? "" : "sma20";
    const response = await fetch(base + studies, { signal: abort.signal });
    assert.equal(response.status, 200);
    const stream = readEvents(response);
    const { value } = await stream.next();
    assert.equal(value.candles.length, historySize);
    assert.equal(value.candles.at(-1).sma20, studies ? 100 : undefined);
    readers.push({ stream, revision: value.revision });
  }));
  const allReadyMs = +(performance.now() - start).toFixed(1);
  for (let i = 0; i < steps; i++) {
    const price = 101 + i / 10;
    const started = performance.now();
    const tick = { event: "price", symbol, timestamp: lastMinute + 1 + i / 10, price };
    socket.onmessage({ data: JSON.stringify(tick) });
    await Promise.all(readers.map(async reader => {
      for (;;) {
        const { value, done } = await reader.stream.next();
        assert.equal(done, false);
        assert.ok(value.revision > reader.revision);
        reader.revision = value.revision;
        if (value.quotePrice !== price) continue;
        assert.equal(value.bar.close, price);
        latencies.push(performance.now() - started);
        break;
      }
    }));
  }
  assert.equal(latencies.length, count * steps);
  assert.equal(socketCount, 1);
  assert.equal(historyReads, 1);
  console.log(JSON.stringify({
    transport: "HTTP SSE on loopback",
    readers: count,
    barsPerReader: historySize,
    deliveries: latencies.length,
    providerSockets: socketCount,
    fixtureHistoryReads: historyReads,
    allReadersReadyMs: allReadyMs,
    ingestToClientJsonP95Ms: p95(latencies),
    flushPeriodMs: 50,
    upstreamRequests: 0,
  }, null, 2));
} finally {
  clearTimeout(deadline);
  abort.abort();
  service.close();
  server.closeAllConnections();
  if (server.listening) await new Promise(resolve => server.close(resolve));
}
