// Exercise the human-facing data sheets without provider traffic.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname } from "node:path";
import { aggregate } from "../chart-service.mjs";
import { priceFormatter } from "../public/price-format.js";
import { catalog } from "../provider.mjs";

const { chromium, webkit } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || "playwright");
const root = new URL("../public/", import.meta.url);
const origin = "http://127.0.0.1:4197";
const id = "11111111-1111-4111-8111-111111111111";
const focusedId = "22222222-2222-4222-8222-222222222222";
const fixtureConnectionValue = "fixture-".repeat(4);
const recording = JSON.parse(await readFile(new URL("examples/example-minute.json", root)));
const candles = recording.candles.slice(-60).map((bar) => ({ ...bar, complete: true }));
const last = candles.at(-1);
const snapshot = {
  symbol: "AAPL@XNAS", name: "Apple Inc.", source: "provider", state: "Reported history",
  priceCurrency: "USD", displayZone: "Asia/Dubai", chartType: "candles", intervalMinutes: 1,
  instrument: { symbol: "AAPL", mic_code: "XNAS", exchange: "NASDAQ", type: "Common Stock", exchange_timezone: "America/New_York" },
  streamId: "data-tools-fixture", revision: 1, quoteTime: last.time, quotePrice: last.close,
  asOf: last.time + 60, candles, indicators: [],
};
const focusedSnapshot = {
  ...snapshot,
  intervalMinutes: 5,
  candles: aggregate(recording.candles, 5, snapshot.asOf + 300),
};
const result = {
  symbol: "AAPL", report_date: "2026-01-31", percent_change: "2.4356", is_market_open: false,
  status: "ok", code: 200, meta: { hidden_marker: "fixture metadata" },
  income_statement: Array.from({ length: 14 }, (_, i) => ({
    record_name: `Fixture record ${i + 1}`,
    income: { total_revenue: 100_000 + i, operating_income: i === 0 ? null : 5000 + i },
  })),
};
const mime = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".svg": "image/svg+xml", ".woff2": "font/woff2", ".ttf": "font/ttf",
};
const browser = process.env.QA_BROWSER === "webkit" ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
const context = await browser.newContext({ viewport: { width: 1280, height: 850 }, hasTouch: true, serviceWorkers: "block" });
context.setDefaultTimeout(5000);
const upstream = [], errors = [], requests = [], keys = [], accountReads = [];
let plan = "pro", fail = false;
context.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)));

await context.route("**/*", async (route) => {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin !== origin) { upstream.push(url.href); return route.abort(); }
  if (url.pathname === "/api/account") {
    const cachedOnly = url.searchParams.get("cached") === "1";
    accountReads.push(cachedOnly);
    if (plan === "unverified" && !cachedOnly) plan = "basic";
    return route.fulfill({ json: { plan } });
  }
  if (url.pathname === "/api/key") {
    keys.push(request.postDataJSON());
    plan = "ultra";
    return route.fulfill({ json: { plan, minuteLimit: 1000, dailyLimit: 20000 } });
  }
  if (url.pathname === "/api/catalog") return route.fulfill({ json: catalog });
  if (url.pathname === "/api/v1/snapshots/" + id) return route.fulfill({ json: snapshot });
  if (url.pathname === "/api/v1/snapshots/" + focusedId) return route.fulfill({ json: focusedSnapshot });
  if (url.pathname === "/api/v1/feed") return route.fulfill({ json: { managed: false, provider: null } });
  if (url.pathname === "/api/v1/connect") return route.fulfill({ json: { ok: true } });
  if (url.pathname === "/api/v1/indicators") return route.fulfill({ json: [] });
  if (url.pathname === "/api/v1/workspace") return route.fulfill({ json: { ok: true } });
  if (url.pathname === "/api/v1/stream")
    return route.fulfill({ contentType: "text/event-stream", body: ": offline fixture\n\n" });
  if (url.pathname === "/api/run") {
    const submitted = request.postDataJSON();
    requests.push(submitted);
    if (fail) return route.fulfill({ status: 502, json: { error: "Unexpected /api/private upstream request trace fixture-token" } });
    if (submitted.route === "/currency_conversion") return route.fulfill({ json: { result: { rate: "1.07", amount: 125 } } });
    if (submitted.route === "/quote") return route.fulfill({ json: { result: {
      close: "0.65875", currency: "USD", percent_change: "-0.47", previous_close: "0.66186", datetime: "2026-12-11",
    } } });
    if (submitted.route === "/time_series") return route.fulfill({ json: { result: { values: [
      { datetime: new Date(Date.now() + 86400000).toISOString().slice(0, 10), open: "270", high: "270", low: "270", close: "270" },
      { datetime: "2026-01-30", open: "260.22", high: "264.560", low: "260.22", close: "264.56", volume: "5500000" },
    ] } } });
    return route.fulfill({ json: { result } });
  }
  if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 404, json: { error: "Offline fixture route" } });
  const file = new URL(url.pathname === "/" ? "index.html" : url.pathname.slice(1), root);
  assert.ok(file.href.startsWith(root.href));
  try {
    return route.fulfill({ body: await readFile(file), contentType: mime[extname(file.pathname)] });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return route.fulfill({ status: 404 });
  }
});

async function verifyHostedProviderRecovery() {
  const page = await context.newPage();
  const dialog = page.getByRole("dialog");
  const finishBootstrap = Promise.withResolvers();
  const finishAccount = Promise.withResolvers();
  let accountStatus = 503, catalogStatus = 200, holdAccount = false, sessionReads = 0;
  try {
    await page.addInitScript(() => {
      if (!location.search.includes("locked-session")) return;
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      AbortSignal.timeout = ms => timeout(ms === 15000 ? 180 : ms);
      void navigator.locks.request("td-hosted-workspace", () => new Promise(resolve => {
        window.releaseWorkspaceLock = () => {
          AbortSignal.timeout = timeout;
          resolve();
        };
      }));
    });
    await page.route(url => url.origin === origin && url.pathname === "/data.html", async route => {
      const html = await readFile(new URL("data.html", root), "utf8");
      return route.fulfill({
        contentType: "text/html",
        body: html.replace("<head>", '<head><meta name="td-hosted-workspace" content="1">'),
      });
    });
    await page.route(origin + "/api/v1/workspace/session", async route => {
      ++sessionReads;
      await finishBootstrap.promise;
      return route.fulfill({ json: { ready: true } });
    });
    await page.route(url => url.origin === origin && url.pathname === "/api/account", async route => {
      if (holdAccount) await finishAccount.promise;
      return route.fulfill({
        status: accountStatus,
        json: accountStatus === 200 ? { plan: "pro" } : { error: "Fixture account diagnostic" },
      });
    });
    await page.route(origin + "/api/catalog", route => route.fulfill({
      status: catalogStatus,
      json: catalogStatus === 200 ? catalog : { error: "Fixture catalog diagnostic" },
    }));

    await page.goto(origin + "/data.html?locked-session#connection");
    const unavailable = dialog.getByText("Connection status is unavailable.", { exact: true });
    const managed = dialog.getByText(/server-managed Twelve Data connection/);
    const retry = dialog.getByRole("button", { name: "Retry connection check" });
    await unavailable.waitFor();
    assert.equal(sessionReads, 0, "A browser lock times out before sending an overlapping bootstrap");
    assert.ok(await managed.isVisible());
    assert.equal(await dialog.locator('input[type="password"]').count(), 0);
    await page.evaluate(() => window.releaseWorkspaceLock());
    const bootstrapStarted = page.waitForRequest(origin + "/api/v1/workspace/session");
    await retry.click();
    await bootstrapStarted;
    await page.evaluate(async () => {
      const { api } = await import("/shared.js");
      window.pendingFixtureAccount = api("/api/account?cached=1").catch(error => error.status);
    });
    finishBootstrap.resolve();
    assert.equal(await page.evaluate(() => window.pendingFixtureAccount), 503);
    await unavailable.waitFor();
    assert.equal(sessionReads, 1, "Concurrent callers share the retried session bootstrap");
    assert.equal(await dialog.locator('input[type="password"]').count(), 0);
    assert.doesNotMatch(await dialog.innerText(), /Fixture account diagnostic/);
    accountStatus = 200;
    await retry.click();
    await page.getByText("Pro plan", { exact: true }).waitFor();
    assert.ok(await managed.isVisible());
    assert.equal(await retry.count(), 0);
    await dialog.getByRole("button", { name: "Close dialog" }).click();

    catalogStatus = 503;
    await page.goto(origin + "/data.html?catalog-fault#explorer");
    await dialog.getByText("The endpoint catalog could not be loaded.", { exact: true }).waitFor();
    assert.doesNotMatch(await dialog.innerText(), /Fixture catalog diagnostic/);
    catalogStatus = 200;
    await dialog.getByRole("button", { name: "Retry loading endpoints" }).click();
    await dialog.getByRole("combobox", { name: "Endpoint", exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Close dialog" }).click();
    assert.ok(await page.getByRole("button", { name: "Load data", exact: true }).isVisible());

    holdAccount = true;
    const accountStarted = page.waitForRequest(request => new URL(request.url()).pathname === "/api/account");
    await page.goto(origin + "/data.html?pending-account#connection");
    await accountStarted;
    await dialog.getByText("Checking the data connection…", { exact: true }).waitFor();
    await page.evaluate(() => { location.hash = "agent-api"; });
    await page.waitForURL(origin + "/developers.html");
    finishAccount.resolve();
    await page.getByRole("heading", { name: "Agent API reference", exact: true }).waitFor();
    assert.equal(await page.locator("dialog[open]").count(), 0);
  } finally {
    finishBootstrap.resolve();
    finishAccount.resolve();
    await page.close();
  }
}

async function verifyAgentReference() {
  const page = await context.newPage();
  const apiRequests = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/")) apiRequests.push(path);
  });
  try {
    await page.goto(origin + "/data.html");
    await page.locator("#datasetTerms").waitFor();
    await page.waitForFunction(() => document.getElementById("mode").textContent !== "Checking data connection…");
    const link = page.getByRole("link", { name: "Agent API", exact: true });
    assert.equal(await link.getAttribute("href"), "/developers.html");
    assert.equal(await link.getAttribute("target"), null);
    apiRequests.length = 0;
    await link.click();
    await page.waitForURL(origin + "/developers.html");
    await page.getByRole("heading", { name: "Agent API reference", exact: true }).waitFor();
    await page.getByRole("heading", { name: "Chart and snapshots", exact: true }).waitFor();
    assert.equal(await page.locator("dialog").count(), 0);
    assert.deepEqual(apiRequests, []);
    await page.goBack();
    await page.getByRole("heading", { name: "Data tools", exact: true }).waitFor();
    await page.locator("#datasetTerms").waitFor();
    await page.waitForFunction(() => document.getElementById("mode").textContent !== "Checking data connection…");

    await page.goto(origin + "/developers.html#overview");
    apiRequests.length = 0;
    for (const suffix of ["#agent-api", "?snapshot=" + id + "#agent-api"]) {
      await page.goto(origin + "/data.html" + suffix, { waitUntil: "commit" });
      await page.waitForURL(origin + "/developers.html");
      await page.getByRole("heading", { name: "Agent API reference", exact: true }).waitFor();
      assert.deepEqual(apiRequests, [], "A legacy Agent API URL must not initialize the data workspace");
      await page.goBack();
      await page.waitForURL(origin + "/developers.html#overview");
    }
  } finally {
    await page.close();
  }
}

const workspaces = [  ["Charts", "/"],
  ["Research Chat", "/research-chat.html"],
  ["Data tools", "/data.html"],
  ["Benchmark", "/benchmark.html"],
];

async function headerGeometry(page, width, active, theme) {
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  const header = page.getByRole("banner");
  const navigation = header.getByRole("navigation", { name: "Workspace", exact: true });
  const brand = header.getByRole("link", { name: "Twelve Data charts", exact: true });
  const switchTo = theme === "light" ? "dark" : "light";
  const toggle = header.getByRole("button", { name: "Switch to " + switchTo + " theme", exact: true });
  await toggle.waitFor().catch(error => {
    throw new Error(`Missing theme switch on ${active} at ${width}px. Browser errors: ${errors.join(", ")}`, {cause: error});
  });
  assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
  assert.equal(await page.evaluate(() => localStorage.getItem("er-theme")), theme);
  assert.equal(await navigation.getByRole("link").count(), workspaces.length);
  assert.deepEqual(await navigation.locator('[aria-current="page"]').allTextContents(), [active]);
  for (const [name, path] of workspaces)
    assert.equal(new URL(await navigation.getByRole("link", { name, exact: true }).getAttribute("href"), origin).pathname, path);
  assert.equal(await brand.getAttribute("href"), "/");
  const visibleBrand = brand.locator("img:visible");
  assert.equal(await visibleBrand.count(), 1);
  const source = width > 400 && width <= 560 ? "/mark.svg" : theme === "light" ? "/logos/twelvedata-silver.svg" : "/logos/twelvedata-graphite.svg";
  assert.equal(await visibleBrand.getAttribute("src"), source);
  await visibleBrand.evaluate((image) => image.decode());
  await page.evaluate(() => document.fonts.ready);

  const geometry = await header.evaluate((element) => {
    const measure = (selector) => Array.from(element.querySelectorAll(selector), (node) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return { x, y, width, height };
    });
    const { x, y, width, height } = element.getBoundingClientRect();
    return {
      header: { x, y, width, height },
      logo: measure(".brand")[0],
      menu: measure(".topNav")[0],
      links: measure(".topNav a"),
      toggle: measure(".topRight button")[0],
      documentWidth: document.documentElement.scrollWidth,
    };
  });
  const { header: frame, logo, menu, links, toggle: control, documentWidth } = geometry;
  assert.equal(frame.width, width, width + "px " + active + " header width");
  assert.equal(documentWidth, width, width + "px " + active + " document width");
  for (const rect of [logo, menu, ...links, control]) {
    assert.ok(rect.width > 0 && rect.height > 0, JSON.stringify({ width, active, rect }));
    assert.ok(rect.x >= frame.x && rect.x + rect.width <= frame.x + frame.width, JSON.stringify({ width, active, rect }));
    assert.ok(rect.y >= frame.y && rect.y + rect.height <= frame.y + frame.height, JSON.stringify({ width, active, rect }));
  }
  if (width <= 400) {
    assert.ok(menu.y >= logo.y + logo.height && menu.y >= control.y + control.height - 1, JSON.stringify({ width, active, geometry }));
  } else {
    assert.ok(logo.x + logo.width < menu.x && menu.x + menu.width < control.x, JSON.stringify({ width, active, geometry }));
  }
  assert.equal(frame.height, width <= 400 ? 80 : width <= 560 ? 48 : 55);
  return geometry;
}

async function verifyFocusedChart(page, width, height, theme) {
  const chartUrl = origin + "/?snapshot=" + focusedId;
  await page.setViewportSize({ width, height });
  await page.evaluate(() => localStorage.setItem("td-chart-pane", "closed"));
  await page.goto(chartUrl);
  await page.getByText("Saved chart view", { exact: true }).waitFor();
  if (await page.locator("html").getAttribute("data-theme") !== theme)
    await page.getByRole("button", { name: "Switch to " + theme + " theme", exact: true }).click();
  await page.evaluate(() => document.fonts.ready);

  const dock = page.locator("#chartDock");
  const dockExpected = width >= 560;
  if (dockExpected) await page.getByRole("button", { name: "Chart details", exact: true }).click();
  assert.equal(await dock.isVisible(), dockExpected);
  const canvas = page.locator("#canvas");
  const candleLens = page.locator("#candleLens");
  const clearCandle = page.getByRole("button", { name: "Clear selection", exact: true });
  const interval = page.locator("#intervals");
  const timeWindow = page.locator("#historyPan");
  const expand = page.getByRole("button", { name: "Expand chart", exact: true });
  const back = page.getByRole("button", { name: "Back to workspace", exact: true });
  const readView = () => timeWindow.evaluate((input) => ({ start: Number(input.value), maxStart: Number(input.max) }));
  const savedCandles = focusedSnapshot.candles;
  const visibleStats = page.locator(".visibleRangeStats");
  const formatPrice = priceFormatter(focusedSnapshot.instrument);
  const dubaiTime = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dubai", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  async function checkVisiblePrices(start, count) {
    const rows = savedCandles.slice(start, start + count);
    const expected = [Math.max(...rows.map(row => row.high)), Math.min(...rows.map(row => row.low))].map(formatPrice);
    assert.deepEqual(await visibleStats.locator("dd").allTextContents(), expected);
    const plot = await canvas.boundingBox();
    const stats = await visibleStats.boundingBox();
    assert.ok(stats && stats.y >= plot.y + plot.height - 1 && stats.x >= 0 && stats.x + stats.width <= width + 1,
      `Visible high and low fit below the plot at ${width}px`);
  }
  await checkVisiblePrices(0, savedCandles.length);
  const credit = page.locator(".marketAttribution").getByRole("link", { name: "Twelve Data", exact: true });
  assert.equal(await credit.getAttribute("href"), "https://twelvedata.com/");
  const wordmark = credit.locator("img:visible");
  assert.equal(await wordmark.count(), 1);
  assert.equal(await wordmark.getAttribute("src"), "/logos/twelvedata-" + (theme === "light" ? "silver" : "graphite") + ".svg");
  await wordmark.evaluate(img => img.decode());
  const waitForRange = (start, bars) => page.waitForRequest((request) => {
    const url = new URL(request.url());
    return url.pathname === "/api/v1/workspace" &&
      url.searchParams.get("snapshot") === focusedId &&
      Number(url.searchParams.get("from")) === savedCandles[start].time &&
      Number(url.searchParams.get("to")) === savedCandles[start + bars - 1].time;
  });
  assert.match(await interval.innerText(), /^5 min/);
  assert.equal((await readView()).maxStart, 0);
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await page.waitForFunction(() => Number(document.getElementById("historyPan").max) > 0);
  await canvas.press("Shift+ArrowLeft");
  await page.waitForFunction(() => {
    const input = document.getElementById("historyPan");
    return Number(input.value) < Number(input.max);
  });
  const zoomed = await readView();
  const bars = savedCandles.length - zoomed.maxStart;
  const originalInterval = await interval.innerText();
  let canvasFraction;

  for (const action of ["button", "Escape"]) {
    let restored = zoomed;
    await expand.click();
    await back.waitFor();
    assert.equal(await back.getAttribute("aria-pressed"), "true");
    assert.ok(await back.getByText("Back to workspace", { exact: true }).isVisible());
    const extras = page.locator(".workspaceHeader, .desk > footer, #marketSessions, #sessionPanel, #chartDock, #toolSheet, .tape, .navigator, .chartFoot");
    assert.equal(await extras.evaluateAll((elements) => elements.filter((node) => node.getClientRects().length).length), 0);
    assert.equal(await interval.innerText(), originalInterval);
    assert.deepEqual(await readView(), zoomed);
    const bounds = await canvas.boundingBox();
    const terminalHeight = await page.locator(".terminal").evaluate((terminal) => terminal.getBoundingClientRect().height);
    assert.equal(terminalHeight, height);
    assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= height + 1,
      JSON.stringify({ width, height, theme, bounds }));
    canvasFraction = Math.round(bounds.height / height * 100);
    if (canvasFraction < 60) {
      const occupiedRows = await page.locator(".terminal").evaluate((terminal) =>
        Array.from(terminal.children, (node) => ({
          name: node.id || node.className,
          height: node.getBoundingClientRect().height,
        })).filter((row) => row.height > 0),
      );
      assert.fail(JSON.stringify({ width, height, theme, canvasFraction, occupiedRows }));
    }

    if (action === "button") {
      const position = { x: Math.floor(bounds.width / 2), y: Math.floor(bounds.height / 2) };
      await canvas.hover({ position });
      await candleLens.locator(".shapeHead").waitFor();
      assert.ok((await candleLens.locator(".shapeHead strong").textContent()).trim());
      assert.match(await candleLens.locator(".shapeHead small").textContent(), /Closed|Forming/);
      assert.equal(await candleLens.locator("p, .focusPrices").count(), 0);
      await canvas.click({ position });
      await clearCandle.waitFor();
      assert.ok((await candleLens.locator("p").textContent()).trim());
      assert.deepEqual(await candleLens.locator(".focusPrices dt").allTextContents(), ["Open", "High", "Low", "Close"]);
      await clearCandle.click();
      await clearCandle.waitFor({ state: "hidden" });
      assert.equal(await candleLens.locator(".focusPrices:visible").count(), 0);

      // Pin a recent candle and pan left far enough to move it off-screen.
      await Promise.all([waitForRange(zoomed.maxStart, bars), canvas.press("Home")]);
      await canvas.press("ArrowLeft");
      await candleLens.locator(".shapeHead").waitFor();
      await canvas.press("Enter");
      await clearCandle.waitFor();
      await Promise.all([waitForRange(zoomed.start, bars), canvas.press("Shift+ArrowLeft")]);
      await candleLens.waitFor({ state: "hidden" });
      await clearCandle.waitFor({ state: "hidden" });
      await back.click();
    } else {
      await canvas.press("ArrowLeft");
      await candleLens.locator(".shapeHead").waitFor();
      await canvas.press("Enter");
      await clearCandle.waitFor();
      assert.deepEqual(await candleLens.locator(".focusPrices dt").allTextContents(), ["Open", "High", "Low", "Close"]);

      // A change made in focused mode must also update the restored footer.
      const tighterBars = Math.round(bars * 2 / 3);
      restored = { start: zoomed.start + bars - tighterBars, maxStart: savedCandles.length - tighterBars };
      await Promise.all([
        waitForRange(restored.start, tighterBars),
        page.getByRole("button", { name: "Zoom in", exact: true }).click(),
      ]);
      await canvas.press("Escape");
      assert.ok(await clearCandle.isVisible());
    }
    assert.equal(await expand.isVisible(), true, `${width}×${height} ${theme} restored by ${action}`);
    assert.equal(await expand.getAttribute("aria-pressed"), "false");
    assert.ok(await page.getByRole("navigation", { name: "Workspace", exact: true }).isVisible());
    assert.ok(await page.locator("#marketSessions").isVisible());
    assert.equal(await dock.isVisible(), dockExpected);
    assert.equal(await interval.innerText(), originalInterval);
    const count = savedCandles.length - restored.maxStart;
    const times = [savedCandles[restored.start], savedCandles[restored.start + count - 1]]
      .map(candle => dubaiTime.format(candle.time * 1000));
    await page.waitForFunction(expected => {
      const title = document.getElementById("change").title;
      return title.startsWith("From the first visible open to the last visible price. ") &&
        expected.every(time => title.includes(time));
    }, times);
    assert.equal(await page.locator("#changePeriod").textContent(), "Visible change");
    assert.deepEqual(await readView(), restored);
    await checkVisiblePrices(restored.start, count);
    assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
    assert.equal(await expand.evaluate((button) => button === document.activeElement), true);
    if (action === "button" && await clearCandle.isVisible()) await clearCandle.click();
  }
  return { width, height, theme, canvasFraction };
}

async function verifyFocusEscapePriority(page) {
  await page.goto(origin);
  await page.getByRole("button", { name: "Expand chart", exact: true }).click();
  const back = page.getByRole("button", { name: "Back to workspace", exact: true });
  const interval = page.locator("#intervals");
  await interval.click();
  const chooser = page.locator("#choiceList");
  await chooser.waitFor();
  await page.keyboard.press("Escape");
  await chooser.waitFor({ state: "hidden" });
  assert.ok(await back.isVisible());
  assert.equal(await interval.evaluate((node) => document.activeElement === node), true);
  await page.keyboard.press("Escape");
  assert.ok(await page.getByRole("button", { name: "Expand chart", exact: true }).isVisible());
}

try {
  const page = await context.newPage();
  await page.goto(origin + "/?snapshot=" + id);
  await page.getByText("Saved chart view", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Chart details", exact: true }).click();
  await page.getByRole("button", { name: "Instrument data", exact: true }).click();
  const shortcut = page.getByRole("link", { name: "Financial statements", exact: true });
  const target = new URL(await shortcut.getAttribute("href"), origin);
  assert.equal(target.pathname, "/data.html");
  assert.equal(target.searchParams.get("symbol"), "AAPL@XNAS");
  assert.equal(target.searchParams.get("route"), "/income_statement");
  await shortcut.click();
  const sheet = page.getByRole("region", { name: "Income statement", exact: true });
  const load = sheet.getByRole("button", { name: "Load data", exact: true });
  await load.waitFor();
  assert.equal(await page.getByRole("combobox", { name: "Dataset", exact: true }).textContent(), "Income statement");
  assert.ok(await sheet.getByText("AAPL · XNAS", { exact: true }).isVisible());
  assert.deepEqual(requests, []);
  await load.click();
  await sheet.getByText("31 Jan 2026", { exact: true }).waitFor();
  assert.deepEqual(requests, [{ route: "/income_statement", params: { symbol: "AAPL", mic_code: "XNAS" } }]);
  for (const label of ["Report date", "Percent change", "2.44%", "Is market open", "No"])
    assert.ok(await sheet.getByText(label, { exact: true }).isVisible(), label);
  assert.doesNotMatch(await sheet.innerText(), /fixture metadata|hidden.marker|\bcode\b|\/api\//i);
  assert.equal(await sheet.locator("article").count(), 0);
  await sheet.getByText("Income statement (14)", { exact: true }).click();
  const articles = sheet.locator("article");
  await articles.first().waitFor();
  assert.equal(await articles.count(), 12);
  await articles.first().getByText("Income", { exact: true }).click();
  await articles.first().getByText("Total revenue", { exact: true }).waitFor();
  assert.ok(await articles.first().getByText("—", { exact: true }).isVisible());
  await sheet.getByRole("button", { name: "Show more", exact: true }).click();
  assert.equal(await articles.count(), 14);
  assert.ok(await sheet.getByText("Fixture record 14", { exact: true }).isVisible());
  assert.equal(await sheet.getByRole("button", { name: "Show more", exact: true }).count(), 0);
  assert.equal(requests.length, 1, "Revealing or paging retained records does not read the provider");

  plan = "basic";
  await page.goto(target.toString());
  await sheet.getByText("This dataset is unavailable with the current access.", { exact: true }).waitFor();
  assert.equal(await load.count(), 0);
  assert.equal(requests.length, 1);

  plan = "pro";
  fail = true;
  await page.goto(target.toString());
  await load.click();
  await sheet.getByText("This dataset could not be loaded.", { exact: true }).waitFor();
  assert.ok(await load.isEnabled());
  assert.equal(await sheet.locator("article").count(), 0);
  assert.doesNotMatch(await sheet.innerText(), /fixture-token|\/api\//);

  fail = false;
  await load.click();
  await sheet.getByText("31 Jan 2026", { exact: true }).waitFor();
  assert.equal(requests.length, 3);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto(origin + "/data.html?symbol=EUR%2FUSD&route=%2Fcurrency_conversion");
  const conversion = page.getByRole("region", { name: "Currency conversion", exact: true });
  await conversion.getByRole("spinbutton", { name: "Amount" }).fill("125");
  assert.equal(requests.length, 3);
  await conversion.getByRole("button", { name: "Load data" }).click();
  await conversion.getByText("1.07", { exact: true }).waitFor();
  assert.deepEqual(requests.at(-1), { route: "/currency_conversion", params: { symbol: "EUR/USD", amount: "125" } });

  // The landing page offers markets and groups datasets before any paid request.
  plan = "unverified";
  await page.goto(origin + "/data.html");
  const asset = page.getByRole("combobox", { name: "Asset class", exact: true });
  const dataset = page.getByRole("combobox", { name: "Dataset", exact: true });
  const datasetList = page.getByRole("listbox", { name: "Dataset", exact: true });
  const marketSymbol = page.getByRole("textbox", { name: "Market symbol" });
  const resultSheet = page.locator("#marketDataset");
  await resultSheet.getByRole("heading", { name: "Market overview" }).waitFor();
  assert.equal(await asset.textContent(), "Stocks");
  assert.equal(await page.locator(".dataPicker select:visible").count(), 0);
  assert.equal(await marketSymbol.inputValue(), "AAPL@XNAS");
  assert.ok(accountReads.every(Boolean), "Opening the workspace only reads cached plan details");
  await page.getByRole("button", { name: "Data connection", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Verify current key · 1 credit" }).click();
  await dialog.getByText("Basic", { exact: true }).waitFor();
  assert.equal(accountReads.at(-1), false, "Verification performs a fresh plan lookup on request");
  await dialog.getByRole("button", { name: "Close dialog" }).click();
  await dataset.press("Enter");
  await datasetList.waitFor();
  await datasetList.getByRole("group", { name: "Company fundamentals", exact: true }).waitFor();
  const dailyOption = datasetList.getByRole("group", { name: "Prices and rates", exact: true })
    .getByRole("option", { name: "Daily prices", exact: true });
  const overviewOption = datasetList.getByRole("option", { name: "Market overview", exact: true });
  assert.equal(await overviewOption.getAttribute("aria-selected"), "true");
  await dataset.press("End");
  assert.equal(await dataset.getAttribute("aria-activedescendant"),
    await datasetList.getByRole("option", { name: "Company filings", exact: true }).getAttribute("id"));
  await dataset.press("Home");
  await dataset.press("ArrowDown");
  assert.equal(await dataset.getAttribute("aria-activedescendant"), await dailyOption.getAttribute("id"));
  await dataset.press("Escape");
  await datasetList.waitFor({ state: "hidden" });
  assert.equal(await dataset.textContent(), "Market overview");
  assert.ok(await dataset.evaluate(node => node === document.activeElement));
  await dataset.press("Enter");
  await dataset.press("ArrowDown");
  await dataset.press("Enter");
  assert.equal(await dataset.textContent(), "Daily prices");
  await page.getByRole("button", { name: "MSFT", exact: true }).press("Enter");
  assert.equal(await marketSymbol.inputValue(), "MSFT@XNAS");
  await resultSheet.getByText("1 credit", { exact: true }).waitFor();
  assert.equal(requests.length, 4);
  await resultSheet.getByRole("button", { name: "Load data" }).click();
  const table = resultSheet.getByRole("table", { name: "Daily prices" });
  await table.getByRole("cell", { name: "264.56", exact: true }).waitFor();
  assert.equal(await table.getByRole("row").count(), 3);
  await table.getByRole("cell", { name: "Bullish marubozu", exact: true }).waitFor();
  await table.getByRole("cell", { name: "Unconfirmed", exact: true }).waitFor();
  assert.equal(await table.getByRole("cell", { name: "264.56", exact: true }).getAttribute("data-move"), "up");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  assert.deepEqual(requests.at(-1), { route: "/time_series", params: {
    symbol: "MSFT", mic_code: "XNAS", interval: "1day", outputsize: "30",
  } });
  await asset.tap();
  const assetList = page.getByRole("listbox", { name: "Asset class", exact: true });
  await assetList.getByRole("option", { name: "ETFs", exact: true }).tap();
  assert.equal(await asset.textContent(), "ETFs");
  assert.equal(await dataset.textContent(), "Market overview");
  await page.getByRole("button", { name: "Switch to light theme", exact: true }).click();
  await dataset.tap();
  const fundGroup = datasetList.getByRole("group", { name: "Fund research", exact: true });
  await fundGroup.waitFor();
  assert.equal(await datasetList.getByRole("option", { name: "Income statement", exact: true }).count(), 0);
  const popupBounds = await datasetList.boundingBox();
  assert.ok(popupBounds.x >= 0 && popupBounds.y >= 0 && popupBounds.x + popupBounds.width <= 320);
  await fundGroup.getByRole("option", { name: "ETF holdings", exact: true }).tap();
  await datasetList.waitFor({ state: "hidden" });
  await resultSheet.getByText("200 credits", { exact: true }).waitFor();
  assert.ok(await resultSheet.getByText("Ultra / Enterprise", { exact: true }).isVisible());
  assert.ok(await resultSheet.getByRole("button", { name: "Load data" }).isHidden());
  assert.equal(requests.length, 5);
  await page.getByRole("button", { name: "Switch to dark theme", exact: true }).click();

  await page.getByRole("button", { name: "Data connection", exact: true }).click();
  await dialog.getByLabel("Replace the server-side key").fill(fixtureConnectionValue);
  assert.deepEqual(keys, []);
  await dialog.getByRole("button", { name: "Verify and save · 1 credit" }).click();
  await dialog.getByText("1000 credits", { exact: true }).waitFor();
  assert.deepEqual(keys, [{ key: fixtureConnectionValue }]);
  await dialog.getByRole("button", { name: "Close dialog" }).click();
  await resultSheet.getByLabel("Country").fill("United States");
  await resultSheet.getByRole("button", { name: "Load data" }).click();
  await resultSheet.getByText("31 Jan 2026", { exact: true }).waitFor();
  assert.deepEqual(requests.at(-1), { route: "/etfs/world/composition", params: { symbol: "SPY", country: "United States" } });

  await page.getByRole("button", { name: "API explorer", exact: true }).click();
  await dialog.getByLabel("Find an endpoint").fill("vwap");
  await dialog.getByRole("heading", { name: "Volume weighted average price", exact: false }).waitFor();
  assert.match(await dialog.getByRole("combobox", { name: "Endpoint", exact: true }).textContent(), /vwap/);
  await dialog.getByLabel("Find an endpoint").fill("/earnings_calendar");
  await dialog.getByText("No matching endpoints.", { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "WebSocket", exact: true }).click();
  await dialog.getByRole("heading", { name: "Price stream", exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Close dialog" }).click();
  assert.equal(requests.length, 6, "Browsing routes and connection settings does not load data");
  await page.goto(origin + "/data.html?symbol=AAPL&route=%2Fearnings_calendar");
  await resultSheet.getByText("This dataset is unavailable.", { exact: true }).waitFor();
  assert.ok(await resultSheet.getByRole("button", { name: "Load data" }).isHidden());
  assert.equal(await dataset.textContent(), "Choose a dataset");
  await dataset.press("Home");
  assert.equal(await dataset.getAttribute("aria-activedescendant"), await overviewOption.getAttribute("id"));
  await dataset.press("Enter");
  assert.equal(await dataset.textContent(), "Market overview");
  assert.ok(await resultSheet.getByRole("button", { name: "Load data" }).isVisible());
  assert.equal(requests.length, 6, "A retired dataset link opens a recoverable picker without a request");

  await page.goto(origin + "/data.html?symbol=AUD%2FUSD&market=forex&route=%2Fquote");
  await page.getByRole("button", { name: "Load data" }).click();
  await page.getByText("0.65875 USD", { exact: true }).waitFor();
  assert.equal(await page.locator(".dataQuote [data-move]").innerText(), "-0.47%");
  assert.equal(await page.locator(".dataQuote [data-move]").getAttribute("data-move"), "down");
  assert.ok(await page.getByText("0.66186", { exact: true }).isVisible());

  const workspace = page.getByRole("navigation", { name: "Workspace", exact: true });
  const widths = [320, 560, 768, 1280];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 800 });
    for (const theme of ["light", "dark"]) {
      if (new URL(page.url()).pathname !== "/data.html") await workspace.getByRole("link", { name: "Data tools", exact: true }).click();
      await page.getByRole("button", { name: "Switch to " + theme + " theme", exact: true }).click();
      const baseline = await headerGeometry(page, width, "Data tools", theme);
      for (const [name, path] of workspaces) {
        await workspace.getByRole("link", { name, exact: true }).click();
        assert.equal(new URL(page.url()).pathname, path);
        assert.deepEqual(await headerGeometry(page, width, name, theme), baseline);
        if (width === 560 && name === "Charts") {
          const dock = page.locator(".deskGrid.hasChartDock");
          if (!(await dock.count())) await page.getByRole("button", { name: /Twelve Analyst/ }).click();
          await dock.waitFor();
          assert.deepEqual(await headerGeometry(page, width, name, theme), baseline);
        }
      }
    }
  }

  await verifyHostedProviderRecovery();
  await verifyAgentReference();

  const focusLayouts = [];
  for (const [width, height] of [[320, 568], [568, 320], [1366, 768]])
    for (const theme of ["light", "dark"])
      focusLayouts.push(await verifyFocusedChart(page, width, height, theme));
  await verifyFocusEscapePriority(page);
  assert.deepEqual(errors, []);
  assert.deepEqual(upstream, []);
  console.log(`${browser.browserType().name()} passed. Market and dataset picker, instrument shortcut, daily price table, disclosure, pagination, access and cost, connection, API explorer, retry and cross-page navigation in both themes at ${widths.join(", ")}px. Zero upstream requests.`);
  console.log("Focused chart layout (% of viewport height): " + JSON.stringify(focusLayouts));
} finally {
  await browser.close();
}
