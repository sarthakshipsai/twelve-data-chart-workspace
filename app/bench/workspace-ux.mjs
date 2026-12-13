// Exercise the production UI with deterministic candles and controlled request timing.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname } from "node:path";
import { aggregate } from "../chart-service.mjs";
import { withStudies } from "../public/studies.js";

const require = createRequire(import.meta.url);
const playwright = require(process.env.PLAYWRIGHT_PATH || "playwright");
const publicRoot = new URL("../public/", import.meta.url);
const symbol = "BTC/USD";
const firstMinute = Date.parse("2026-12-13T06:33:00Z") / 1000;
const recurringCloses = [100, 101, 102, 103, 104, 103, 102, 101];
const candles = withStudies(Array.from({ length: 120 }, (_, index) => {
  const time = firstMinute + index * 60;
  const close = recurringCloses[index % recurringCloses.length];
  const normal = { time, close, open: close - 0.1, high: close + 0.5, low: close - 0.5, complete: true };
  if (index === 108) return { ...normal, low: 99 };
  if (index === 109) return { ...normal, open: 102, close: 98, high: 102.5, low: 97.5 };
  if (index === 110) return { ...normal, open: 98, close: 102, high: 102.5, low: 97.5 };
  return normal;
}), ["sma20"]);
const id = "11111111-1111-4111-8111-111111111111";
const source = {
  symbol,
  name: "Bitcoin",
  revision: 17,
  source: "provider",
  streamId: "offline-test",
  state: "Recorded history",
  intervalMinutes: 1,
  instrument: {
    symbol,
    exchange_timezone: "UTC",
    type: "Digital Currency",
  },
  quoteTime: candles.at(-1).time,
  quotePrice: candles.at(-1).close,
  asOf: candles.at(-1).time + 60,
  chartType: "candles",
  priceCurrency: "USD",
  displayZone: "Asia/Dubai",
  indicators: ["sma20"],
  candles,
};
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".ttf": "font/ttf",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".json": "application/json",
};
const webkit = process.env.QA_BROWSER === "webkit";
const browser = webkit
  ? await playwright.webkit.launch()
  : await playwright.chromium.launch({ channel: "chrome" });
const context = await browser.newContext({
  viewport: { width: 1280, height: 850 },
  hasTouch: true,
  serviceWorkers: "block",
});
context.setDefaultTimeout(5000);
const origin = "http://127.0.0.1:4199";
const errors = [];
const upstream = [];
const snapshots = new Map([[id, source]]);
const stockId = "22222222-2222-4222-8222-222222222222";
snapshots.set(stockId, {
  ...source,
  symbol: "AAPL@XNAS",
  name: "Apple Inc.",
  instrument: {
    symbol: "AAPL",
    type: "Common Stock",
    mic_code: "XNAS",
    exchange: "NASDAQ",
    exchange_timezone: "America/New_York",
  },
});
const captures = [];
const modelRequests = [];
const sessionRequests = [];
let captureBehavior = "success";
let releaseCapture;
let syncProbe;
let interruptSavedChart;
let feedReads = 0;

function clipView(params) {
  const base = snapshots.get(params.get("snapshot"));
  const from = Number(params.get("from"));
  const to = Number(params.get("to"));
  assert.ok(base, "Capture uses a saved source");
  assert.ok(from <= to, "Capture has an ordered candle range");
  const bounded = base.candles.filter(({ time }) => from <= time && time <= to);
  assert.equal(bounded[0]?.time, from);
  assert.equal(bounded.at(-1)?.time, to);
  const chart = {
    ...base,
    displayZone: params.get("zone") || base.displayZone,
    visibleRange: { from, to },
    candles: bounded,
  };
  const snapshot = randomUUID();
  snapshots.set(snapshot, chart);
  return { id: snapshot, url: "/api/v1/snapshots/" + snapshot, chart };
}

async function routeRequest(route) {
  const url = new URL(route.request().url()),
    path = url.pathname;
  if (url.origin !== origin) {
    upstream.push(url.origin);
    return route.abort();
  }
  if (path === "/api/v1/feed") {
    feedReads++;
    return route.fulfill({ json: { managed: false } });
  }
  if (path === "/api/v1/sessions") {
    sessionRequests.push(url.searchParams.get("symbol"));
    return route.fulfill({ json: { centres: [{
      name: "New York",
      window: { start: Date.parse("2026-12-11T13:00:00Z") / 1000 },
      stats: { low: 99, high: 102, count: 30, expected: 60 },
    }] } });
  }
  if (path === "/api/v1/workspace") {
    if (!syncProbe || route.request().frame().page() !== syncProbe.page)
      return route.fulfill({ json: { ok: true } });
    assert.equal(route.request().method(), "POST");
    const params = url.searchParams;
    const count = syncProbe.requests.push(params);
    const fail = count === 1 || syncProbe.failNext;
    syncProbe.failNext = false;
    syncProbe.inFlight++;
    syncProbe.maxInFlight = Math.max(syncProbe.maxInFlight, syncProbe.inFlight);
    try {
      if (count === 1) await syncProbe.initial.promise;
      if (count === 2) await syncProbe.retry.promise;
      if (fail) return await route.fulfill({ status: 503, json: { error: "Fixture publication failed" } });
      syncProbe.accepted = params;
      return await route.fulfill({ json: { ok: true } });
    } finally {
      syncProbe.inFlight--;
    }
  }
  if (path === "/api/catalog" || path === "/api/v1/indicators")
    return route.fulfill({ json: [] });
  if (path === "/api/v1/research/chart") {
    const request = route.request().postDataJSON();
    const chart = snapshots.get(request.snapshotId);
    assert.ok(chart, "Natural-language reading uses a saved chart");
    modelRequests.push(request);
    if (request.question === "Explain the diagnostics fixture")
      return route.fulfill({ status: 502, json: { error: "Unexpected /api/private response with ID agent-debug-123" } });
    return route.fulfill({ json: { text: "The selected candle closed at " + chart.candles.at(-1).close + ".\nThe answer only covers this captured view." } });
  }
  if (path.startsWith("/api/v1/snapshots/")) {
    const snapshot = path.split("/").at(-1);
    if (interruptSavedChart === snapshot) {
      interruptSavedChart = undefined;
      return route.abort("internetdisconnected");
    }
    const chart = snapshots.get(snapshot);
    return route.fulfill(
      chart
        ? { json: chart }
        : { status: 404, json: { error: "Unknown snapshot" } },
    );
  }
  if (path === "/api/v1/snapshot") {
    captures.push(url.searchParams);
    const behavior = captureBehavior;
    if (behavior === "hold")
      await new Promise((resolve) => {
        releaseCapture = resolve;
      });
    if (behavior === "reject")
      return route.fulfill({
        status: 409,
        json: { error: "Revision expired" },
      });
    return route.fulfill({ json: clipView(url.searchParams) });
  }
  if (path === "/api/v1/compare") {
    const base = snapshots.get(url.searchParams.get("snapshot"));
    assert.ok(base, "Comparison uses the pinned view");
    const intervals = url.searchParams.get("intervals").split(",").map(Number);
    assert.deepEqual(intervals, [15]);
    const cutoff = base.candles.at(-1).time + 60;
    const readings = [base.intervalMinutes, ...intervals].map((intervalMinutes) => {
      const completed = aggregate(base.candles, intervalMinutes, cutoff).filter(({ complete }) => complete).slice(-20);
      const first = completed[0], last = completed.at(-1);
      return {
        intervalMinutes,
        candles: completed,
        from: first?.time,
        to: last?.time,
        low: Math.min(...completed.map(({ low }) => low)),
        high: Math.max(...completed.map(({ high }) => high)),
        changePercent: first && last ? 100 * (last.close / first.open - 1) : null,
      };
    });
    const chart = { ...base, comparison: { cutoff, maxBars: 20, readings } };
    const id = randomUUID();
    snapshots.set(id, chart);
    return route.fulfill({ json: { id, chart } });
  }
  if (path.startsWith("/api/"))
    return route.fulfill({
      status: 404,
      json: { error: "Offline test route" },
    });
  const asset = new URL(
    path === "/" ? "index.html" : path.slice(1),
    publicRoot,
  );
  assert.ok(asset.href.startsWith(publicRoot.href));
  try {
    return route.fulfill({
      body: await readFile(asset),
      contentType: types[extname(path)] || "text/html",
    });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return route.fulfill({ status: 404, body: "Asset unavailable" });
  }
}

const focused = (locator) =>
  locator.evaluate((element) => element === document.activeElement);
const measurePrice = (value) =>
  value.toLocaleString("en-US", { maximumFractionDigits: 4 });
const isCapture = (response) =>
  new URL(response.url()).pathname === "/api/v1/snapshot";

async function expectFocus(page, selector) {
  try {
    await page.waitForFunction(
      (target) => document.activeElement.matches(target),
      selector,
    );
  } catch (error) {
    const active = await page.evaluate(
      () => document.activeElement.id || document.activeElement.tagName,
    );
    throw new Error(
      "Expected " +
        selector +
        " to have focus after interaction. Active element: " +
        active,
      { cause: error },
    );
  }
}

async function loadChart(page, url) {
  await page.goto(url);
  await page.waitForFunction(() =>
    /\d/.test(document.querySelector("#price").textContent),
  );
}

async function checkSessionClock(context) {
  const page = await context.newPage();
  const market = page.getByRole("region", { name: "Dubai clock and regional sessions" });
  const details = market.getByRole("button", { name: /Session details/i });
  const panel = page.getByRole("dialog", { name: "Market sessions", exact: true });
  const weekend = new Date("2026-12-13T09:45:00Z");
  const weekendLabel = "Next session · Sydney Mon 00:00";
  const isSession = response => new URL(response.url()).pathname === "/api/v1/sessions";
  async function advanceClock(when) {
    // Fast-forward through the clock's next minute timer without waiting in real time.
    await page.clock.setSystemTime(Date.parse(when) - 60_000);
    await page.clock.fastForward(60_000);
  }
  async function expectHeader(clock, label) {
    await market.getByText(label, { exact: true }).waitFor();
    const time = market.locator("time");
    assert.equal(await time.count(), 1);
    assert.equal(await time.textContent(), clock);
    assert.equal(await market.getByRole("button").count(), 1);
    assert.equal(await market.getByRole("list").count(), 0);
    assert.ok((await details.ariaSnapshot()).includes(label));
    const copy = (await market.innerText()).replace(/\s+/g, " ").trim();
    assert.ok(copy.startsWith("Dubai " + clock + " " + label));
    for (const city of ["New York","London","Tokyo","Sydney"])
      await market.getByText(city + " FX", { exact: true }).waitFor();
  }
  try {
    await page.clock.install({ time: weekend });
    await loadChart(page, origin + "/?snapshot=" + id);
    await expectHeader("13:45", weekendLabel);
    assert.equal(await details.getAttribute("aria-expanded"), "false");
    assert.equal(await details.getAttribute("aria-controls"), "sessionPanel");
    assert.ok(await panel.isHidden());
    assert.deepEqual(sessionRequests, []);

    const prices = page.waitForResponse(isSession);
    await details.focus();
    await details.press("Enter");
    await panel.waitFor({ state: "visible" });
    assert.equal(await details.getAttribute("aria-expanded"), "true");
    await prices;
    assert.deepEqual(sessionRequests, ["BTC/USD"]);
    await panel.getByText(/Sydney opens the FX trading week/).waitFor();
    await panel.getByText("Crypto spot", { exact: true }).waitFor();
    await panel.getByText("24/7", { exact: true }).waitFor();
    assert.equal(await panel.getByRole("button", { name: "Sydney", exact: true }).getAttribute("aria-pressed"), "true");
    await panel.getByRole("button", { name: "New York", exact: true }).click();
    await panel.getByText("Observed price range", { exact: true }).waitFor();
    await panel.getByRole("button", { name: "London", exact: true }).click();
    assert.equal(await panel.getByRole("button", { name: "London", exact: true }).getAttribute("aria-pressed"), "true");
    await page.keyboard.press("Escape");
    assert.ok(await panel.isHidden());
    assert.equal(await details.getAttribute("aria-expanded"), "false");
    await expectFocus(page, "#sessions");

    await advanceClock("2026-12-14T10:24:00Z");
    await expectHeader("14:24", "London session");
    await advanceClock("2026-12-14T14:20:00Z");
    await expectHeader("18:20", "London + New York overlap");
    await page.setViewportSize({ width: 390, height: 844 });
    await expectHeader("18:20", "London + New York overlap");
    await page.setViewportSize({ width: 1280, height: 850 });

    // The clock describes regional hours. The selected chart's trading
    // calendar updates in its popover when the instrument changes.
    await page.clock.setSystemTime(weekend);
    await loadChart(page, origin + "/?snapshot=" + stockId);
    await expectHeader("13:45", weekendLabel);
    assert.deepEqual(sessionRequests, ["BTC/USD"]);
    const stockPrices = page.waitForResponse(isSession);
    await details.click();
    await stockPrices;
    await panel.getByText("Nasdaq regular session", { exact: true }).waitFor();
    await panel.getByText(/Closed.*Mon 18:30/).waitFor();
    assert.equal(sessionRequests.at(-1), "AAPL@XNAS");
    await panel.getByRole("button", { name: "Close market sessions" }).click();
    await expectFocus(page, "#sessions");
  } finally {
    await page.close();
  }
}
async function ask(page, text) {
  const question = page.locator("#question");
  const turns = page.locator("#answers article");
  const previous = await turns.count() ? await turns.last().elementHandle() : null;
  if (text != null) await question.fill(text);
  await question.press("Enter");
  if (previous) await page.waitForFunction(old => document.querySelector("#answers article:last-child") !== old, previous);
  const answer = turns.last();
  await answer.locator(":scope > .answerReading").waitFor();
  return turns.nth(await turns.count() - 1);
}

async function isolatedChartPage(theme) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 }, serviceWorkers: "block" });
  page.setDefaultTimeout(5000);
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", routeRequest);
  if (theme) await page.addInitScript(value => localStorage.setItem("er-theme", value), theme);
  return page;
}

async function checkGreeting() {
  const page = await isolatedChartPage();
  const sourceReady = Promise.withResolvers();
  const sourcePath = "/api/v1/snapshots/" + id;
  const seen = page.waitForRequest(request => new URL(request.url()).pathname === sourcePath);
  await page.route("**" + sourcePath, async route => {
    await sourceReady.promise;
    await route.fulfill({ json: source });
  });
  try {
    await page.goto(origin + "/?snapshot=" + id, { waitUntil: "commit" });
    await seen;
    assert.doesNotMatch(await page.locator("#price").textContent(), /\d/);
    const answer = await ask(page, "hey");
    assert.match(await answer.innerText(), /Hi! What would you like to look at on the chart\?/);
    assert.equal(await answer.locator("a, details, .answerPending").count(), 0);
    assert.ok(await page.locator("#refreshAnalysis").isHidden());
    assert.equal(captures.length, 0);
    assert.equal(modelRequests.length, 0);
    sourceReady.resolve();
    await page.waitForFunction(() => /\d/.test(document.querySelector("#price").textContent));
  } finally {
    sourceReady.resolve();
    await page.close();
  }
}
async function usePromptStarter(page, text, keyboard = false) {
  const starter = page.locator("#analysisStart").getByRole("button", { name: text, exact: true });
  if (keyboard) {
    await starter.focus();
    await starter.press("Enter");
  } else await starter.click();
  assert.equal(await page.locator("#question").inputValue(), text);
  assert.ok(await focused(page.locator("#question")));
}
async function checkPromptBoxes(page, theme, daily = false) {
  const starters = page.getByRole("list", { name: "Suggested chart questions", exact: true });
  assert.ok(await starters.isVisible());
  assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
  assert.deepEqual(await starters.getByRole("button").allTextContents(), [
    "Mark the visible high and low", "Plot EMA20 and mark the range", "Add RSI 14 and mark support and resistance",
    ...(daily ? [] : ["Check a range break against the 1h EMA20"]),
  ]);
  const styled = await starters.getByRole("button").evaluateAll((buttons) => buttons.every((button) => {
    const style = getComputedStyle(button);
    return style.borderTopStyle === "solid" && parseFloat(style.borderTopWidth) >= 1 &&
      parseFloat(style.borderTopLeftRadius) > 0 && button.getBoundingClientRect().height >= 44 &&
      button.clientWidth + 2 >= button.parentElement.clientWidth && button.scrollWidth <= button.clientWidth;
  }));
  assert.ok(styled, "Each prompt is a full-width touch target with room for its text");
}

async function checkDailyStarters() {
  const dailyId = "33333333-3333-4333-8333-333333333333";
  const shortId = "44444444-4444-4444-8444-444444444444";
  const start = Date.parse("2026-11-16T00:00:00Z") / 1000;
  const dailyCandles = candles.slice(-24).map((row, i) => ({
    ...row,
    time: start + i * 86400,
    complete: i < 23,
    volume: i === 22 ? 300 : i === 23 ? 900 : 100,
  }));
  const daily = {
    ...source, candles: dailyCandles, intervalMinutes: 1440,
    quoteTime: dailyCandles.at(-1).time, asOf: dailyCandles.at(-1).time + 1800,
  };
  snapshots.set(dailyId, daily);
  snapshots.set(shortId, { ...daily, candles: dailyCandles.slice(-4).map((row) => ({
    ...row, volume: row.complete ? undefined : row.volume,
  })) });
  const page = await isolatedChartPage("light");
  const short = await isolatedChartPage("light");
  const modelCount = modelRequests.length;
  try {
    await loadChart(page, origin + "/?snapshot=" + dailyId);
    await usePromptStarter(page, "Show the highest-volume candle");
    const volume = await ask(page);
    assert.ok(await volume.getByRole("heading", { name: "Highest reported volume" }).isVisible());
    assert.equal(await volume.locator(".volCompare figcaption strong").textContent(), "3×");
    assert.ok(await volume.locator("[data-show-drawing]").count(), "The highest-volume candle can be drawn");

    await loadChart(short, origin + "/?snapshot=" + shortId);
    await checkPromptBoxes(short, "light", true);
    assert.match(await (await ask(short, "Mark support and resistance")).innerText(), /at least nine closed candles/i);
    await short.locator("#refreshAnalysis").click();
    assert.match(await (await ask(short, "Find a failed breakout")).innerText(), /3 closed candles and needs at least 21/i);

    await short.locator("#pickAnalysisCandle").click();
    await short.keyboard.press("Enter");
    const selected = await ask(short, "Read this candle’s prices");
    assert.match(await selected.locator("h3").textContent(), /forming/i);
    assert.match(await selected.locator(".answerFacts").innerText(), /Last price/i);
    assert.equal(modelRequests.length, modelCount, "Starter readings use chart data locally");
  } finally {
    await page.close();
    await short.close();
  }
}
async function assertTabScope(page, region, presses) {
  for (let i = 0; i < presses; i++) {
    await page.keyboard.press("Tab");
    const active = await page.evaluate((root) => {
      const element = document.activeElement;
      return {
        visible:
          element === document.body ||
          (!element.closest("[hidden]") && element.getClientRects().length > 0),
        inside:
          !root || element === document.body || Boolean(element.closest(root)),
        name: element.id || element.tagName,
      };
    }, region);
    assert.ok(
      active.visible && active.inside,
      "Tab focused the wrong element: " + active.name,
    );
  }
}

try {
  await context.addInitScript(() => {
    const drawText = CanvasRenderingContext2D.prototype.fillText;
    window.testChartLabels = new Set();
    CanvasRenderingContext2D.prototype.fillText = function (label, ...args) {
      if (
        this.canvas.id === "canvas" &&
        /^(Support|Resistance|Prior high|Prior low)$/.test(label)
      )
        window.testChartLabels.add(label);
      return drawText.call(this, label, ...args);
    };
  });
  context.on("page", (page) =>
    page.on("pageerror", (error) => errors.push(error.message)),
  );
  await context.route("**/*", routeRequest);
  await checkSessionClock(context);
  await checkGreeting();
  const page = await context.newPage();
  await loadChart(page, origin + "/?snapshot=" + id);
  const dataTools = page.getByRole("link", { name: "Data tools", exact: true });
  assert.ok(await dataTools.getByText("Data tools", { exact: true }).isVisible());
  assert.equal(new URL(await dataTools.getAttribute("href"), origin).pathname, "/data.html");
  assert.equal(await page.getByRole("link", { name: /earnings/i }).count(), 0);

  // Desktop tools share one right dock. The inactive pane leaves the tab order.
  const analyst = page.locator("#chartAnalyst");
  const details = page.locator("#inspector");
  const tabs = page.locator("#dockSwitch");
  assert.ok(await tabs.getByRole("button", { name: "Twelve Analyst", exact: true }).isVisible());
  assert.ok(await analyst.isVisible());
  assert.ok(await details.isHidden());
  const chartBox = await page.locator(".terminal").boundingBox();
  const dockBox = await page.locator("#chartDock").boundingBox();
  assert.ok(dockBox.x >= chartBox.x + chartBox.width - 1);
  await tabs
    .getByRole("button", { name: "Chart details", exact: true })
    .click();
  assert.ok(await analyst.isHidden());
  assert.ok(await details.isVisible());
  assert.ok(await focused(page.locator("#inspectToggle")));
  await details.getByRole("button", { name: "Visible range", exact: true }).click();
  const dubaiTime = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Asia/Dubai" });
  const labelForBars = (count) => new RegExp(dubaiTime.format(candles.at(-count).time * 1000) +
    ".*" + dubaiTime.format(candles.at(-1).time * 1000) + ".*Dubai");
  await details.locator(".inspectStamp").getByText(labelForBars(candles.length)).waitFor();
  await details.getByRole("button", { name: "Candle", exact: true }).click();
  await details.getByText("Close", { exact: true }).waitFor();
  await details.getByRole("button", { name: "Share chart view", exact: true }).click();
  const shareDialog = page.locator("#drawer[open]");
  await shareDialog.getByRole("button", { name: "Copy chart link" }).waitFor();
  assert.match(await shareDialog.getByRole("link", { name: /Saved chart JSON/ }).getAttribute("href"), /^\/api\/v1\/snapshots\//);
  assert.equal(
    await shareDialog.getByRole("link", { name: "Agent API", exact: true }).getAttribute("href"), "/developers.html"
  );
  await shareDialog.getByRole("button", { name: "Close dialog" }).click();
  await page.locator("#inspectToggle").press("ArrowLeft");
  assert.ok(await analyst.isVisible());
  assert.ok(await focused(page.locator("#askQuick")));
  await assertTabScope(page, null, 10);

  // A rejected capture still permits a local reading. Rebinding preserves the
  // submitted question without appending its stale response.
  assert.ok(await page.locator("#sendQuestion").isHidden());
  assert.ok(await page.locator("#refreshAnalysis").isHidden());
  await checkPromptBoxes(page, "dark");
  const capturesBeforeStarter = captures.length;
  await usePromptStarter(page, "Mark the visible high and low", true);
  assert.equal(captures.length, capturesBeforeStarter, "Choosing a starter edits the draft without submitting");
  assert.ok(await page.getByRole("button", { name: "Send question" }).isEnabled());
  await page.locator("#question").fill("How did price move in this view?");
  captureBehavior = "hold";
  const requested = page.waitForRequest(
    (request) => new URL(request.url()).pathname === "/api/v1/snapshot",
  );
  await page.locator("#question").press("Enter");
  await requested;
  const pendingReply = page.locator(".answerPending");
  await pendingReply.waitFor();
  assert.equal(await pendingReply.getAttribute("role"), "status");
  assert.equal(await pendingReply.evaluate(el => getComputedStyle(el, "::before").animationName), "pending-spin");
  await page.emulateMedia({reducedMotion:"reduce"});
  assert.equal(await pendingReply.evaluate(el => getComputedStyle(el, "::before").animationName), "none");
  await page.emulateMedia({reducedMotion:"no-preference"});
  assert.ok(await page.locator("#analysisStart").isHidden());
  assert.ok(
    await page.getByRole("button", { name: "Send question" }).isDisabled(),
  );
  await page.locator("#refreshAnalysis").click();
  const stale = page.waitForResponse(isCapture);
  assert.ok(releaseCapture);
  releaseCapture();
  await stale;
  assert.equal(await page.locator("#answers article").count(), 1);
  await page.locator("#answers").getByText(/The chart changed while this question was open/).waitFor();

  captureBehavior = "reject";
  const local = await ask(page, "Mark the visible high and low");
  assert.equal(await page.locator("#answers article").count(), 2);
  assert.match(await local.innerText(), /price (?:rose|fell|was unchanged)/i);
  assert.equal(await page.locator("#answers article a, #answers article details").count(), 0);
  await page.locator("#refreshAnalysis").click();
  captureBehavior = "success";

  // Keyboard-pinned candle supplies the exact inclusive end of saved evidence.
  const pick = page.locator("#pickAnalysisCandle");
  const canvas = page.locator("#canvas");
  const shapeCard = page.locator("#candleLens");
  const bounds = await canvas.boundingBox();
  await page.mouse.move(bounds.x + bounds.width * 0.48, bounds.y + bounds.height * 0.45);
  await shapeCard.locator("strong").waitFor();
  assert.ok((await shapeCard.locator("p").textContent()).length > 16, "Hover explains the candle shape");
  await page.mouse.move(bounds.x + 1, bounds.y - 4);
  await shapeCard.waitFor({ state: "hidden" });
  await pick.click();
  assert.ok(await focused(canvas));
  assert.ok(await page.locator("#pickNotice").isVisible());
  for (let i = 0; i < 8; i++) await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Enter");
  const selected = candles.at(-9);
  await shapeCard.waitFor();
  const pinnedShape = await shapeCard.locator("strong").textContent();
  assert.ok(await shapeCard.getByText(/^Closed · /).isVisible());
  assert.ok(await page.locator("#pickNotice").isHidden());
  assert.match(await page.locator("#analysisAnchor").innerText(), /Dubai/);
  assert.equal(await page.locator("#clearAnalysisCandle").isVisible(), true);
  assert.ok(await page.getByRole("button", { name: "Add a note" }).isVisible());
  assert.equal(await page.locator("#analysisStart").getByRole("button", { name: "Mark the visible high and low" }).count(), 0);
  const candleAnswer = await ask(page, "Read this candle’s prices");
  const clippedRequest = captures.at(-1);
  assert.equal(Number(clippedRequest.get("to")), selected.time);
  assert.equal(await candleAnswer.locator(".answerReading h3").textContent(), pinnedShape);
  const values = await candleAnswer
    .locator(".answerFacts > div")
    .allTextContents();
  assert.ok(
    values.some(
      (value) =>
        value === "Close" + measurePrice(selected.close) ||
        value === "Last observed price" + measurePrice(selected.close),
    ),
    values.join(" | "),
  );
  assert.equal(await candleAnswer.locator("a, details").count(), 0);
  const calculation = await ask(page, "Why?");
  assert.ok(await calculation.getByRole("heading", { name: "What the candle records" }).isVisible());
  assert.match(await calculation.innerText(), /÷/);
  assert.equal(modelRequests.length, 0, "Direct reads and evidence stay deterministic");

  const interpret = "What stands out about how the price action is shaping up here?";
  const interpreted = await ask(page, interpret);
  assert.match(await interpreted.locator(".modelReply").innerText(), new RegExp("closed at " + selected.close));
  assert.equal(modelRequests.length, 1);
  assert.deepEqual(Object.keys(modelRequests[0]).sort(), ["anchor", "conversation", "historical", "question", "snapshotId"]);
  assert.equal(modelRequests[0].historical, true);
  assert.equal(modelRequests[0].question, interpret);
  assert.equal(modelRequests[0].anchor, selected.time);
  assert.equal(snapshots.get(modelRequests[0].snapshotId).candles.at(-1).time, selected.time);
  const nextQuestion = "Could you talk me through the price action from start to end?";
  await ask(page, nextQuestion);
  assert.equal(modelRequests[1].snapshotId, modelRequests[0].snapshotId);
  assert.equal(modelRequests[1].conversation.at(-2).text, interpret);
  assert.match(modelRequests[1].conversation.at(-1).text, /captured view/);
  const explained = await ask(page, "Why?");
  assert.ok(await explained.locator(".modelReply").isVisible());
  assert.equal(modelRequests[2].snapshotId, modelRequests[0].snapshotId);
  assert.equal(modelRequests[2].conversation.at(-2).text, nextQuestion);
  const unavailable = await ask(page, "Explain the diagnostics fixture");
  assert.match(await unavailable.innerText(), /reply is unavailable/i);
  assert.doesNotMatch(await unavailable.innerText(), /agent-debug-123|\/api\//);
  const providerQuestion = "For this BTC/USD chart, what does the 14-period average directional index tell us about trend strength? Get the last confirmed ADX(14) from Twelve Data at the chart cutoff. Give its value, interval and Dubai time.";
  const providerAnswer = await ask(page, providerQuestion);
  assert.ok(await providerAnswer.locator(".modelReply").isVisible());
  assert.equal(modelRequests.at(-1).question, providerQuestion);
  assert.equal(modelRequests.at(-1).snapshotId, modelRequests[0].snapshotId);
  assert.equal(modelRequests.at(-1).anchor, selected.time);

  const levels = await ask(page, "Where are support and resistance?");
  assert.match(await levels.innerText(), /support and resistance/i);
  await page.waitForFunction(
    () =>
      window.testChartLabels.has("Support") &&
      window.testChartLabels.has("Resistance"),
  );
  assert.equal(await levels.locator("a, details").count(), 0);
  const sharedLevels = await ask(page, "Share this chart");
  const share = sharedLevels.getByRole("link", { name: /Open chart view/ });
  const href = new URL(await share.getAttribute("href"), origin);
  assert.equal(href.searchParams.get("anchor"), String(selected.time));
  assert.equal(href.searchParams.get("reading"), "levels");
  const snapshot = href.searchParams.get("snapshot");
  const exact = snapshots.get(snapshot);
  assert.deepEqual(exact.indicators, ["sma20"]);
  assert.equal(exact.candles.at(-1).time, selected.time);
  assert.ok(exact.candles.every(({ time }) => time <= selected.time));

  const countBeforeRestore = captures.length;
  const restored = await context.newPage();
  await loadChart(restored, href.toString());
  await restored.waitForFunction(
    () =>
      window.testChartLabels.has("Support") &&
      window.testChartLabels.has("Resistance"),
  );
  assert.match(await restored.locator("#analysisAnchor").innerText(), /Dubai/);
  assert.ok(await restored.locator("#answers").getByRole("heading", { name: "Support and Resistance" }).isVisible());
  const study = await ask(restored, "What do my indicators show?");
  assert.ok((await study.innerText()).includes(measurePrice(selected.sma20)));
  assert.equal(Number(captures.at(-1).get("to")), selected.time);
  assert.equal(captures.at(-1).get("indicators"), "sma20");
  await restored.close();

  const datedAnswer = await ask(page, "Find a breakout on 2026-12-13");
  assert.match(
    await page.locator("#answers article").last().innerText(),
    /downside breakout/i,
  );
  await page.waitForFunction(() => window.testChartLabels.has("Prior low"));
  const datedSteps = datedAnswer.locator(".answerSequence li");
  assert.equal(await datedSteps.count(), 2);
  assert.ok(await datedSteps.first().isVisible());
  assert.match(await datedSteps.first().innerText(), /Prior low\s+99\s+13 Dec 2026 · 12:21 GMT\+4/);
  assert.match(await datedSteps.last().innerText(), /Closed below/);
  assert.equal(await datedAnswer.locator("a, details").count(), 0);
  const sharedBreakout = await ask(page, "Give me a link to this reading");
  const datedShare = sharedBreakout.getByRole("link", { name: /Open chart view/ });
  const dated = new URL(await datedShare.getAttribute("href"), origin);
  await datedShare.focus();
  assert.ok(await focused(datedShare), "An explicitly requested chart link can receive focus");
  assert.equal(await sharedBreakout.locator('a[href^="/api/"]').count(), 0);
  assert.equal(dated.searchParams.get("date"), "2026-12-13");
  assert.equal(dated.searchParams.get("reading"), "breakout");
  assert.equal(await share.getAttribute("href"), href.pathname + href.search, "Earlier evidence retains its own reading");
  assert.equal(captures.length, countBeforeRestore, "Reopening and follow-ups reuse the captured evidence");

  // The failed-break sequence remains legible in the narrow desktop dock.
  await page.locator("#clearAnalysisCandle").click();
  await page.setViewportSize({ width: 568, height: 850 });
  await page.locator("#question").fill("Find a failed breakout");
  const failed = await ask(page);
  const sequence = failed.getByRole("list", { name: "Price sequence" });
  assert.equal(await failed.locator("a, details").count(), 0);
  assert.ok(await sequence.isVisible());
  assert.equal(await sequence.getByRole("listitem").count(), 3);
  assert.match(await sequence.locator("li").last().innerText(), /Closed back inside\s+102.+1 candle later/s);
  assert.equal(await sequence.locator("time").last().getAttribute("datetime"), "2026-12-13T08:23:00.000Z");
  assert.equal(await failed.locator(".volCompare").count(), 0);
  assert.match(await failed.locator(".readingNote").innerText(), /no reported volume/i);
  assert.ok(await sequence.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
  await page.setViewportSize({ width: 1280, height: 850 });

  // Symbol finder still owns focus while open and returns it when closed.
  assert.equal(await analyst.getByRole("combobox").count(), 0);
  await page.locator("#refreshAnalysis").click();
  const comparisonAnswer = await ask(page, "Compare this chart with 15 minutes");
  const comparison = comparisonAnswer.locator(".analystComparison");
  await comparison.locator(".intervalCard").first().waitFor();
  assert.equal(await comparison.locator(".intervalCard").count(), 2);
  assert.match(await comparison.innerText(), /15m/);
  assert.equal(await comparisonAnswer.locator("a, details").count(), 0);
  const sharedComparison = await ask(page, "Share this comparison");
  const compareLink = sharedComparison.getByRole("link", { name: /Open chart view/ });
  const comparisonUrl = new URL(await compareLink.getAttribute("href"), origin);
  const comparisonId = comparisonUrl.searchParams.get("snapshot");
  assert.equal(snapshots.get(comparisonId).comparison.readings.length, 2);
  const restoredComparison = await context.newPage();
  await loadChart(restoredComparison, comparisonUrl.toString());
  await restoredComparison.locator(".analystComparison .intervalCard").first().waitFor();
  assert.equal(await restoredComparison.locator(".analystComparison .intervalCard").count(), 2);
  await restoredComparison.close();
  await page.locator("#askQuick").press("Control+k");
  assert.ok(await focused(page.locator("#symbolQuery")));
  await page.locator("#symbolQuery").fill("EURUSD");
  assert.equal(await page.locator("[data-pick]").count(), 1);
  await page.locator("#symbolQuery").press("ArrowDown");
  assert.ok(await focused(page.locator("[data-pick]")));
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#symbolQuery").isHidden());
  await expectFocus(page, "#askQuick");

  // At phone width the same tool becomes modal, including on resize.
  await page.locator("#theme").click();
  await page.setViewportSize({ width: 390, height: 844 });
  const sheet = page.locator("#toolSheet");
  await page.locator("#toolSheet[open]").waitFor();
  assert.ok(await page.locator("#chartDock").isHidden());
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "hidden" });
  await expectFocus(page, "#askQuick");
  assert.ok(await page.getByRole("button", { name: /Session details/i }).isVisible());
  await page.locator("#askQuick").tap();
  await expectFocus(page, "#question");
  await assertTabScope(page, "#toolSheet", 22);
  await page.locator("#refreshAnalysis").click();
  assert.ok(await page.locator("#answers article").count() > 1);
  assert.ok(await page.locator("#askForm").isVisible());
  await assertTabScope(page, "#toolSheet", 22);
  await page.locator("#closeAnalyst").click();
  await expectFocus(page, "#askQuick");
  await page.locator("#askQuick").tap();
  await expectFocus(page, "#question");

  // Choosing a candle dismisses the sheet, focuses the chart, and returns to the sheet.
  await pick.tap();
  assert.ok(await sheet.isHidden());
  await expectFocus(page, "#canvas");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Enter");
  await page.locator("#toolSheet[open]").waitFor();
  await expectFocus(page, "#question");
  assert.ok(await page.locator("#clearAnalysisCandle").isVisible());
  await page.locator("#clearAnalysisCandle").tap();
  assert.ok(await focused(pick));
  assert.match(
    await page.locator("#analysisAnchor").innerText(),
    /Choose candle|Visible range|Whole visible range/i,
  );
  assert.ok(await page.locator("#clearAnalysisCandle").isHidden());
  await assertTabScope(page, "#toolSheet", 22);

  await ask(page, "How did price move?");
  await page.locator("[data-view-chart]").tap();
  assert.ok(await page.locator("#toolSheet").isHidden());
  assert.ok(await focused(page.locator("#canvas")));
  await page.locator("#backToAnalysis").tap();
  assert.ok(await page.locator("#toolSheet").isVisible());
  assert.ok(await page.locator("#answers .answerReading").first().isVisible());

  // A failed saved chart request preserves the chart link and offers a local retry.
  const reconnect = await context.newPage();
  await reconnect.setViewportSize({ width: 320, height: 680 });
  const feedBefore = feedReads;
  interruptSavedChart = id;
  await reconnect.goto(origin + "/?snapshot=" + id);
  const chartStatus = reconnect.locator("#chartMessage");
  await chartStatus.getByText(/saved chart could not be loaded/i).waitFor();
  assert.equal(feedReads, feedBefore);
  assert.equal(new URL(reconnect.url()).searchParams.get("snapshot"), id);
  assert.equal(await reconnect.evaluate(() => document.documentElement.scrollWidth), 320);
  await chartStatus.getByRole("button", { name: "Retry", exact: true }).tap();
  await chartStatus.waitFor({ state: "hidden" });
  await reconnect.waitForFunction(() => /\d/.test(document.querySelector("#price").textContent));
  assert.equal(feedReads, feedBefore);
  assert.equal(new URL(reconnect.url()).searchParams.get("snapshot"), id);
  await reconnect.goto(origin + "/?snapshot=" + randomUUID());
  await chartStatus.getByText(/saved chart has expired/i).waitFor();
  assert.equal(await chartStatus.getByRole("button", { name: "Retry", exact: true }).count(), 0);
  assert.equal(feedReads, feedBefore);
  const feed = reconnect.waitForRequest(request => new URL(request.url()).pathname === "/api/v1/feed");
  await chartStatus.getByRole("button", { name: "Open current chart" }).tap();
  await feed;
  assert.equal(new URL(reconnect.url()).searchParams.has("snapshot"), false);
  await reconnect.close();

  // A restricted browser still renders the chart and allows theme changes.
  const restricted = await context.newPage();
  syncProbe = {
    page: restricted, requests: [], inFlight: 0, maxInFlight: 0,
    initial: Promise.withResolvers(), retry: Promise.withResolvers(),
  };
  await restricted.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() { throw new DOMException("Storage disabled by fixture", "SecurityError"); },
    });
  });
  const isWorkspace = http => new URL(http.url()).pathname === "/api/v1/workspace";
  const firstPublish = restricted.waitForRequest(isWorkspace);
  await loadChart(restricted, origin + "/?snapshot=" + id);
  await restricted.bringToFront();
  await firstPublish;
  assert.equal(await restricted.evaluate(() => {
    try { localStorage.getItem("er-theme"); } catch (error) { return error.name; }
    return "Storage available";
  }), "SecurityError");
  assert.ok(await restricted.locator("#canvas").isVisible());
  assert.equal(await restricted.locator("html").getAttribute("data-theme"), "dark");
  await restricted.locator("#theme").click();
  assert.equal(await restricted.locator("html").getAttribute("data-theme"), "light");

  // A failed publication shows a status in Details and retries the newest range.
  await restricted.locator("#inspectToggle").click();
  await restricted.locator("#agentTab").click();
  const visibleRange = restricted.locator("#inspectBody .inspectStamp");
  const notice = restricted.locator("#workspaceSyncNotice");
  const waitForBars = count => visibleRange.getByText(labelForBars(count)).waitFor();
  const rangeOf = count => ({
    snapshot: id, from: String(candles.at(-count).time), to: String(candles.at(-1).time), zone: "Asia/Dubai",
  });
  const retryRequest = restricted.waitForRequest(isWorkspace, { timeout: 12000 });
  syncProbe.initial.resolve();
  await notice.waitFor({ state: "visible" });
  assert.match(await notice.textContent(), /earlier chart view.+Retrying/i);
  const initialBars = candles.length;
  assert.deepEqual(Object.fromEntries(syncProbe.requests[0]), rangeOf(initialBars));
  const retryBars = Math.round(initialBars * 2 / 3);
  await restricted.locator("#zoomIn").click();
  await waitForBars(retryBars);
  const retry = await retryRequest;
  assert.deepEqual(Object.fromEntries(new URL(retry.url()).searchParams), rangeOf(retryBars));

  // Change the range again during the retry. Only one request may be in flight.
  const latestBars = Math.round(retryBars * 2 / 3);
  await restricted.locator("#zoomIn").click();
  await waitForBars(latestBars);
  await restricted.waitForTimeout(250);
  assert.equal(syncProbe.requests.length, 2);
  const latest = restricted.waitForResponse(response =>
    isWorkspace(response) && response.ok() &&
    new URL(response.url()).searchParams.get("from") === rangeOf(latestBars).from);
  syncProbe.retry.resolve();
  await latest;
  await notice.waitFor({ state: "hidden" });
  assert.deepEqual(Object.fromEntries(syncProbe.accepted), rangeOf(latestBars));
  assert.equal(syncProbe.maxInFlight, 1);

  // Reassert the previous range after an ambiguous failure clears the last acknowledgment.
  syncProbe.failNext = true;
  await restricted.locator("#zoomOut").click();
  await waitForBars(retryBars);
  await notice.waitFor({ state: "visible" });
  await restricted.locator("#zoomIn").click();
  await waitForBars(latestBars);
  await notice.waitFor({ state: "hidden", timeout: 12000 });
  assert.deepEqual(Object.fromEntries(syncProbe.accepted), rangeOf(latestBars));
  assert.equal(syncProbe.requests.length, 5);
  await restricted.close();
  await checkDailyStarters();

  assert.deepEqual(errors, []);
  assert.deepEqual(upstream, []);
  console.log(
    (webkit ? "WebKit" : "Chrome") +
      " passed. Session clock and market details, right dock and chart starters, mobile sheet and focus, symbol search, pending/rejected/stale saves, candle clipping and restoration, drawings, indicators, restricted storage, and serialized workspace retries. Upstream calls: 0.",
  );
} finally {
  releaseCapture?.();
  syncProbe?.initial.resolve();
  syncProbe?.retry.resolve();
  await browser.close();
}
