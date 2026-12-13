// The browser receives verified local metadata while a recorded provider catalog is held back.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname } from "node:path";
import { performance } from "node:perf_hooks";
import { instrumentArtwork } from "../public/instrument-art.js";

const { chromium, webkit } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || "playwright");
const useWebKit = process.env.QA_BROWSER === "webkit";
const browser = useWebKit ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
const context = await browser.newContext({ viewport: { width: 390, height: 760 }, serviceWorkers: "block" });
context.setDefaultTimeout(5000);
const assets = new URL("../public/", import.meta.url);
const archive = JSON.parse(await readFile(new URL("pair-directory.json", assets)));
const origins = new Set(["http://127.0.0.1:4195"]);
const outside = [], errors = [], requests = [];
const mimes = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const quotes = [
  { symbol: "AAVE/USD", currency_base: "Aave", currency_quote: "US Dollar", available_exchanges: ["Binance", "Gate.io"] },
  { symbol: "ETH/USD", currency_base: "Ethereum", currency_quote: "US Dollar", available_exchanges: ["Coinbase Pro", "Kraken"] },
];
let releaseDirectory;
const providerDirectory = new Promise((resolve) => { releaseDirectory = resolve; });
let releaseLookup;
const providerLookup = new Promise((resolve) => { releaseLookup = resolve; });
context.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)));
await context.route("**/*", async (route) => {
  const req = route.request();
  const url = new URL(req.url());
  if (!origins.has(url.origin)) { outside.push(url.origin); return route.abort(); }
  const path = url.pathname;
  if (path === "/api/run") {
    const request = req.postDataJSON();
    requests.push(request);
    if (request.route === "/cryptocurrencies") {
      await providerDirectory;
      return route.fulfill({ json: { result: { data: quotes } } });
    }
    if (request.route === "/symbol_search") {
      await providerLookup;
      return route.fulfill({ json: { result: { data: [
        { symbol: "PROMPT", instrument_name: "Provider-only Listing", instrument_type: "Common Stock", mic_code: "XNYS", exchange: "NYSE" },
      ] } } });
    }
    return route.fulfill({ status: 500, json: { error: "Unexpected dataset" } });
  }
  if (["/api/v1/feed", "/api/v1/connect"].includes(path)) return route.fulfill({ json: { managed: false } });
  if (path === "/api/v1/indicators") return route.fulfill({ json: [] });
  if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
  try {
    const file = new URL(path === "/" ? "index.html" : path.slice(1), assets);
    assert.ok(file.href.startsWith(assets.href));
    return route.fulfill({ body: await readFile(file), contentType: mimes[extname(file.pathname)] || "application/octet-stream" });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return route.fulfill({ status: 404 });
  }
});

function verifiedArtwork(rows, kind) {
  return rows.filter(([ticker, baseName, quote]) => instrumentArtwork({ id: ticker, ticker, baseName,
    name: baseName + " / " + quote, type: kind }).parts.every(({ url }) => url)).length;
}

try {
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.pickerFrames = [];
    addEventListener("click", event => {
      if (!event.isTrusted || !event.target.closest("#findMarket")) return;
      const start = event.timeStamp;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const input = document.querySelector(".instrumentFinder input[type=search]");
        if (input === document.activeElement && document.querySelector("#symbolResults [data-pick]")?.getClientRects().length)
          window.pickerFrames.push(performance.now() - start);
      }));
    }, { capture: true });
    if (!window.Cache) return;
    const put = Cache.prototype.put;
    Cache.prototype.put = function (...args) {
      return new Promise((resolve) => { window.allowCacheWrite = resolve; }).then(() => put.apply(this, args));
    };
  });
  await page.goto([...origins][0]);
  const finder = page.locator(".instrumentFinder"), input = finder.getByRole("searchbox");
  const open = () => page.locator("#findMarket").click();
  const close = async () => {
    await page.getByRole("button", { name: "Close dialog", exact: true }).click();
    await finder.waitFor({ state: "hidden" });
  };
  const row = (ticker) => finder.locator(".listingName b").getByText(ticker, { exact: true });
  await open();
  await page.waitForFunction(() => window.pickerFrames.length === 1);
  const firstOpenFrameMs = await page.evaluate(() => Math.round(window.pickerFrames[0]));
  const localStart = performance.now();
  await input.fill("AAVEUSD");
  await row("AAVE/USD").waitFor();
  const firstPairMs = Math.round(performance.now() - localStart);
  assert.equal(requests.length, 0, "Typing in All only uses local data");
  await input.fill("EURJPY");
  await row("EUR/JPY").waitFor();
  assert.match(await finder.locator(".listingName").textContent(), /Euro \/ Japanese Yen/);
  await input.fill("CORE/USD");
  assert.equal(await row("CORE/USD").count(), 2, "Same-ticker coins retain their known exchange and identity");
  const matches = finder.locator(".listing").filter({ has: page.getByText("CORE/USD", { exact: true }) });
  assert.deepEqual((await matches.locator(".listingVenue strong").allTextContents()).sort(), ["Bybit", "Gate.io"]);
  await matches.getByText("Gate.io · cVault.finance", { exact: true }).waitFor();
  await input.fill("AAVEUSD");
  const directoryStart = performance.now();
  const directoryRequest = page.waitForRequest((req) => req.url().endsWith("/api/run") && req.postDataJSON().route === "/cryptocurrencies");
  await finder.getByRole("button", { name: "Crypto", exact: true }).click();
  await row("AAVE/USD").waitFor();
  await directoryRequest;
  await close();
  await open();
  await finder.getByRole("button", { name: "Crypto", exact: true }).click();
  await input.fill("AAVEUSD");
  await row("AAVE/USD").waitFor();
  await input.press("ArrowDown");
  assert.equal(requests.filter(({ route }) => route === "/cryptocurrencies").length, 1, "Reopening shares the in-flight directory request");
  releaseDirectory();
  const providerMs = Math.round(performance.now() - directoryStart);
  const persistentCache = await page.evaluate(() => Boolean(window.Cache));
  if (persistentCache) {
    await page.waitForFunction(() => typeof window.allowCacheWrite === "function");
    assert.equal(await finder.locator("[data-pick]").first().evaluate((el) => el === document.activeElement), true);
    await page.evaluate(() => window.allowCacheWrite());
  }
  await input.fill("KRAKEN:ETHUSD");
  await finder.getByText("Kraken · Ethereum", { exact: true }).waitFor();
  const warmStart = performance.now();
  await close();
  await open();
  await finder.getByRole("button", { name: "Crypto", exact: true }).click();
  await input.fill("KRAKEN:ETHUSD");
  await finder.getByText("Kraken · Ethereum", { exact: true }).waitFor();
  const warmReopenMs = Math.round(performance.now() - warmStart);
  assert.equal(requests.length, 1);

  await finder.getByRole("button", { name: "All markets", exact: true }).click();
  await input.fill("PROMP");
  await input.fill("PROMPT");
  assert.equal(requests.length, 1);
  const lookupRequest = page.waitForRequest((req) => req.url().endsWith("/api/run") && req.postDataJSON().route === "/symbol_search");
  await input.press("Enter");
  await lookupRequest;
  assert.equal(await page.locator("#runSearch").isDisabled(), true);
  releaseLookup();
  await row("PROMPT").waitFor();
  await input.fill("");
  await input.fill("nyse:prompt");
  await row("PROMPT").waitFor();
  assert.deepEqual(requests.map(({ route, params }) => [route, params.symbol]), [["/cryptocurrencies", undefined], ["/symbol_search", "PROMPT"]]);
  if (persistentCache) {
    await page.waitForFunction(async () => Boolean(await caches.match(new URL("/__symbols/cryptocurrencies", location.origin))));
    await page.reload();
    await open();
    await finder.getByRole("button", { name: "Crypto", exact: true }).click();
    await finder.getByRole("status").getByText("2 symbols", { exact: true }).waitFor();
    assert.equal(requests.length, 2, "A navigation reuses the 24-hour complete directory cache");
  }
  await close();
  const startCount = await page.evaluate(() => window.pickerFrames.length);
  for (let i = 0; i < 12; i++) {
    await open();
    await page.waitForFunction(n => window.pickerFrames.length > n, startCount + i);
    await close();
  }
  const sorted = await page.evaluate(n => window.pickerFrames.slice(n).sort((a,b) => a-b),startCount);
  const reopenFrameMs = { n: sorted.length, median: Math.round((sorted[5] + sorted[6]) / 2), p95: Math.round(sorted[11]) };
  assert.deepEqual(outside, []);
  assert.deepEqual(errors, []);
  assert.equal(verifiedArtwork(archive.data.Crypto, "Crypto"), 842);
  assert.equal(verifiedArtwork(archive.data.Forex, "Forex"), 1312);
  console.log(JSON.stringify({ browser: browser.browserType().name(), firstOpenFrameMs, reopenFrameMs, firstPairMs, heldProviderMs: providerMs, warmReopenMs,
    archive: archive.capturedAt, pairs: { crypto: archive.data.Crypto.length, forex: archive.data.Forex.length },
    bundledArtwork: { crypto: 842, forexBothFlags: 1312 }, billedRouteFixtureCalls: requests.length, upstreamRequests: outside.length }));
} finally {
  releaseDirectory();
  releaseLookup();
  await browser.close();
}
