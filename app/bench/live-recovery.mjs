// Use native browser SSE with a loopback-only fixture that controls event delivery.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname } from "node:path";

const { chromium, webkit } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || "playwright");
const root = new URL("../public/", import.meta.url);
const symbol = "BTC/USD";
const interval = 5;
const lastTime = 1797148800;
const candles = Array.from({ length: 90 }, (_, i) => {
  const close = 1900 + i;
  return { time: lastTime + (i - 89) * interval * 60, open: close, high: close + 2, low: close - 2, close, complete: i < 89 };
});
const lastCandle = (close) => ({ ...candles.at(-1), open: close - 1, high: close + 1, low: close - 2, close });
const facts = (streamId, revision, close) => ({ streamId, revision, state: "Streaming", quoteKind: "tick", quoteTime: lastTime, quotePrice: close, asOf: lastTime + 1 });
const fullFrame = (streamId, revision, close) => ({
  ...facts(streamId, revision, close), symbol, source: "provider", name: "Bitcoin", priceCurrency: "USD", intervalMinutes: interval,
  instrument: { symbol, type: "Digital Currency", exchange_timezone: "UTC" }, candles: [...candles.slice(0, -1), lastCandle(close)],
});
const delta = (streamId, baseRevision, revision, close) => ({
  ...facts(streamId, revision, close), baseRevision, bars: [lastCandle(close)], firstTime: candles[0].time,
});
const mime = {
  ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml",
  ".ttf": "font/ttf", ".woff2": "font/woff2", ".json": "application/json",
};
const connections = [], history = [], streams = [], active = new Set();
const unexpected = [], pageErrors = [], upstream = [];

function emit(stream, event, data) {
  stream.write(`event: ${event}\ndata: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const json = (value) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(value));
  if (url.pathname === "/api/v1/feed" || url.pathname === "/api/v1/connect") {
    connections.push(req.method + " " + url.pathname);
    return json({ managed: false, provider: { symbol, state: "Streaming", readyIntervals: [1, interval] } });
  }
  if (url.pathname === "/api/v1/history") {
    history.push(Number(url.searchParams.get("interval")));
    return json({ symbol });
  }
  if (url.pathname === "/api/v1/workspace") return json({ ok: true });
  if (url.pathname === "/api/v1/indicators" || url.pathname === "/api/catalog") return json([]);
  if (url.pathname === "/api/v1/stream") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
    res.flushHeaders();
    streams.push({ res, symbol: url.searchParams.get("symbol"), interval: Number(url.searchParams.get("interval")) });
    active.add(res);
    res.on("close", () => active.delete(res));
    if (streams.length === 1) emit(res, "frame", fullFrame("original", 17, 2000));
    return;
  }
  if (url.pathname.startsWith("/api/")) unexpected.push(url.pathname);
  const file = new URL(url.pathname === "/" ? "index.html" : url.pathname.slice(1), root);
  try {
    if (!file.href.startsWith(root.href)) throw new Error("Unexpected fixture path");
    const body = await readFile(file);
    res.writeHead(200, { "Content-Type": mime[extname(file.pathname)] || "application/octet-stream" }).end(body);
  } catch { res.writeHead(404).end(); }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;
let browser;

async function nextStream(count) {
  const deadline = Date.now() + 4000;
  while (streams.length < count && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(streams.length, count);
  assert.equal(streams.at(-1).symbol, symbol);
  assert.equal(streams.at(-1).interval, interval);
  return streams.at(-1).res;
}

try {
  browser = process.env.QA_BROWSER === "webkit" ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 }, serviceWorkers: "block" });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    upstream.push(route.request().url());
    return route.abort();
  });
  await page.addInitScript(() => localStorage.setItem("td-interval", "5"));
  await page.goto(origin);
  await page.locator("#streamState").getByText("Live", { exact: true }).waitFor();
  const initial = await nextStream(1);
  const price = async (amount) => {
    await page.waitForFunction((value) => document.getElementById("price").textContent.startsWith(value), amount.toLocaleString("en-US"));
  };
  await price(2000);

  await page.locator("#historyPan").evaluate((slider) => {
    slider.value = "0";
    slider.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.locator("#streamState").getByText("History · Live", { exact: true }).waitFor();
  const pinned = await page.locator("#candleRead time").textContent();

  emit(initial, "update", delta("original", 17, 25, 2010));
  await price(2010);
  emit(initial, "update", { ...delta("original", 17, 25, 9999), bars: [{}] });
  emit(initial, "update", { ...delta("original", 16, 21, 9999), bars: [{}] });
  emit(initial, "update", delta("original", 25, 34, 2020));
  await price(2020);
  assert.equal(streams.length, 1);

  // Revision gaps in themselves are valid. A missing base revision needs a fresh frame.
  emit(initial, "update", delta("original", 37, 41, 9999));
  const recovered = await nextStream(2);
  await page.locator("#streamState").getByText(/Reconnecting/).waitFor();
  await price(2020);
  assert.equal(await page.locator("#candleRead time").textContent(), pinned);
  emit(recovered, "update", delta("original", 34, 42, 9999));
  emit(recovered, "frame", fullFrame("original", 41, 2040));
  await price(2040);
  await page.locator("#streamState").getByText("History · Live", { exact: true }).waitFor();
  assert.equal(await page.locator("#candleRead time").textContent(), pinned);

  const retry = page.locator("#chartMessage").getByRole("button", { name: "Retry", exact: true });
  emit(recovered, "update", "{");
  await retry.waitFor();
  await page.locator("#streamState").getByText(/Live updates interrupted/).waitFor();
  await price(2040);
  assert.equal(streams.length, 2);

  await retry.click();
  const damaged = await nextStream(3);
  const badFrame = fullFrame("restart", 1, 2050);
  badFrame.candles[0] = { ...badFrame.candles[0], high: "bad candle" };
  emit(damaged, "frame", badFrame);
  await retry.waitFor();
  await price(2040);
  assert.equal(streams.length, 3);

  await retry.click();
  const restarted = await nextStream(4);
  emit(restarted, "frame", fullFrame("restart", 1, 2050));
  await price(2050);
  emit(restarted, "update", { ...delta("restart", 1, 7, 9999), bars: [{}] });
  await retry.waitFor();
  await price(2050);
  assert.equal(streams.length, 4);

  await retry.click();
  const latest = await nextStream(5);
  emit(latest, "frame", fullFrame("restart", 7, 2070));
  await price(2070);
  emit(latest, "update", delta("other-stream", 7, 11, 9999));
  await retry.waitFor();
  await price(2070);
  assert.equal(await page.locator("#candleRead time").textContent(), pinned);

  await retry.click();
  const lastStream = await nextStream(6);
  emit(lastStream, "frame", fullFrame("restart", 11, 2080));
  await price(2080);
  emit(lastStream, "update", { ...delta("restart", 11, 12, 2250), quoteTime: undefined });
  await retry.waitFor();
  await price(2080);

  await retry.click();
  const activeFrame = await nextStream(7);
  emit(activeFrame, "frame", fullFrame("restart", 12, 2100));
  await price(2100);
  emit(activeFrame, "frame", "{");
  await retry.waitFor();
  await price(2100);
  const closedBy = Date.now() + 1000;
  while (active.size && Date.now() < closedBy) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(active.size, 0, "The failed stream must close while waiting for an explicit retry");

  assert.equal(streams.length, 7);
  assert.deepEqual(connections, ["GET /api/v1/feed", "POST /api/v1/connect"]);
  assert.deepEqual(history, [], "Opening a prepared live interval should go straight to its authoritative stream");
  assert.deepEqual(unexpected, []);
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(upstream, []);
  console.log(`${browser.browserType().name()} passed. Dropped, malformed, invalid and foreign-stream packets, preserved 5m history, bounded reconnect and manual retry. Zero upstream requests.`);
} finally {
  await browser?.close();
  for (const stream of active) stream.end();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
