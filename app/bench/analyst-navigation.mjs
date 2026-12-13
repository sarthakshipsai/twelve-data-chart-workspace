// Exercise the analyst against the real chart service and an isolated provider fixture.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname } from "node:path";
import { chartService } from "../chart-service.mjs";
import { fault } from "../provider.mjs";
import { intervals } from "../public/chart-tools.js";

const playwright = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || "playwright");
const publicRoot = new URL("../public/", import.meta.url);
const end = Date.parse("2026-12-10T00:00:00Z") / 1000;
const providers = [], downstream = [], scans = [], model = [], errors = [];
let releaseHour, hourHasStarted;
const hourlyGate = new Promise((resolve) => { releaseHour = resolve; });
const hourlyStarted = new Promise((resolve) => { hourHasStarted = resolve; });
const charts = chartService({
  getKey: async () => "fixture",
  getPlan: async () => ({ plan: "basic" }),
  openSocket: () => ({ readyState: 1, close() {} }),
  query: async (_key, _route, { symbol, interval, end_date }) => {
    providers.push({ symbol, interval });
    if (interval === "1h") {
      hourHasStarted();
      await hourlyGate;
    }
    if (interval === "1day") throw fault(403, "Daily history is not included on this plan.");
    const minutes = Number(Object.keys(intervals).find((key) => intervals[key] === interval));
    const rows = Array.from({ length: 110 }, (_, i) => {
      const price = symbol === "ETH/USD" ? 40 : 100;
      const close = price + (i >= 104 && i <= 108 ? 4 - (i - 104) : 0);
      const bar = i === 109 && minutes !== 15 ? { open: price + 0.05, high: price + 0.26, low: price - 0.65, close: price + 0.24 }
        : { open: close - 0.1, high: close + 0.22, low: close - 0.18, close };
      const last = end_date ? Date.parse(end_date.replace(" ", "T") + "Z") / 1000 - minutes * 60
        : minutes === 1 ? end - 86400 * 30 : end;
      const time = last - (109 - i) * minutes * 60;
      return { ...bar, datetime: new Date(time * 1000).toISOString().slice(0, 19).replace("T", " ") };
    });
    return { meta: { symbol, type: "Digital Currency", exchange_timezone: "UTC" }, values: rows };
  },
});
const mimes = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".woff2": "font/woff2" };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1"), p = url.searchParams, path = url.pathname;
  const json = (body, status = 200) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  try {
    if (path === "/storage-check") return res.writeHead(200, { "Content-Type": "text/html" }).end("<!doctype html><title>Storage fixture</title>");
    if (path === "/api/v1/feed") return json({ managed: false });
    if (path === "/api/v1/connect") {
      await charts.connect(p.get("symbol"), false, Number(p.get("initialInterval")));
      return json({ provider: charts.current() });
    }
    if (path === "/api/v1/history") {
      downstream.push([path, p.get("symbol"), Number(p.get("interval"))]);
      await charts.ensureInterval(p.get("symbol"), Number(p.get("interval")));
      return json({ ok: true });
    }
    if (path === "/api/v1/stream") {
      downstream.push([path, p.get("symbol"), Number(p.get("interval"))]);
      return charts.subscribe(url, res);
    }
    if (path === "/api/v1/snapshot") return json(charts.snapshot(url), 201);
    if (path === "/api/v1/compare") return json(await charts.compare(p.get("snapshot"), p.get("intervals").split(",").map(Number)), 201);
    if (path === "/api/v1/pattern-scan") {
      scans.push(Object.fromEntries(p));
      return json(await charts.patternScan(p.get("symbol"), p.get("intervals").split(",").map(Number), {
        lookback: p.has("lookback") ? Number(p.get("lookback")) : undefined,
        cutoff: p.has("cutoff") ? Number(p.get("cutoff")) : undefined,
        start: p.has("start") ? Number(p.get("start")) : undefined,
        name: p.get("name"), snapshot: p.get("snapshot"),
      }));
    }
    if (path === "/api/v1/research/chart") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const input = JSON.parse(body);
      const snapshot = charts.getSnapshot(input.snapshotId);
      model.push({ input, snapshot });
      return json({ text: snapshot.symbol + " " + snapshot.intervalMinutes + "m analysis from the loaded candles." });
    }
    if (path === "/api/v1/workspace") return json({ ok: true });
    if (path === "/api/catalog" || path === "/api/v1/indicators") return json([]);
    assert.ok(!path.startsWith("/api/"), path);
    const file = new URL(path === "/" ? "index.html" : path.slice(1), publicRoot);
    assert.ok(file.href.startsWith(publicRoot.href));
    const data = await readFile(file);
    res.writeHead(200, { "Content-Type": mimes[extname(file.pathname)] || "application/octet-stream" }).end(data);
  } catch (error) {
    json({ error: error.message }, error.status || 404);
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;
let browser;
try {
  browser = process.env.QA_BROWSER === "webkit" ? await playwright.webkit.launch() : await playwright.chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 }, serviceWorkers: "block" });
  page.setDefaultTimeout(7000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    localStorage.setItem("td-interval", "15");
    localStorage.setItem("td-active-instrument", "ETH/USD");
    localStorage.setItem("td-analyst-threads-v1", JSON.stringify([{ symbol: "BTC/USD", turns: [{ question: "Earlier BTC reading", answer: { body: "BTC 15m thread stays visible." } }] }]));
    const fill = CanvasRenderingContext2D.prototype.fillText;
    window.canvasLabels = new Set();
    CanvasRenderingContext2D.prototype.fillText = function (value, ...rest) { window.canvasLabels.add(value); return fill.call(this, value, ...rest); };
  });
  await page.goto(origin);
  await page.locator("#askQuick").click();
  const market = page.locator("#analysisSymbol"), input = page.locator("#question"), answers = page.locator("#answers");
  await market.getByText("ETH/USD · 15m", { exact: true }).waitFor();
  await page.locator("#analysisStart button").first().waitFor();
  const send = async (question) => {
    await input.fill(question);
    await input.press("Enter");
  };
  await send("Analyze BTC one hour");
  await hourlyStarted;
  assert.deepEqual(model, [], "Wait for the real requested frame before submitting to chart analysis");
  await page.locator("#analysisNavigation").getByText(/\b1h\b/).waitFor();
  releaseHour();
  await market.getByText("BTC/USD · 1h", { exact: true }).waitFor();
  await answers.getByText("BTC/USD 60m analysis from the loaded candles.", { exact: true }).waitFor();
  await answers.getByText("BTC 15m thread stays visible.", { exact: true }).waitFor();
  assert.equal(model[0].snapshot.intervalMinutes, 60);
  assert.equal(model[0].snapshot.symbol, "BTC/USD");

  await send("Compare this chart with 4h");
  await answers.getByRole("heading", { name: "Timeframe comparison" }).waitFor();
  assert.equal(await market.innerText(), "BTC/USD · 1h");
  assert.ok(!downstream.some(([path, , interval]) => path.endsWith("stream") && interval === 240));

  await send("Find the latest hammer on BTC 4h in the last 100 closed candles and mark it");
  await market.getByText("BTC/USD · 4h", { exact: true }).waitFor();
  await answers.getByRole("heading", { name: "Hammer", exact: true }).waitFor();
  await page.waitForFunction(() => window.canvasLabels.has("Hammer"));
  assert.deepEqual(scans[0], { symbol: "BTC/USD", intervals: "240", lookback: "100", name: "hammer" });
  assert.ok(await answers.getByText(/100 closed candles checked/).count());
  assert.equal(providers.filter(({ symbol, interval }) => symbol === "BTC/USD" && interval === "4h").length, 1);

  await send("Scan for hammer patterns on any timeframe");
  await answers.getByText(/Checked 3 of 4 intervals for BTC\/USD using closed candles/).waitFor();
  assert.equal(scans[1].intervals, "15,60,240,1440");
  assert.ok(await answers.getByText("This data is unavailable with the current access.", { exact: true }).count());
  await answers.getByRole("button", { name: "View 1h match" }).last().click();
  await market.getByText("BTC/USD · 1h", { exact: true }).waitFor();
  assert.equal(providers.filter(({ symbol, interval }) => symbol === "BTC/USD" && interval === "1h").length, 1);
  await input.waitFor({ state: "visible" });
  await page.waitForFunction(() => document.querySelector("#question").getAttribute("aria-busy") === "false");
  await send("Find hammer on BTC 1h between 2026-12-01 and 2026-12-02");
  await answers.getByText(/Date scope 2026-12-01 – 2026-12-02/).waitFor();
  assert.equal(Number(scans[2].start), Date.parse("2026-11-30T20:00:00Z") / 1000);
  assert.equal(Number(scans[2].cutoff), Date.parse("2026-12-02T20:00:00Z") / 1000);
  assert.equal(scans[2].lookback, "500");
  const tabContext = await browser.newContext({ serviceWorkers: "block" });
  const tabs = await Promise.all([tabContext.newPage(), tabContext.newPage()]);
  await Promise.all(tabs.map((tab) => tab.goto(origin + "/storage-check")));
  await Promise.all(tabs.map((tab) => tab.evaluate(async () => {
    const { openAnalystThreads } = await import("/analyst-thread.js");
    const { openResearchHistory } = await import("/research-history.js");
    window.candleThreads = openAnalystThreads(localStorage);
    window.researchThreads = openResearchHistory(localStorage);
  })));
  await Promise.all(tabs.map((tab, index) => tab.evaluate((i) => {
    const market = ["EUR/JPY", "AUD/CAD"][i];
    const record = window.candleThreads.open(market);
    window.candleThreads.turn(record, { question: market, answer: { body: "Independent chart answer" } });
    window.candleThreads.flush();
    const chat = { id: "tab-" + i, entries: [{ id: "test-" + i, type: "user", text: market }] };
    window.researchThreads.save({ active: chat.id, chats: [chat], saved: [] });
  }, index)));
  await tabs[0].close();
  const saved = await tabs[1].evaluate(async () => {
    const { openAnalystThreads } = await import("/analyst-thread.js");
    const { openResearchHistory } = await import("/research-history.js");
    const chart = openAnalystThreads(localStorage);
    const research = openResearchHistory(localStorage).initial;
    return { chart: [chart.open("EUR/JPY").turns.length, chart.open("AUD/CAD").turns.length],
      research: research.chats.map(({ id }) => id).sort() };
  });
  assert.deepEqual(saved, { chart: [1, 1], research: ["tab-0", "tab-1"] });
  assert.deepEqual(errors, []);
  console.log("Analyst navigation, real snapshots, pattern coverage and marking passed in " + browser.browserType().name());
} finally {
  releaseHour();
  await browser?.close();
  charts.close();
  server.closeAllConnections();
  server.close();
}
