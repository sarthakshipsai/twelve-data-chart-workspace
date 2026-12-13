// Exercise the chart and ledger with deterministic minute and daily fixtures.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile, mkdir } from "node:fs/promises";
import { extname, join } from "node:path";
import { evaluateStrategy, runStrategy } from "../strategy-service.mjs";
import { historicalExamples, strategies } from "../public/strategy-catalog.js";
import { planFromPrompt } from "../public/strategy-intent.js";
import { candlePattern, candleShape, isNamedCandleShape } from "../public/candle-shape.js";
import { priceFormatter } from "../public/price-format.js";
import { aggregate } from "../chart-service.mjs";

const { chromium, webkit } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || "playwright");
const root = new URL("../public/", import.meta.url);
const origin = "http://127.0.0.1:4188";
const { candles:exampleCandles } = JSON.parse(await readFile(new URL("examples/example-minute.json",root)));
const fixture = { candles:exampleCandles.map((bar, index) => {
  // The public embed sample is mostly upward. Force complete channel
  // entries and exits while preserving minute timestamps and candle shapes.
  const phase = index % 48;
  const shift = phase === 8 ? 6 : phase === 28 ? -6 : 0;
  return { ...bar, open:bar.open + shift, high:bar.high + shift, low:bar.low + shift, close:bar.close + shift };
}) };
const plan = { mode:"backtest", strategy:"channel", symbols:["BTC/USD", "ETH/USD", "SOL/USD", "QAONLY@XNYS"],
  interval:1, bars:250, feeBps:5, slippageBps:2.5 };
async function fixtureRun(plan, source, listings = {}) {
  return runStrategy(plan, {
    getKey:()=>"offline-fixture", getPlan:()=>({plan:"basic"}), reserve:()=>{},
    query:(_key, endpoint, params) => {
      assert.equal(endpoint, "time_series");
      assert.ok(plan.symbols.includes(params.symbol));
      return { meta:{currency:"USD", exchange_timezone:"UTC", ...listings[params.symbol]}, values:source.slice(-Number(params.outputsize)).reverse()
        .map(({ time, ...ohlc }) => ({ ...ohlc, datetime:new Date(time * 1000).toISOString().slice(0, 19).replace("T", " ") })) };
    },
  }, (source.at(-1).time + plan.interval * 60) * 1000);
}
const {rows:[row]} = await fixtureRun({ ...plan, symbols:["BTC/USD"] }, fixture.candles);
const formatPrice = priceFormatter({symbol:"BTC/USD"});
const rawPrices = ({time, open, high, low, close}) => ({time, open, high, low, close});
assert.deepEqual(row.series.map(rawPrices), fixture.candles.slice(-plan.bars).map(rawPrices));
assert.ok(row.series.every(({complete}) => complete));
const run = { id:"11111111-1111-4111-8111-111111111111", source:"Twelve Data", plan, rule:strategies.channel,
  asOf:row.to+60, rows:[row, { ...row, symbol:"ETH/USD" },
    { symbol:"SOL/USD", error:"Unexpected trace GET /time_series?unsupported=provider-diagnostic" },
    { ...row, symbol:"QAONLY@XNYS", exchange:"NYSE" }],
  queries:[{ symbol:row.symbol, params:{ outputsize:"500" } }],
};
assert.ok(row.trades.length > 1);
const mime = { ".js":"text/javascript",".css":"text/css",".svg":"image/svg+xml",".woff2":"font/woff2",
  ".ttf":"font/ttf", ".webp":"image/webp", ".png":"image/png" };
const browser = process.env.QA_BROWSER === "webkit" ? await webkit.launch() : await chromium.launch({channel:"chrome"});
const officialLogo = "https://api.twelvedata.com/logo/fixture.example";
const logoRequests = [], errors = [], unexpected = [];
const liveCandles = aggregate(fixture.candles, 5, fixture.candles.at(-1).time + 300);
const livePlan = { ...plan, symbols:["BTC/USD"], interval:5, bars:50 };
const liveRow = { symbol:"BTC/USD", currency:"USD", ...evaluateStrategy(liveCandles, livePlan) };
const observedCandles = liveCandles.map(({complete, ...bar}, index) => index === liveCandles.length - 2 ? bar :
  { ...bar, complete: index === liveCandles.length - 1 ? false : complete });
const observedLast = observedCandles.at(-1);
const closedFixture = fixture.candles.map(bar => ({ ...bar, complete:true }));
const earlyPatternIndex = closedFixture.findIndex((_, index) => index > 30 && index < closedFixture.length - 2 && candlePattern(closedFixture, index, 1));
assert.ok(earlyPatternIndex > 30);
const earlyPattern = candlePattern(closedFixture, earlyPatternIndex, 1);
const earlyShape = candleShape(closedFixture, earlyPatternIndex, false, 1);
const screenRun = await fixtureRun({ ...plan, mode:"screen", bars:3, symbols:["BTC/USD"] }, fixture.candles.slice(0, earlyPatternIndex + 3));
assert.equal(screenRun.rows[0].series[0].time, earlyPattern.to);
const screenPlan = { ...screenRun.plan, bars:30 };
const trigger = row.series.find((point, index) => point.signal && row.series[index + 1] && !row.series[index + 1].signal);
assert.ok(trigger);
const triggerOptions = await Promise.all([
  fixtureRun(screenPlan, fixture.candles.filter(point => point.time <= trigger.time)),
  fixtureRun(screenPlan, fixture.candles.filter(point => point.time <= trigger.time + 60)),
  fixtureRun(screenPlan, fixture.candles.map(point => ({ ...point, open:100, high:102, low:98, close:100 }))),
]);
assert.equal(triggerOptions[0].rows[0].lastTrigger.barsAgo, 0);
assert.equal(triggerOptions[1].rows[0].lastTrigger.barsAgo, 1);
assert.equal(triggerOptions[1].rows[0].signal, "No new signal");
assert.equal(triggerOptions[2].rows[0].lastTrigger, null);
const tradingDays = Array.from({length:43}, (_, index) => new Date(Date.UTC(2026, 10, 2 + index)))
  .filter(day => day.getUTCDay() >= 1 && day.getUTCDay() <= 5);
assert.equal(tradingDays.at(-1).getUTCDay(), 1);
const weekdayFixture = tradingDays.map((day, index) => {
  const close = 150 - index * 1.25;
  if (index === tradingDays.length - 1) return {time:day.getTime() / 1000, open:close - .5, high:close + .15, low:close - 3.5, close};
  return {time:day.getTime() / 1000, open:close + .5, high:close + .7, low:close - .2, close};
});
const weekdayRun = await fixtureRun({ ...plan, mode:"screen", interval:1440, bars:3, symbols:["AAPL", "BTC/USD"] }, weekdayFixture, {
  AAPL:{type:"Common Stock", mic_code:"XNAS", exchange:"NASDAQ"},
  "BTC/USD":{type:"Digital Currency", exchange:"Coinbase"},
});
assert.equal(weekdayRun.rows[0].type, "Common Stock");
assert.equal(weekdayRun.rows[0].mic, "XNAS");
function fixtureArchive(symbol, interval, window) {
  assert.equal(interval, 1440);
  const start = Date.parse("2025-01-01"), day = 86_400_000;
  const length = (Date.parse(window.to) - start) / day + 1;
  // Alternating rallies and declines exercise both channel and RSI rules.
  const phase = symbol === "EUR/USD" ? 25 : 0;
  const values = Array.from({ length }, (_, index) => {
    const datetime = new Date(start + index * day).toISOString().slice(0, 10);
    const close = 118 - Math.abs((index + phase) % 36 - 18);
    return { datetime, open:close - .15, high:close + .2, low:close - .2, close, volume:100 };
  });
  return {
    raw: { meta:{ symbol, currency:"USD", exchange_timezone:"UTC" }, values },
    historySource: { kind:"archive", capturedAt:Date.parse("2026-12-13T00:00:00Z") / 1000 },
  };
}
const liveRequests = [];
let connected = false, feedReady = false, failPreparation = false, finishPreparation;
const prepareGate = new Promise(resolve => { finishPreparation = resolve; });
try {
  const page = await browser.newPage({hasTouch:true});
  page.setDefaultTimeout(5000);
  page.on("pageerror", e=>errors.push(e.message));
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && ["/api/v1/feed", "/api/v1/connect", "/api/v1/history", "/api/v1/stream"].includes(url.pathname)) {
      liveRequests.push(url.pathname);
      const provider = () => connected ? {symbol:"BTC/USD", state:"Streaming", readyIntervals:feedReady ? [1,5] : [1]} : null;
      if (url.pathname === "/api/v1/feed") return route.fulfill({json:{managed:false,
        provider:provider(),
      }});
      assert.equal(url.searchParams.get("symbol"), "BTC/USD");
      assert.equal(url.searchParams.get("interval"), "5");
      if (url.pathname === "/api/v1/connect") {
        assert.equal(route.request().method(), "POST");
        assert.equal(url.searchParams.get("initialInterval"), "5");
        await prepareGate;
        connected = true;
        if (failPreparation) return route.fulfill({json:{provider:provider(), initialIntervalError:{interval:5, status:403, message:"Not included in current plan"}}});
        feedReady = true;
        return route.fulfill({json:{provider:provider()}});
      }
      if (url.pathname === "/api/v1/history") {
        feedReady = true;
        return route.fulfill({json:{symbol:"BTC/USD"}});
      }
      const frame = {symbol:"BTC/USD", source:"provider", intervalMinutes:5, streamId:"research-fixture",
        revision:5, state:"Streaming", quoteKind:"tick", quoteTime:observedLast.time, quotePrice:observedLast.close, candles:observedCandles};
      return route.fulfill({contentType:"text/event-stream", body:"event: frame\ndata: " + JSON.stringify(frame) + "\n\n"});
    }
    if (url.origin === origin && url.pathname === "/api/run") {
      const input = route.request().postDataJSON();
      logoRequests.push(input);
      assert.deepEqual(input, { route:"/logo", params:{ symbol:"QAONLY", mic_code:"XNYS" } });
      return route.fulfill({ json:{ result:{ meta:{ symbol:"QAONLY" }, url:officialLogo } } });
    }
    if (url.href === officialLogo)
      return route.fulfill({ contentType:"image/svg+xml", body:
        '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#047c6c"/></svg>' });
    if (url.origin !== origin || url.pathname.startsWith("/api/")) { unexpected.push(url.href);return route.abort(); }
    if (url.pathname === "/") return route.fulfill({contentType:"text/html",body:
      '<html lang="en" data-theme="dark"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/desk.css"><link rel="stylesheet" href="/research-report.css"><link rel="stylesheet" href="/instrument-art.css"><body><main style="padding:12px"></main></body></html>'});
    return route.fulfill({body:await readFile(new URL(url.pathname.slice(1),root)),contentType:mime[extname(url.pathname)]});
  });
  await page.goto(origin);
  await page.evaluate(async run => {
    const {mountResearchReport} = await import("/research-report.js");
    const host = document.querySelector("main");
    const report = mountResearchReport(host,run,{
      onSave:()=>host.dataset.saved="yes", onRerun:()=>host.dataset.rerun="yes",
    });
    document.addEventListener("unmount",()=>report.destroy(),{once:true});
  },run);
  const canvas = page.locator("canvas"), readout = page.locator(".rrReadout"), reading = page.locator(".rrCandleReading");
  const readPrices = (bar, closed) => [
    "O " + formatPrice(bar.open), "H " + formatPrice(bar.high), "L " + formatPrice(bar.low),
    (closed ? "C " : "Last ") + formatPrice(bar.close),
  ];
  const assertPrices = async (expected, closed = true) => {
    const content = await readout.textContent();
    for (const label of readPrices(expected, closed)) assert.ok(content.includes(label), "expected " + label + " in " + content);
  };
  await canvas.waitFor();
  const section = name => page.locator('.rrDisclosure[data-section="' + name + '"]');
  const screenshotDir = process.env.QA_REPORT_SCREENSHOTS;
  if (screenshotDir) await mkdir(screenshotDir, { recursive:true });
  const screenshot = async name => {
    if (screenshotDir) await page.screenshot({ path:join(screenshotDir, browser.browserType().name() + "-" + name + ".png"), fullPage:true, animations:"disabled" });
  };
  for (const theme of ["dark", "light"]) {
    await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
    for (const width of [320, 390, 768, 1024, 1440, 2560]) {
      await page.setViewportSize({width,height:850});
      assert.ok(await canvas.evaluate(el=>el.getBoundingClientRect().width>110));
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"overflow at "+width+" in "+theme);
      assert.ok(await page.getByText("Strategy return",{exact:true}).isVisible());
      assert.ok(await page.getByText("Buy & hold",{exact:true}).first().isVisible());
      assert.ok(await page.locator(".rrPlot").evaluate(node => node.clientHeight >= 250));
      if (width === 390 || width === 1440) await screenshot(theme+"-"+width);
    }
  }
  assert.ok(await section("metrics").locator(".rrTradeMetrics").isHidden());
  assert.ok(await section("log").locator(".rrLedger").isHidden());
  assert.ok(await section("rules").locator(".rrRules").isHidden());
  assert.equal(await page.locator(".runReport code").count(), 0);
  for (const key of ["metrics", "log", "rules"]) {
    const disclosure = section(key).locator("summary");
    await disclosure.focus();
    await disclosure.press("Enter");
    assert.notEqual(await section(key).getAttribute("open"), null);
  }
  assert.ok(await page.getByText("Profit factor",{ exact:true }).isVisible());
  assert.ok(await page.getByText("Buy & hold drawdown",{ exact:true }).isVisible());
  assert.match(await section("rules").innerText(), /0.05% fee and 0.025% slippage per side/);
  assert.equal(await section("rules").getByRole("link", {name:"The Original Turtle Trading Rules"}).getAttribute("href"), strategies.channel.source);
  assert.doesNotMatch(await page.locator("main").innerText(), /\/time_series|warm-up|outputsize|developer/i);
  assert.equal(await section("log").locator("tbody tr").count(),Math.min(6,row.trades.length+(row.openPosition ? 1 : 0)));
  assert.match(await section("log").innerText(), /prior 20-bar high.*|prior 10-bar low/);
  await page.setViewportSize({width:390,height:850});
  await screenshot("light-390-expanded");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1 ? [] :
    [...document.querySelectorAll("main *")].filter(el => el.getBoundingClientRect().right > innerWidth + 1)
      .map(el => el.className || el.tagName));
  assert.deepEqual(overflow, [], "expanded report fits at 390 px");
  assert.ok(await section("log").locator(".rrTableScroll").evaluate(el => el.scrollWidth <= el.clientWidth + 1),
    "the complete trade log fits without horizontal scrolling at 390 px");
  await canvas.press("ArrowLeft");
  assert.ok(await reading.isHidden(), "equity data has no price candle reading");
  await page.getByRole("button",{name:"Price",exact:true}).click();
  assert.ok(await reading.isHidden(), "the resting Price view has no candle description");
  const entry = row.trades.at(-1);
  const target = page.locator('[data-event="'+entry.entryTime+'"]');
  await target.click();
  const expected = await page.evaluate(t => new Intl.DateTimeFormat("en-GB", {
    timeZone:"Asia/Dubai", year:"numeric", month:"short", day:"numeric",
    hour:"2-digit", minute:"2-digit", hourCycle:"h23",
  }).format(t*1000), entry.entryTime);
  const actual = await readout.textContent();
  assert.ok(actual.includes(expected),"inspect exact fill: expected " + expected + " in " + actual);
  const entryBar = fixture.candles.find(({time}) => time === entry.entryTime);
  assert.notEqual(formatPrice(entryBar.open), formatPrice(entry.entryPrice));
  await assertPrices(entryBar);
  assert.ok(actual.includes("Entry fill at " + formatPrice(entry.entryPrice)));
  await reading.getByText("Closed candle", {exact:true}).waitFor();
  await page.getByRole("button",{name:"Fit range",exact:true}).click();
  await canvas.press("Escape");
  assert.ok(await reading.isHidden());
  await page.setViewportSize({width:1000,height:850});
  await canvas.evaluate(() => new Promise(requestAnimationFrame));
  const plot = await canvas.boundingBox();
  await page.mouse.move(plot.x + plot.width - 64, plot.y + 45);
  await reading.getByText("Closed candle", {exact:true}).waitFor();
  await assertPrices(fixture.candles.at(-1));
  await page.mouse.move(5, 5);
  await reading.waitFor({state:"hidden"});
  await canvas.tap({position:{x:plot.width - 64,y:45}});
  const clearFocus = page.getByRole("button", {name:"Clear focus", exact:true});
  await clearFocus.waitFor();
  await assertPrices(fixture.candles.at(-1));
  await clearFocus.click();
  await reading.waitFor({state:"hidden"});
  await page.getByRole("button",{name:"Save for later",exact:true}).click();
  assert.equal(await page.locator("main").getAttribute("data-saved"),"yes");
  assert.ok(await page.getByRole("button",{name:"Saved",exact:true}).isDisabled());
  await page.getByRole("button",{name:"Run again",exact:true}).click();
  assert.equal(await page.locator("main").getAttribute("data-rerun"),"yes");
  await page.getByRole("button",{name:"ETH/USD",exact:true}).click();
  assert.ok(await canvas.isVisible());
  assert.equal(await page.getByRole("button",{name:"ETH/USD",exact:true}).getAttribute("aria-pressed"),"true");
  await page.getByRole("button",{name:"SOL/USD · unavailable",exact:true}).click();
  assert.ok(await page.getByText("Price history is unavailable for this market.",{exact:true}).isVisible());
  assert.doesNotMatch(await page.locator("main").innerText(), /\/time_series|provider-diagnostic/);
  assert.equal(logoRequests.length,0);
  const qaMarket = page.getByRole("button",{name:"QAONLY@XNYS",exact:true});
  await qaMarket.click();
  await page.locator(".rrHeading .assetLogo img[data-loaded]").waitFor();
  assert.equal(await page.locator(".rrHeading .assetLogo img").getAttribute("src"),officialLogo);
  await page.getByRole("button",{name:"ETH/USD",exact:true}).click();
  assert.equal(await page.locator(".rrHeading .assetLogo img").getAttribute("src"),"/logos/ethereum.svg");
  await qaMarket.click();
  await page.locator(".rrHeading .assetLogo img[data-loaded]").waitFor();
  assert.equal(logoRequests.length,1);
  await page.evaluate(()=>document.dispatchEvent(new Event("unmount")));
  assert.equal(await canvas.count(),0);
  const mountFixtureRun = run => page.evaluate(async reportRun => {
    const {mountResearchReport} = await import("/research-report.js");
    const report = mountResearchReport(document.querySelector("main"), reportRun);
    document.addEventListener("unmount",()=>report.destroy(),{once:true});
  }, run);
  await page.setViewportSize({width:390,height:850});
  const latestTrigger = page.locator(".rrRecentSignal");
  for (const [index, scenario] of triggerOptions.entries()) {
    await mountFixtureRun(scenario);
    if (index < 2) {
      await latestTrigger.getByText(index === 0 ? /Latest close/ : /1 candle ago/).waitFor();
      assert.match(await latestTrigger.innerText(), /Close .* prior \d+-bar (?:high|low)/);
      if (index === 1) await page.locator(".rrStats").getByText("No new signal", {exact:true}).waitFor();
      const focus = latestTrigger.getByRole("button", {name:"View signal"});
      assert.equal(await focus.getAttribute("data-event"), String(trigger.time));
      await focus.click();
      await assertPrices(fixture.candles.find(point => point.time === trigger.time));
      await reading.getByText("Closed candle", {exact:true}).waitFor();
    } else {
      await latestTrigger.getByText("No entry or exit triggered in this window.", {exact:true}).waitFor();
      assert.equal(await latestTrigger.getByRole("button", {name:"View signal"}).count(), 0);
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.evaluate(()=>document.dispatchEvent(new Event("unmount")));
  }
  await page.setViewportSize({width:1000,height:850});
  await mountFixtureRun(screenRun);
  await canvas.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await canvas.press("ArrowLeft");
  await canvas.press("ArrowLeft");
  await reading.waitFor();
  await assertPrices(fixture.candles[earlyPatternIndex]);
  await reading.getByText(earlyPattern.name + " · " + earlyPattern.bars + " candles", {exact:true}).waitFor();
  if (isNamedCandleShape(earlyShape)) await reading.getByText(earlyShape.name, {exact:true}).waitFor();
  await reading.getByText(earlyPattern.meaning, {exact:true}).waitFor();
  await page.evaluate(()=>document.dispatchEvent(new Event("unmount")));
  assert.equal(await canvas.count(),0);
  await mountFixtureRun(weekdayRun);
  await canvas.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await canvas.press("ArrowRight");
  await reading.getByText("Hammer", {exact:true}).waitFor();
  await assertPrices(weekdayFixture.at(-1));
  await page.getByRole("button", {name:"BTC/USD", exact:true}).click();
  await canvas.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await canvas.press("ArrowRight");
  await reading.getByText("Long lower wick", {exact:true}).waitFor();
  await assertPrices(weekdayFixture.at(-1));
  await page.evaluate(()=>document.dispatchEvent(new Event("unmount")));
  assert.equal(await canvas.count(),0);
  await mountFixtureRun({ ...run, plan:livePlan, rows:[liveRow] });
  const liveTab = page.getByRole("button", { name:"Live chart", exact:true });
  const firstPaint = await liveTab.evaluate(async tab => {
    const start = performance.now();
    tab.click();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return performance.now() - start;
  });
  const feed = page.locator(".researchLiveChart");
  await feed.getByText("Connecting BTC/USD to Twelve Data…").waitFor();
  const waitingStatus = feed.locator('.researchLiveStatus[role="status"]');
  assert.equal(await waitingStatus.evaluate(el => getComputedStyle(el, "::before").animationName), "pending-spin");
  await page.emulateMedia({reducedMotion:"reduce"});
  assert.equal(await waitingStatus.evaluate(el => getComputedStyle(el, "::before").animationName), "none");
  await page.emulateMedia({reducedMotion:"no-preference"});
  await feed.getByText(/Report history through/).waitFor();
  assert.equal(await feed.locator("canvas").isVisible(), true);
  assert.deepEqual(liveRequests, ["/api/v1/feed", "/api/v1/connect"]);
  const nativeCandles = await feed.locator("canvas").evaluate(el => {
    const rgba = el.getContext("2d").getImageData(0, 0, el.width, el.height).data;
    let up = false, down = false;
    for (let index = 0; index < rgba.length && !(up && down); index += 4) {
      const [r, g, b] = rgba.subarray(index, index + 3);
      up ||= r === 8 && g === 153 && b === 129;
      down ||= r === 242 && g === 54 && b === 69;
    }
    return up && down;
  });
  assert.ok(nativeCandles, "the opening preview renders actual candles with both native colors");
  await canvas.press("ArrowRight");
  await reading.getByText("Closed candle · Report history", {exact:true}).waitFor();
  await assertPrices(liveRow.series.at(-1));
  await canvas.press("Enter");
  finishPreparation();
  await feed.getByText(/Last live price/).waitFor();
  assert.equal(await feed.getByText(/Report history through/).count(), 0);
  await reading.getByText("Forming candle", {exact:true}).waitFor();
  assert.equal(await reading.locator(".rrCandleSequence").count(), 0);
  await assertPrices(observedLast, false);
  await canvas.press("Escape");
  await reading.waitFor({state:"hidden"});
  await canvas.press("ArrowLeft");
  await reading.getByText("Observed candle", {exact:true}).waitFor();
  assert.equal(await reading.locator(".rrCandleSequence").count(), 0);
  await assertPrices(observedCandles.at(-2), false);
  assert.deepEqual(liveRequests, ["/api/v1/feed", "/api/v1/connect", "/api/v1/stream"]);
  await page.getByRole("button", {name:"Price", exact:true}).click();
  await liveTab.click();
  await feed.getByText(/Last live price/).waitFor();
  assert.deepEqual(liveRequests.slice(3), ["/api/v1/feed", "/api/v1/stream"]);
  await page.getByRole("button", {name:"Price", exact:true}).click();
  connected = feedReady = false;
  failPreparation = true;
  await liveTab.click();
  await feed.getByText("This data is unavailable with the current access.").waitFor();
  await feed.getByText(/Report history through/).waitFor();
  assert.deepEqual(liveRequests.slice(5), ["/api/v1/feed", "/api/v1/connect"]);
  await feed.getByRole("button", {name:"Retry live chart"}).click();
  await feed.getByText(/Last live price/).waitFor();
  assert.deepEqual(liveRequests.slice(7), ["/api/v1/feed", "/api/v1/history", "/api/v1/stream"]);
  await page.evaluate(()=>document.dispatchEvent(new Event("unmount")));
  assert.equal(await canvas.count(),0);
  for (const [mode, cards] of Object.entries(historicalExamples)) {
    for (const [label, prompt] of cards) {
      const { plan:datePlan } = planFromPrompt(prompt, mode);
      const dateRun = await runStrategy(datePlan, { archive:fixtureArchive, getKey:()=>null,
        getPlan:()=>assert.fail("Archive report should avoid an account lookup"),
        query:()=>assert.fail("Archive report should avoid an upstream query"), reserve:()=>{} },
        Date.parse("2026-12-14T00:00:00Z"));
      assert.equal(dateRun.rows[0].historySource.kind, "archive", label);
      await mountFixtureRun(dateRun);
      await page.getByText(/Twelve Data · saved/).waitFor();
      if (mode === "screen") {
        await page.getByText("Signal at last tested close", {exact:true}).waitFor();
        await page.locator(".rrStats").getByText("Entry signal", {exact:true}).waitFor();
        const action = page.getByRole("button", {name:"View signal", exact:true});
        assert.equal(Number(await action.getAttribute("data-event")), dateRun.rows[0].lastTrigger.time);
        await action.click();
        await reading.getByText("Closed candle", {exact:true}).waitFor();
      } else {
        assert.ok(dateRun.rows[0].trades.length > 0, label);
        await section("log").locator("summary").click();
        await section("log").getByText("Entry fill", {exact:true}).waitFor();
        await section("log").getByText("Exit fill / mark", {exact:true}).waitFor();
      }
      await page.evaluate(()=>document.dispatchEvent(new Event("unmount")));
    }
  }
  assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
  console.log(browser.browserType().name()+" passed. Fixture OHLC and sequence readings through hover, tap, and keyboard, closed/observed/forming status, trade evidence, dark and light at 6 widths, market switching, saved strategy, and live history handoff. Live preview paint after " + firstPaint.toFixed(1) + " ms (two animation frames). Cold connect prepared the target interval, the warm interval skipped history, and a prep failure waited for manual retry. Zero upstream requests.");
} finally {await browser.close();}
