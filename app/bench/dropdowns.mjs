// Browser regression for the dropdowns on both pages. All API data is local.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname } from "node:path";

const require = createRequire(import.meta.url);
const { chromium, webkit } = require(process.env.PLAYWRIGHT_PATH || "playwright");
const root = new URL("../public/", import.meta.url);
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".ttf": "font/ttf" };
const origin = "http://127.0.0.1:4198";
const routes = [
  ["/price", "Last price"], ["/quote", "Quote"], ["/stocks", "Stocks"],
].map(([route, title]) => ({
  route, title, method: "GET", section: "Market data", plan: "basic",
  description: title, cost: 1, source: "https://twelvedata.com/docs",
  requiredAny: [], params: [],
}));
const indicators = [{
  route: "/ema", title: "EMA", description: "Exponential moving average",
  group: "Moving averages", plan: "basic", cost: 1, available: true,
  params: [
    { name: "series_type", schema: { enum: ["close", "open", "high"] } },
    { name: "include_signal", schema: { type: "boolean", default: true } },
  ],
}];
const fixtures = {
  "/api/account": { plan: "basic" },
  "/api/catalog": routes,
  "/api/v1/connect": { ok: true },
  "/api/v1/feed": { managed: false },
  "/api/v1/indicators": indicators,
  "/api/v1/sessions": { minute: [] },
  "/api/v1/workspace": { ok: true },
  "/api/run": { result: { data: [] } },
};

const browser = process.env.QA_BROWSER === "webkit"
  ? await webkit.launch()
  : await chromium.launch({ channel: "chrome" });
const context = await browser.newContext({
  viewport: { width: 1100, height: 760 }, hasTouch: true, serviceWorkers: "block",
});
context.setDefaultTimeout(5000);
const outside = [], errors = [], submissions = [];
const moverCalls = [];
let cryptoRankingAttempts = 0;
const dailyMovers = {
  gainers: [
    { symbol: "ALPHA", name: "Alpha North", exchange: "NASDAQ", mic_code: "XNAS", percent_change: 11.7, volume: 100 },
    { symbol: "ALPHA", name: "Alpha Central", exchange: "NYSE", mic_code: "XNYS", percent_change: "4.6", volume: "2000" },
    { symbol: "MISSING", name: "Missing Volume", exchange: "NASDAQ", percent_change: 5, volume: null },
    { symbol: "WRONG", percent_change: -10, volume: 80000 },
  ],
  losers: [
    { symbol: "DOWN", name: "Down Company", exchange: "NASDAQ", percent_change: -0.6, volume: 9000 },
    { symbol: "FALL", name: "Fall Company", exchange: "NYSE", percent_change: -28, volume: 150 },
    { symbol: "UNKNOWN", exchange: "NYSE", percent_change: "", volume: 80000 },
  ],
};
context.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)));
await context.route("**/*", async (route) => {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin !== origin) {
    outside.push(url.href);
    return route.abort();
  }
  if (url.pathname === "/api/v1/indicator") {
    submissions.push(request.postDataJSON());
    return route.fulfill({ status: 400, json: { error: "Recorded provider response" } });
  }
  if (url.pathname === "/api/run") {
    const body = request.postDataJSON();
    if (body.route === "/market_movers/{market}") {
      const { market, direction } = body.params;
      moverCalls.push(body.params);
      if (market === "crypto") {
        if (!cryptoRankingAttempts++)
          return route.fulfill({ status: 403, json: { error: "Internal error." } });
        return route.fulfill({ json: { result: { values: [
          { symbol: "BTC/USD", name: "Bitcoin", exchange: "Coinbase", mic_code: "XCBX", percent_change: 3.5 },
          { symbol: "BTC/USD", name: "Bitcoin", exchange: "FOREX", mic_code: "XXXX", percent_change: 1.5 },
        ] } } });
      }
      if (market === "forex") {
        return route.fulfill({ json: { result: { values: [
          { symbol: "eur/usd", name: "Euro / US Dollar", exchange: "FOREX", mic_code: "XXXX", percent_change: 3.5 },
          { symbol: "EUR/USD", name: "Euro / US Dollar", exchange: "FX Match", percent_change: 2.1 },
        ] } } });
      }
      return route.fulfill({ json: { result: { values: dailyMovers[direction] } } });
    }
  }
  if (url.pathname.startsWith("/api/"))
    return fixtures[url.pathname]
      ? route.fulfill({ json: fixtures[url.pathname] })
      : route.fulfill({ status: 404, json: { error: "Unavailable in this fixture" } });
  const path = url.pathname === "/" ? "/index.html" : url.pathname;
  const file = new URL(path.slice(1), root);
  assert.ok(file.href.startsWith(root.href));
  try {
    return route.fulfill({ body: await readFile(file), contentType: mime[extname(path)] || "application/octet-stream" });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return route.fulfill({ status: 404 });
  }
});

async function noNativeControls(page) {
  const visible = await page.locator("select,datalist").evaluateAll(
    (fields) => fields.filter((field) => field.getClientRects().length)
      .map((field) => field.id || field.name),
  );
  assert.deepEqual(visible, []);
}
async function focused(locator) {
  return locator.evaluate((element) => element === document.activeElement);
}
async function activeChoice(trigger) {
  return trigger.evaluate((button) =>
    document.getElementById(button.getAttribute("aria-activedescendant"))?.textContent
  );
}

try {
  const page = await context.newPage();
  const list = page.getByRole("listbox");
  const option = (name) => list.getByRole("option", { name, exact: true });
  const combo = (name) => page.getByRole("combobox", { name, exact: true });
  const escape = () => page.keyboard.press("Escape");

  await page.goto(origin);
  await page.locator("#chartSettings").click();
  const preferences = page.locator("#chartPreferences");
  const timeZone = combo("Chart timezone");
  assert.ok(await focused(timeZone));
  await noNativeControls(page);
  await timeZone.press("ArrowDown");
  assert.equal(await activeChoice(timeZone), "Dubai");
  await timeZone.press("End");
  assert.equal(await activeChoice(timeZone), "UTC");
  await timeZone.press("n");
  assert.equal(await activeChoice(timeZone), "New York");
  await timeZone.press("Enter");
  assert.equal(await page.locator("#zone").inputValue(), "America/New_York");
  assert.ok(await focused(timeZone));
  await timeZone.press("Space");
  await option("New York").waitFor();
  await escape();
  await list.waitFor({ state: "hidden" });
  assert.ok(await preferences.isVisible());
  await timeZone.press("ArrowDown");
  await page.keyboard.press("Tab");
  await list.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => document.activeElement.id), "timeMode-choice");
  await combo("Time axis spacing").click();
  await option("Elapsed time").click();
  assert.equal(await page.locator("#timeMode").inputValue(), "elapsed");
  await combo("Shade a session on the chart").click();
  await option("Tokyo").click();
  assert.equal(await page.locator("#sessionShade").inputValue(), "Tokyo");
  await escape();
  await preferences.waitFor({ state: "hidden" });
  assert.ok(await focused(page.locator("#chartSettings")));

  await page.locator("#indicatorBtn").click();
  await page.getByRole("button", { name: "EMA settings", exact: true }).click();
  await page.getByRole("button", { name: "Provider parameters", exact: true }).click();
  const study = page.locator("#studyPanel");
  await combo("series type").click();
  await option("high").click();
  await combo("include signal").click();
  await option("false").waitFor();
  await escape();
  assert.ok(await study.isVisible());
  assert.ok(await focused(combo("include signal")));
  await combo("include signal").click();
  await option("false").click();
  await page.getByRole("button", { name: "Load on chart", exact: true }).click();
  await page.getByText("Recorded provider response", { exact: true }).waitFor();
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0].params.series_type, "high");
  assert.equal(submissions[0].params.include_signal, "false");
  await page.locator("#editStudy").evaluate((form) => form.reset());
  assert.equal(await combo("series type").innerText(), "close");
  assert.equal(await combo("include signal").innerText(), "true");
  await noNativeControls(page);
  await escape();
  await study.waitFor({ state: "hidden" });

  const finder = page.locator("#drawer");
  const exchange = combo("Exchange filter");
  await page.locator("#findMarket").click();
  assert.equal(await exchange.innerText(), "All exchanges");
  await exchange.press("End");
  assert.equal(await activeChoice(exchange), "NYSE Arca");
  await exchange.press("Enter");
  assert.equal(await page.locator("#symbolVenue").inputValue(), "NYSE Arca");
  assert.equal(await page.locator("[data-pick]").count(), 1);
  await combo("More markets").click();
  await option("Funds").click();
  assert.equal(await combo("More markets").innerText(), "Funds");
  assert.ok(await focused(page.locator("#symbolQuery")));
  assert.ok(await exchange.isHidden());
  await noNativeControls(page);
  await escape();
  await finder.waitFor({ state: "hidden" });

  const rankFilters = finder.getByRole("group", { name: "Market rankings" });
  const rankButton = (name) => rankFilters.getByRole("button", { name, exact: true });
  const rankingsStatus = finder.getByRole("status");
  const tickerList = () => finder.locator(".listingName b").allTextContents();
  const finderQuery = finder.getByRole("searchbox");
  await page.locator("#findMarket").click();
  const searchAll = finder.getByRole("button", { name: "Search the full catalog" });
  assert.ok(await searchAll.isHidden());
  await finderQuery.fill("ALPHA");
  assert.ok(await focused(finderQuery));
  assert.ok(await searchAll.isVisible());
  assert.equal(await finder.getByRole("group", { name: "Symbol results", exact: true }).count(), 1);
  assert.equal(moverCalls.length, 0);
  assert.equal(await rankFilters.getByRole("button").count(), 4);
  await rankButton("Gainers").press("Enter");
  await rankingsStatus.getByText("US stocks · Change from previous close").waitFor();
  assert.deepEqual(await tickerList(), ["ALPHA", "ALPHA"]);
  assert.deepEqual(await finder.locator(".listingVenue strong").allTextContents(), ["NASDAQ", "NYSE"]);
  assert.deepEqual(await finder.locator(".listingMetric strong").allTextContents(), ["+11.7%", "+4.6%"]);
  await finderQuery.fill("");
  assert.deepEqual(await tickerList(), ["ALPHA", "MISSING", "ALPHA"]);
  assert.deepEqual(moverCalls, [{ market: "stocks", direction: "gainers", outputsize: 30, country: "USA" }]);
  await rankButton("Losers").click();
  await finder.getByText("−28%", { exact: true }).or(finder.getByText("-28%", { exact: true })).waitFor();
  assert.deepEqual(await tickerList(), ["FALL", "DOWN"]);
  await rankButton("Volume").click();
  await rankingsStatus.getByText("US stocks · Volume among top gainers and losers").waitFor();
  assert.deepEqual(await tickerList(), ["DOWN", "ALPHA", "FALL", "ALPHA"]);
  assert.deepEqual(await finder.locator(".listingMetric strong").allTextContents(), ["9,000", "2,000", "150", "100"]);
  await exchange.click();
  await option("NYSE").click();
  assert.deepEqual(await tickerList(), ["ALPHA", "FALL"]);
  assert.equal(moverCalls.length, 2);
  await finder.locator(".starSymbol").first().click();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("td-saved-symbols")));
  assert.ok(saved.some((row) => row.id === "ALPHA@XNYS" && !row.mover));
  await finder.locator(".starSymbol").first().click();
  await escape();
  await finder.waitFor({ state: "hidden" });

  await page.setViewportSize({ width: 320, height: 570 });
  const sheet = page.locator("#toolSheet");
  if (await sheet.isVisible()) await escape();
  await sheet.waitFor({ state: "hidden" });
  await page.locator("#findMarket").tap();
  await rankButton("Gainers").tap();
  await rankingsStatus.getByText("US stocks · Change from previous close").waitFor();
  const bounds = await rankFilters.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 320);
  const volumePosition = await rankButton("Volume").boundingBox();
  const gainerPosition = await rankButton("Gainers").boundingBox();
  assert.equal(volumePosition.y, gainerPosition.y);
  assert.ok(await finder.getByText("NASDAQ · Alpha North", { exact: true }).isVisible());
  assert.equal(await rankButton("Gainers").getAttribute("aria-pressed"), "true");
  assert.equal(moverCalls.length, 2);
  const theme = await page.locator("html").getAttribute("data-theme");
  for (const name of ["dark", "light"]) {
    const chipColors = await rankFilters.evaluate((group, name) => {
      document.documentElement.dataset.theme = name;
      return Array.from(group.querySelectorAll("button")).slice(1)
        .map((button) => getComputedStyle(button).backgroundColor);
    }, name);
    assert.equal(new Set(chipColors).size, 3);
    assert.ok(chipColors.every((color) => color !== "rgba(0, 0, 0, 0)"));
    if (process.env.FINDER_TEST_SCREENSHOT) {
      const extension = extname(process.env.FINDER_TEST_SCREENSHOT);
      const path = process.env.FINDER_TEST_SCREENSHOT.replace(extension, "-" + name + extension);
      await page.screenshot({ path });
    }
  }
  await page.locator("html").evaluate((element, value) => element.dataset.theme = value, theme);
  await finder.getByRole("button", { name: "Crypto", exact: true }).tap();
  assert.ok(await rankButton("Volume").isDisabled());
  assert.equal(await rankButton("All").getAttribute("aria-pressed"), "true");
  await rankButton("Gainers").tap();
  await rankingsStatus.getByText("This data is unavailable with the current access.").waitFor();
  assert.equal((await tickerList()).length, 0);
  await finder.getByRole("button", { name: "Try again", exact: true }).tap();
  await rankingsStatus.getByText("Crypto pairs · Change from previous close").waitFor();
  assert.deepEqual(await tickerList(), ["BTC/USD", "BTC/USD"]);
  assert.deepEqual(moverCalls.slice(2), Array(2).fill({ market: "crypto", direction: "gainers", outputsize: 30 }));
  async function openRankedInstrument(row, symbol) {
    const opening = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return url.pathname === "/api/v1/connect" && url.searchParams.get("symbol") === symbol;
    });
    await row.tap();
    await opening;
    await finder.waitFor({ state: "hidden" });
  }
  const rankedRows = finder.locator("[data-pick]");
  await openRankedInstrument(rankedRows.filter({ hasText: "Coinbase · Bitcoin" }), "BTC/USD:Coinbase");
  await page.locator("#findMarket").tap();
  await finder.getByRole("button", { name: "Forex", exact: true }).tap();
  await rankButton("Gainers").tap();
  await rankingsStatus.getByText("Forex pairs · Change from previous close").waitFor();
  assert.deepEqual(await tickerList(), ["EUR/USD", "EUR/USD"]);
  assert.deepEqual(moverCalls.at(-1), { market: "forex", direction: "gainers", outputsize: 30 });
  await openRankedInstrument(rankedRows.filter({ hasText: "FX Match · Euro / US Dollar" }), "EUR/USD:FX Match");
  await page.locator("#findMarket").tap();
  await finder.getByRole("button", { name: "Forex", exact: true }).tap();
  await rankButton("Gainers").tap();
  await rankingsStatus.getByText("Forex pairs · Change from previous close").waitFor();
  await openRankedInstrument(rankedRows.first(), "EUR/USD");
  await finder.waitFor({ state: "hidden" });

  await page.setViewportSize({ width: 320, height: 360 });
  if (await sheet.isHidden()) await page.locator("#askQuick").tap();
  const starters = sheet.getByRole("list", { name: "Suggested chart questions" });
  const position = await starters.boundingBox();
  assert.ok(position.x >= 0 && position.x + position.width <= 320);
  assert.ok(position.y >= 0 && position.y + position.height <= 360);
  await starters.getByRole("button", { name: "Compare this chart with 1h" }).tap();
  assert.ok(await focused(sheet.locator("#question")));
  assert.equal(await sheet.locator("#question").inputValue(), "Compare this chart with 1h");
  assert.equal(await sheet.getByRole("combobox").count(), 0);
  await noNativeControls(page);
  await escape();
  await sheet.waitFor({ state: "hidden" });

  await page.setViewportSize({ width: 390, height: 660 });
  await page.goto(origin + "/data.html");
  await page.locator("summary").getByText("Developer tools", { exact: true }).click();
  await page.locator("#explorer").click();
  const endpoint = combo("Endpoint");
  const search = page.locator("#routeSearch");
  await endpoint.tap();
  await option("GET /quote").tap();
  assert.equal(await page.locator("#routes").inputValue(), "/quote");
  await search.fill("missing");
  assert.ok(await endpoint.isDisabled());
  await search.fill("stocks");
  assert.equal(await endpoint.innerText(), "GET /stocks");
  await endpoint.tap();
  await option("GET /stocks").waitFor();
  await escape();
  assert.ok(await finder.isVisible());
  assert.ok(await focused(endpoint));
  await noNativeControls(page);
  await escape();
  await finder.waitFor({ state: "hidden" });
  const directExplorer = await context.newPage();
  await directExplorer.goto(origin + "/data.html#explorer");
  await directExplorer.getByRole("combobox", { name: "Endpoint", exact: true }).waitFor();
  assert.ok(await directExplorer.locator("#drawer").isVisible());
  await directExplorer.close();

  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
  console.log(JSON.stringify({ browser: browser.version(), groups: ["chart settings", "provider form", "instrument finder", "mobile prompt starters", "API explorer"], upstreamRequests: outside.length }));
} finally {
  await browser.close();
}
