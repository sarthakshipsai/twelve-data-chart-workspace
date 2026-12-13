// Drive the Twelve Analyst composer and real chart/capture service with retained fixture history.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname } from "node:path";
import { chartService } from "../chart-service.mjs";

const playwright = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || "playwright");
const root = new URL("../public/", import.meta.url);
const symbol = "AUD/USD";
const start = Date.parse("2026-12-10T00:00:00Z") / 1000;
const rows = Array.from({ length: 90 }, (_, i) => {
  if (i >= 45 && i < 50) {
    const close = 0.6558 - (i - 45) * 0.00019;
    return { time: start + i * 900, open: close, high: close + 0.00008, low: close - 0.00008, close };
  }
  if (i === 50) return { time: start + i * 900, open: 0.6552, high: 0.65525, low: 0.65435, close: 0.6544 };
  if (i === 51) return { time: start + i * 900, open: 0.65456, high: 0.65468, low: 0.65453, close: 0.65456 };
  const open = 0.655;
  const close = i === 86 ? 0.6565 : i === 87 ? 0.6562 : open;
  const high = i === 86 ? 0.657 : i < 45 && i % 5 === 1 ? 0.6562 : Math.max(close, 0.656);
  const low = i < 45 && i % 5 === 3 ? 0.6538 : 0.654;
  return { time: start + i * 900, open, high, low, close };
});
const cutoff = rows[86].time + 900;
const hour = Math.floor(cutoff / 3600) * 3600 - 3600;
const hourly = Array.from({ length: 42 }, (_, i) => {
  const time = hour + (i - 38) * 3600;
  const close = i < 38 ? 0.655 : i === 38 ? 0.658 : 0.9;
  return { time, open: close, high: close + 0.001, low: close - 0.001, close };
});
const minute = Array.from({ length: 80 }, (_, i) => ({ ...rows[0], time: start - (80 - i) * 60 }));
const providerRequests = [];
const chart = chartService({
  getKey: async () => "fixture",
  getPlan: async () => ({ plan: "basic" }),
  openSocket: () => ({ readyState: 1, close() {} }),
  query: async (_key, _route, params) => {
    providerRequests.push(params.interval);
    const source = params.interval === "15min" ? rows : params.interval === "1h" ? hourly : minute;
    return {
      meta: { symbol, type: "Physical Currency", exchange_timezone: "UTC" },
      values: source.map(({ time, ...bar }) => ({ ...bar, datetime: new Date(time * 1000).toISOString().slice(0, 19).replace("T", " ") })),
    };
  },
});
const mimes = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".woff2": "font/woff2" };
const compareRequests = [], unexpected = [], errors = [];
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1"), path = url.pathname;
  const json = (body, status = 200) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  try {
    if (path === "/api/v1/feed") return json({ managed: false });
    if (path === "/api/v1/connect") {
      await chart.connect(url.searchParams.get("symbol"));
      return json({ ok: true });
    }
    if (path === "/api/v1/history") {
      await chart.ensureInterval(url.searchParams.get("symbol"), +url.searchParams.get("interval"));
      return json({ symbol });
    }
    if (path === "/api/v1/workspace") return json({ ok: true });
    if (path === "/api/catalog" || path === "/api/v1/indicators") return json([]);
    if (path === "/api/v1/stream") return chart.subscribe(url, res);
    if (path === "/api/v1/snapshot") return json(chart.snapshot(url), 201);
    if (path.startsWith("/api/v1/snapshots/")) return json(chart.getSnapshot(path.split("/").at(-1)));
    if (path === "/api/v1/compare") {
      const p = url.searchParams;
      const options = { before: Number(p.get("cutoff")), indicator: p.get("indicator") };
      compareRequests.push(options);
      return json(await chart.compare(p.get("snapshot"), p.get("intervals").split(",").map(Number), options), 201);
    }
    if (path.startsWith("/api/")) {
      unexpected.push(path);
      return json({ error: "Unexpected fixture request" }, 404);
    }
    const file = new URL(path === "/" ? "index.html" : path.slice(1), root);
    assert.ok(file.href.startsWith(root.href));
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
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    localStorage.setItem("td-active-instrument", "AUD/USD");
    localStorage.setItem("td-instruments", JSON.stringify([{ id: "AUD/USD", ticker: "AUD/USD", name: "Australian Dollar / US Dollar", type: "Physical Currency" }]));
    localStorage.setItem("td-interval", "15");
    localStorage.setItem("chart-studies", "ema50");
    const fill = CanvasRenderingContext2D.prototype.fillText;
    window.marks = new Set();
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      window.marks.add(text);
      return fill.call(this, text, ...args);
    };
  });
  await page.goto(origin);
  await page.locator("#askQuick").click();
  await page.locator("#analysisSymbol").getByText("AUD/USD · 15m", { exact: true }).waitFor();
  const input = page.locator("#question"), turns = page.locator("#answers article");
  async function ask(text, verdict) {
    const turn = turns.nth(await turns.count());
    await input.fill(text);
    await input.press("Enter");
    await turn.locator(".answerReading").getByText(verdict).waitFor();
    return turn;
  }
  const starter = page.getByRole("button", { name: "Plot EMA20 and mark the range", exact: true });
  await starter.click();
  assert.match(await input.inputValue(), /Plot EMA20 and mark/);
  const overlay = await ask(await input.inputValue(), "EMA 20");
  assert.equal(await page.evaluate(() => localStorage.getItem("chart-studies")), "ema20");
  assert.match(await overlay.locator("h3").textContent(), /price|Price/);
  await overlay.locator("[data-view-chart]").waitFor({ state: "attached" });
  await page.waitForFunction(() => window.marks.has("High") && window.marks.has("Low"));
  const support = await ask("Draw EMA20 and mark support and resistance on this chart", "EMA 20");
  await support.locator("[data-view-chart]").waitFor({ state: "attached" });
  await page.waitForFunction(() => window.marks.has("Support") && window.marks.has("Resistance"));

  await page.locator("#refreshAnalysis").click();
  const scan = await ask("On AUD/USD 15m, scan the last 48 closed candles. Find the latest break of the prior 20 candles’ high or low. Freeze that range. Give the Dubai time, level and distance in pips. Did the candle wick through or close beyond it? Did the next two closes hold or return inside? Mark the range and break. Compare with the last 1h close vs its EMA20 using only data available then. Lead with a verdict. If no break qualifies, show the current range.", "Upside break returned inside");
  for (const detail of ["Frozen range", "5 pips past 0.656", "Held beyond the broken level", "Inside the frozen range", "1h EMA 20", "Close 0.65800 · above EMA 0.65529", /GMT\+4/])
    assert.ok(await scan.getByText(detail, { exact: typeof detail === "string" }).count(), String(detail));
  await page.waitForFunction(() => ["Prior high", "Prior low", "Upside break returned inside", "1h EMA 20"].every((mark) => window.marks.has(mark)));
  const share = await ask("Share this view", /Here’s a link/);
  const href = await share.getByRole("link").getAttribute("href");
  assert.match(href, /reading=break-scan/);
  const reopened = await browser.newPage({ viewport: { width: 1280, height: 850 } });
  await reopened.goto(origin + href);
  await reopened.locator("#askQuick").click();
  await reopened.getByRole("heading", { name: "Upside break returned inside" }).waitFor();
  assert.ok(await reopened.getByText("Close 0.65800 · above EMA 0.65529", { exact: true }).count());
  await page.locator("#refreshAnalysis").click();
  const short = await ask("On AUD/USD 15m, use the last 48 completed 15-minute candles as your search window. For each candle, define the range from the 20 completed candles immediately before it. Find the most recent break. Check the next two completed candles. Using only the last hourly candle that had closed by the time of the break, tell me whether its close was above or below the hourly 50-period EMA. Mark the original range high and low, the breakout candle and the return candle in Dubai time.", "Upside break returned inside");
  assert.ok(await short.getByText("Only 39 of 50 required closed candles are available at the cutoff", { exact: true }).count());
  await page.waitForFunction(() => window.marks.has("Returned inside"));
  await page.locator("#refreshAnalysis").click();
  await page.locator("#pickAnalysisCandle").click();
  for (let i = 0; i < rows.length - 1 - 51; i++) await page.keyboard.press("ArrowLeft");
  const lens = page.locator("#candleLens");
  await lens.getByText("Doji", { exact: true }).waitFor();
  await lens.getByText("Bullish harami cross · 2 candles", { exact: true }).waitFor();
  assert.equal(await lens.locator("p").count(), 1);
  await page.keyboard.press("Enter");
  await page.locator("#inspectToggle").click();
  await page.locator("#inspectBody").getByText("Bullish harami cross · 2 candles", { exact: true }).waitFor();
  await page.locator("#askQuick").click();
  const classified = await ask("Is this candle a doji or a bullish harami cross?", "Bullish harami cross · 2 candles");
  assert.equal(await classified.locator("h3").innerText(), "Doji");
  assert.match(await classified.locator(".answerReading > p").textContent(), /doji’s body stayed strictly inside/);
  const sharedCandle = await ask("Share this view", /Here’s a link/);
  await reopened.goto(origin + await sharedCandle.getByRole("link").getAttribute("href"));
  await reopened.locator("#askQuick").click();
  await reopened.locator("#answers").getByText("Bullish harami cross · 2 candles", { exact: true }).waitFor();
  assert.deepEqual(compareRequests, [{ before: cutoff, indicator: "ema20" }, { before: cutoff, indicator: "ema50" }]);
  assert.deepEqual(providerRequests, ["1min", "15min", "1h"]);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
  console.log("Twelve Analyst verified chart drawings, the point-in-time AUD/USD comparison, and candle classifications in " + browser.browserType().name());
} finally {
  await browser?.close();
  chart.close();
  server.closeAllConnections();
  server.close();
}
