// Exercise chart mutations and automatic provider loading with a local SSE feed.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname } from "node:path";
import { catalog } from "../provider.mjs";

const { chromium, webkit } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || "playwright");
const root = new URL("../public/", import.meta.url);
const symbol = "BTC/USD", intervalMinutes = 5, end = 1797148800;
const candles = Array.from({ length: 90 }, (_, i) => {
  const close = 1900 + i;
  return { time: end + (i - 89) * 300, open: close, high: close + 2, low: close - 2, close, complete: i < 89 };
});
const frame = {
  streamId: "indicator-fixture", revision: 1, state: "Streaming", quoteKind: "tick",
  quoteTime: end, quotePrice: 1989, asOf: end + 1, symbol, intervalMinutes,
  source: "provider", name: "Bitcoin", priceCurrency: "USD", candles,
  instrument: { symbol, type: "Digital Currency", exchange_timezone: "UTC" },
};
const mimes = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".woff2": "font/woff2" };
const loads = [], unexpected = [], upstream = [], errors = [];
const captures = [];
const server = createServer(async (req, res) => {
  const { pathname: path, searchParams } = new URL(req.url, "http://127.0.0.1");
  const json = (body) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  if (["/api/v1/feed", "/api/v1/connect"].includes(path)) return json({ managed: false });
  if (path === "/api/v1/history") return json({ symbol });
  if (path === "/api/v1/workspace") return json({ ok: true });
  if (path === "/api/catalog") return json([]);
  if (path === "/api/v1/indicators") return json(catalog.filter((item) => item.section === "Technical indicators")
    .map((item) => ({ ...item, available: item.route !== "/adx" })));
  if (path === "/api/v1/stream") {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(`event: frame\ndata: ${JSON.stringify(frame)}\n\n`);
    return;
  }
  if (path === "/api/v1/snapshot") {
    captures.push(searchParams);
    const from = Number(searchParams.get("from")), to = Number(searchParams.get("to"));
    return json({ id: "11111111-1111-4111-8111-111111111111", chart: {
      ...frame, visibleRange: { from, to },
      candles: candles.filter(({ time }) => time >= from && time <= to),
    } });
  }
  if (path === "/api/v1/indicator") {
    let body = "";
    for await (const chunk of req) body += chunk;
    const load = JSON.parse(body);
    loads.push(load);
    const spec = catalog.find((item) => item.route === load.route);
    const key = load.route.slice(1);
    return json({ id: "indicator-" + loads.length, route: load.route, title: spec.title, group: spec.group,
      params: load.params, symbol, interval: "5min", values: candles.map(({ time }) => ({ time, [key]: 1920 })), fields: [key] });
  }
  if (path.startsWith("/api/")) unexpected.push(path);
  try {
    const file = new URL(path === "/" ? "index.html" : path.slice(1), root);
    assert.ok(file.href.startsWith(root.href));
    res.writeHead(200, { "Content-Type": mimes[extname(file.pathname)] || "application/octet-stream" });
    res.end(await readFile(file));
  } catch { res.end(); }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;
let browser;

try {
  browser = process.env.QA_BROWSER === "webkit" ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 }, serviceWorkers: "block" });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    upstream.push(route.request().url());
    return route.abort();
  });
  await page.addInitScript(() => {
    localStorage.setItem("td-interval", "5");
    localStorage.setItem("chart-studies", "");
    window.priceTicks = [];
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (label, x, y, width) {
      if (this.canvas.id === "canvas" && x > this.canvas.clientWidth - 75 &&
          (this.textAlign === "left" || this.textAlign === "start") && /^\d[\d,.]*$/.test(label)) {
        window.priceTicks.push(Number(label.replaceAll(",", "")));
      }
      return fillText.apply(this, arguments);
    };
  });
  await page.goto(origin);
  await page.locator("#streamState").getByText("Live", { exact: true }).waitFor();
  await page.locator("#askQuick").click();
  const input = page.locator("#question"), turns = page.locator("#answers article");
  await page.getByRole("button", { name: "Mark the visible high and low", exact: true }).press("Enter");
  assert.equal(await input.inputValue(), "Mark the visible high and low");
  assert.equal(await turns.count(), 0, "A chart starter leaves an editable draft");
  async function ask(text, expected) {
    const turn = turns.nth(await turns.count());
    await input.fill(text);
    await input.press("Enter");
    await turn.locator(".answerReading").getByText(expected).waitFor();
    return turn;
  }
  const picker = page.locator("#indicatorBtn");
  await ask("Add RSI 14", "Added RSI 14 to the chart.");
  await ask("Plot EMA 50", "Added EMA 50 to the chart.");
  await ask("Set RSI to 21", "Updated to RSI 21.");
  await ask("List active indicators", /On this chart: EMA 50, RSI 21/);
  assert.equal(await picker.getAttribute("aria-label"), "Indicators, 2 applied");
  await picker.click();
  const categories = page.getByRole("group", { name: "Indicator categories" });
  const momentum = categories.getByRole("button", { name: "Momentum", exact: true });
  await momentum.press("Enter");
  assert.equal(await momentum.getAttribute("aria-pressed"), "true");
  assert.equal(await page.getByRole("button", { name: "Remove EMA" }).count(), 0);
  await page.getByRole("button", { name: "Remove RSI" }).click();
  await page.locator("#closeStudies").click();
  await ask("List active indicators", "On this chart: EMA 50.");
  await ask("Remove EMA", "Removed EMA from the chart.");
  assert.equal(await picker.getAttribute("aria-label"), "Indicators");

  await ask("Add ADX", /locked on the current data plan/);
  assert.deepEqual(loads, []);
  await ask("Add KAMA 20", "Added Kaufman adaptive moving average on the chart.");
  await ask("Configure KAMA time_period=20", /already on this chart with those settings/);
  await ask("Remove KAMA", /Removed Kaufman/);
  assert.deepEqual(loads, [{ route: "/kama", params: { time_period: 20, series_type: "close", symbol, interval: "5min" } }]);

  await ask("RSI", /RSI 14 · 100/);
  await page.locator("#studyPanes").getByRole("img", { name: "RSI 14" }).waitFor();
  const priceTicks = await page.evaluate(() => window.priceTicks);
  assert.ok(priceTicks.length > 0 && Math.min(...priceTicks) > 1800, "RSI stays out of the price domain");
  await ask("add an EMA", /EMA 9 · 1,984/);
  const macd = await ask("show me MACD", "Indicator readings");
  assert.match(await macd.innerText(), /MACD 12, 26, 9 Line\s+7/);
  assert.equal(await page.locator("#overlayLegend").innerText(), "EMA 9");
  assert.equal(captures.length, 0);

  const reading = await ask("Mark the visible high and low", /Price (?:rose|fell|was unchanged)/i);
  const hideDrawing = page.locator("#hideAnnotation");
  if (!await hideDrawing.isVisible()) await reading.locator("[data-show-drawing]").click();
  await hideDrawing.waitFor();
  await ask("Add SMA 20", /Added SMA 20/);
  assert.ok(await hideDrawing.isVisible(), "A local study change keeps the displayed drawing");

  const canvas = page.locator("#canvas"), pan = page.locator("#historyPan");
  const fit = page.getByRole("button", { name: "Fit price" });
  const zoomOut = page.getByRole("button", { name: "Zoom out" });
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  const previousBars = Number(await pan.getAttribute("max"));
  await page.mouse.move(box.x + box.width * .5, box.y + box.height * .5);
  await page.mouse.wheel(0, -280);
  await page.waitForFunction((previous) => Number(document.querySelector("#historyPan").max) > previous, previousBars);
  const narrowBars = await pan.getAttribute("max");
  await page.evaluate(() => { window.priceTicks.length = 0; });
  await page.mouse.move(box.x + box.width - 15, box.y + box.height * .65);
  await page.mouse.wheel(0, 330);
  await page.waitForFunction(() => window.priceTicks.some((tick) => tick < 1900 || tick > 1995));
  assert.equal(await pan.getAttribute("max"), narrowBars, "Wheel on the price axis only changes price scale");
  await page.mouse.move(box.x, box.y - 2);
  await page.evaluate(() => { window.priceTicks.length = 0; });
  await fit.press("Enter");
  await page.waitForFunction(() => window.priceTicks.some((tick) => tick >= 1920 && tick <= 1995));
  assert.ok((await page.evaluate(() => window.priceTicks)).every((tick) => tick >= 1900 && tick <= 1995));
  assert.equal(await fit.evaluate((button) => button === document.activeElement), true);

  for (const width of [768, 390]) {
    await page.setViewportSize({ width, height: 880 });
    if (width === 390) {
      const sheet = page.locator("#toolSheet[open]");
      await sheet.waitFor();
      await sheet.getByRole("button", { name: "View on chart", exact: true }).click();
      await sheet.waitFor({ state: "hidden" });
    }
    const layout = await page.evaluate(() => {
      const plot = document.querySelector("#canvas").getBoundingClientRect();
      const firstControl = document.querySelector(".chartNavigation").getBoundingClientRect();
      return { plotBottom: plot.bottom, controlsTop: firstControl.top };
    });
    assert.ok(layout.controlsTop >= layout.plotBottom - 1, "Scale controls stay outside the plot at " + width + "px " + JSON.stringify(layout));
    for (const target of [fit, zoomOut, hideDrawing, page.locator("#measure")]) {
      const bounds = await target.boundingBox();
      assert.ok(bounds.height >= 44 && bounds.width >= 44 && bounds.x >= 0 && bounds.x + bounds.width <= width);
    }
    await fit.click();
    const before = Number(await pan.getAttribute("max"));
    await zoomOut.click();
    await page.waitForFunction((previous) => Number(document.querySelector("#historyPan").max) < previous, before);
  }

  await page.setViewportSize({ width: 320, height: 568 });
  const zoomIn = page.getByRole("button", { name: "Zoom in", exact: true });
  const beforeZoomIn = Number(await pan.getAttribute("max"));
  await zoomIn.click();
  await page.waitForFunction((previous) => Number(document.querySelector("#historyPan").max) > previous, beforeZoomIn);
  const beforeFocusZoom = Number(await pan.getAttribute("max"));
  await page.getByRole("button", { name: "Expand chart", exact: true }).click();
  const back = page.getByRole("button", { name: "Back to workspace", exact: true });
  await back.waitFor();
  const focusControls = [zoomOut, zoomIn, fit, page.locator("#resetView"), hideDrawing, page.locator("#measure")];
  const rectangles = await Promise.all(focusControls.map(button => button.boundingBox()));
  assert.ok(rectangles.every(({ x, y, width, height }) =>
    x >= 0 && x + width <= 320 && y >= 0 && y + height <= 568 && width >= 44 && height >= 44 &&
    Math.abs(y - rectangles[0].y) <= 1), "Focused controls fit in one touch-accessible row on 320px screens " + JSON.stringify(rectangles));
  await fit.press("Enter");
  await zoomOut.click();
  await hideDrawing.click();
  await hideDrawing.waitFor({ state: "hidden" });
  await back.click();
  await page.waitForFunction((previous) => Number(document.querySelector("#historyPan").max) < previous, beforeFocusZoom);
  assert.deepEqual(unexpected, [], "Local reads do not call model or provider indicator routes");
  assert.deepEqual(upstream, []);
  assert.deepEqual(errors, []);
  console.log("Chart indicator commands passed in " + browser.browserType().name());
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
