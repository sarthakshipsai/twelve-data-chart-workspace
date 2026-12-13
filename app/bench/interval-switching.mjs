// Browser smoke test. All market traffic terminates at the deterministic loopback fixture.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname } from "node:path";

const require = createRequire(import.meta.url);
const playwright = require(process.env.PLAYWRIGHT_PATH || "playwright");
const options = [
  [1, "1 minute", "1m"], [5, "5 minutes", "5m"], [15, "15 minutes", "15m"],
  [30, "30 minutes", "30m"], [45, "45 minutes", "45m"], [60, "1 hour", "1h"],
  [120, "2 hours", "2h"], [240, "4 hours", "4h"], [480, "8 hours", "8h"],
  [1440, "1 day", "1D"], [10080, "1 week", "1W"], [43200, "1 month", "1M"],
];
const root = new URL("../public/", import.meta.url);
const symbol = "BTC/USD";
const listings = [
  {id:"AAPL@XNAS", ticker:"AAPL", name:"Apple Nasdaq", exchange:"NASDAQ", type:"Common Stock"},
  {id:"AAPL@XNYS", ticker:"AAPL", name:"Apple NYSE", exchange:"NYSE", type:"Common Stock"},
];
const frames = new Map();
const snapshots = new Map();
const modelRequests = [];
let holdModel;
const streamRequests = [];
const historyRequests = [];
const connections = [];
const captures = [];
const pendingHistory = new Map();
const pendingFrames = new Map();
const serverErrors = [];
const openStreams = new Set();
const upstream = [];
const pageErrors = [];
const sec = (year, month, day, hour = 0) => Date.UTC(year, month - 1, day, hour) / 1000;
const isoDate = (time) => new Date(time * 1000).toISOString().slice(0, 10);
const tradingDate = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC", day: "numeric", month: "short", year: "numeric",
});
const displayTime = (time, timezone, fields) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hourCycle: "h23", ...fields }).format(time * 1000);
const dayAndTime = { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" };
const clock = { hour: "2-digit", minute: "2-digit" };
const stamp = { ...dayAndTime, second: "2-digit" };
const localize = (text) => text.replaceAll(" at ", ", ").replace(/[\u00a0\u2009\u202f]/g, " ").replace(/\bSept\b/g, "Sep");
const mime = {
  ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".ttf": "font/ttf",
  ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".json": "application/json",
};

function fixture(interval, ordinal) {
  const candles = Array.from({ length: 20 }, (_, index) => {
    const offset = index - 19;
    const time =
      interval === 43200 ? sec(2026, 12 + offset, 1)
        : interval === 10080 ? sec(2026, 12, 7) + offset * 7 * 86400
          : interval === 1440 ? sec(2026, 12, 10) + offset * 86400
            : sec(2026, 12, 9, 8) + offset * interval * 60;
    const open = 1000 + ordinal * 100 + index;
    const close = open + 3;
    const complete = index < 19;
    return { time, open: complete ? open : close, high: open + 5, low: open - 2, close, volume: 80 + index, complete };
  });
  return {
    symbol, source: "provider", name: "Bitcoin", priceCurrency: "USD",
    instrument: { symbol, type: "Digital Currency", exchange_timezone: "UTC" },
    intervalMinutes: interval, streamId: "interval-fixture-" + interval, revision: 17,
    state: "Fixture interval " + interval, asOf: candles.at(-1).time + 20,
    chartType: "candles", timezone: "UTC", candles,
  };
}
for (const [ordinal, [interval]] of options.entries()) frames.set(interval, fixture(interval, ordinal));

function json(response, status, value) {
  response.writeHead(status, { "Content-Type": mime[".json"], "Cache-Control": "no-store" });
  response.end(JSON.stringify(value));
}
function checkRequest(url) {
  const interval = Number(url.searchParams.get("interval"));
  assert.ok(frames.has(interval));
  assert.ok([symbol, ...listings.map(row => row.id)].includes(url.searchParams.get("symbol")));
  assert.equal(url.searchParams.get("source"), "provider");
  return interval;
}
function scopedFrame(query, interval) {
  const base = frames.get(interval);
  const listing = listings.find(row => row.id === query.get("symbol"));
  return !listing ? base : { ...base, symbol:listing.id, name:listing.name, instrument:{
    symbol:listing.ticker, type:listing.type, exchange:listing.exchange, mic_code:listing.id.split("@")[1], exchange_timezone:"America/New_York",
  } };
}
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://127.0.0.1");
    const query = url.searchParams;
    const path = url.pathname;
    if (path === "/api/v1/feed") {
      connections.push(request.method + " " + path);
      return json(response, 200, { managed: false });
    }
    if (path === "/api/v1/connect") {
      connections.push(request.method + " " + path);
      assert.ok([symbol, ...listings.map(row => row.id)].includes(query.get("symbol")));
      return json(response, 200, { ok: true });
    }
    if (path === "/api/v1/workspace") return json(response, 200, { ok: true });
    if (path === "/api/v1/sessions") return json(response, 200, { minute: [] });
    if (["/api/catalog", "/api/v1/indicators"].includes(path)) return json(response, 200, []);
    if (path === "/api/run") return json(response, 404, {error:"No fixture logo"});
    if (path === "/api/v1/history") {
      const interval = checkRequest(url);
      historyRequests.push(interval);
      const release = pendingHistory.get(interval);
      const status = release ? await release.promise : 200;
      return json(response, status, status === 200 ? { ok: true } : {
        error: status === 409 ? "Connect the selected instrument first." : "Fixture history failed",
      });
    }
    if (path === "/api/v1/stream") {
      const interval = checkRequest(url);
      streamRequests.push(interval);
      openStreams.add(response);
      response.on("close", () => openStreams.delete(response));
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      response.flushHeaders();
      const release = pendingFrames.get(interval);
      if (release && (await release.promise) === "fail") return response.end();
      if (!response.destroyed)
        response.write("event: frame\ndata: " + JSON.stringify(scopedFrame(query, interval)) + "\n\n");
      return;
    }
    if (path === "/api/v1/snapshot") {
      const interval = checkRequest(url);
      const frame = scopedFrame(query, interval);
      const from = Number(query.get("from"));
      const to = Number(query.get("to"));
      const candles = frame.candles.filter(({ time }) => from <= time && time <= to);
      assert.equal(candles[0]?.time, from);
      assert.equal(candles.at(-1)?.time, to);
      assert.equal(query.get("revision"), String(frame.revision));
      assert.equal(query.get("streamId"), frame.streamId);
      captures.push({ interval, from, to, zone: query.get("zone") });
      const id = "fixture-" + captures.length, chart = { ...frame, chartType:query.get("type"), candles };
      snapshots.set(id, chart);
      return json(response, 200, { id, chart });
    }
    if (path === "/api/v1/research/chart") {
      let raw = "";
      for await (const data of request) raw += data;
      const input = JSON.parse(raw), chart = snapshots.get(input.snapshotId);
      assert.ok(chart);
      modelRequests.push({ input, chart });
      if (input.question === "Explain the delayed venue reading") await holdModel?.promise;
      return json(response, 200, {text:"Evidence for " + chart.symbol + " at " + chart.intervalMinutes + " minutes in " + chart.chartType + "."});
    }
    if (path.startsWith("/api/v1/snapshots/")) {
      const chart = snapshots.get(path.split("/").at(-1));
      return json(response, chart ? 200 : 404, chart || {error:"Unknown snapshot"});
    }
    if (path.startsWith("/api/")) {
      serverErrors.push("Unhandled fixture API request " + path);
      return json(response, 404, { error: "Unexpected fixture route" });
    }
    const file = new URL(path === "/" ? "index.html" : path.slice(1), root);
    assert.ok(file.href.startsWith(root.href));
    try {
      const data = await readFile(file);
      response.writeHead(200, { "Content-Type": mime[path === "/" ? ".html" : extname(path)] || "text/plain" });
      response.end(data);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      response.writeHead(404).end();
    }
  } catch (error) {
    serverErrors.push(String(error));
    if (!response.headersSent) json(response, 500, { error: "Fixture failed" });
    else response.end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;
const webkit = process.env.QA_BROWSER === "webkit";
let browser;
const results = [];
const sessionAnswers = [];
let hoverProbe;

function hold(pending, interval) {
  const wait = Promise.withResolvers();
  pending.set(interval, wait);
  return (status) => {
    pending.delete(interval);
    wait.resolve(status);
  };
}

async function waitRequest(requests, index, interval) {
  const deadline = Date.now() + 4000;
  while (!requests.slice(index).includes(interval) && Date.now() < deadline)
    await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(requests.slice(index).includes(interval), "Awaited request for interval " + interval);
}

const historyResponse = (page, interval) => page.waitForResponse(response => {
  const url = new URL(response.url());
  return url.pathname === "/api/v1/history" && +url.searchParams.get("interval") === interval;
});

try {
  browser = webkit ? await playwright.webkit.launch() : await playwright.chromium.launch({ channel: "chrome" });
  const context = await browser.newContext({ viewport: { width: 1280, height: 850 }, serviceWorkers: "block" });
  context.setDefaultTimeout(4500);
  await context.route("**/*", (route) => {
    const request = new URL(route.request().url());
    if (request.origin === origin) return route.continue();
    upstream.push(request.origin);
    return route.abort();
  });
  await context.addInitScript(() => {
    window.intervalQA = { sources: [], axis: [] };
    const NativeEventSource = window.EventSource;
    window.EventSource = class extends NativeEventSource {
      constructor(...args) {
        super(...args);
        window.intervalQA.sources.push(this);
      }
    };
    const clear = CanvasRenderingContext2D.prototype.clearRect;
    CanvasRenderingContext2D.prototype.clearRect = function (...args) {
      if (this.canvas.id === "canvas") window.intervalQA.axis.length = 0;
      return clear.apply(this, args);
    };
    const drawText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (label, ...args) {
      if (this.canvas.id === "canvas") window.intervalQA.axis.push(String(label));
      return drawText.call(this, label, ...args);
    };
  });
  const page = await context.newPage();
  const sessionNow = new Date("2026-12-09T02:00:00Z");
  await page.clock.setFixedTime(sessionNow);
  page.on("pageerror", error => pageErrors.push(error.message));
  const picker = page.locator("#intervals");
  const menu = page.locator("#choiceList");
  const canvas = page.locator("#canvas");
  let zone = "Asia/Dubai";
  let zoneName = "Dubai";
  const marketTime = (interval, time, fields = clock) =>
    interval >= 1440 ? tradingDate.format(time * 1000) : displayTime(time, zone, fields);

  async function waitFrame(interval) {
    const last = frames.get(interval).candles.at(-1);
    const price = last.close;
    await page.waitForFunction(({ price, interval }) =>
      Number(document.querySelector("#price").firstChild?.textContent.replaceAll(",", "")) === price
      && document.querySelector("#streamState").textContent === "Fixture interval " + interval,
      { price, interval }).catch(async error => {
        const state = await page.locator("#streamState").textContent();
        const value = await page.locator("#price").textContent();
        const message = await page.locator("#chartMessage").textContent();
        throw new Error("Failed to render " + interval + ": " + JSON.stringify(
          { state, value, message, pageErrors, serverErrors, upstream, streamRequests, historyRequests },
        ), { cause: error });
      });
  }

  async function change(interval, prior) {
    await page.evaluate(() => { window.intervalQA.axis.length = 0; });
    const historyBeforeChoice = historyRequests.length;
    const streamsBeforeChoice = streamRequests.length;
    await picker.click();
    assert.equal(await menu.getByRole("menuitemradio").count(), options.length);
    assert.equal(await menu.locator('[aria-checked="true"]').getAttribute("data-value"), String(prior));
    assert.equal(historyRequests.length, historyBeforeChoice, "Opening the picker does not request history");
    assert.equal(streamRequests.length, streamsBeforeChoice, "Opening the picker does not replace the stream");
    await menu.locator('[data-value="' + interval + '"]').click();
    await page.mouse.move(1, 1);
  }

  async function changeZone(timezone, name) {
    await page.locator("#chartSettings").click();
    await page.getByRole("combobox", { name: "Chart timezone" }).click();
    await page.getByRole("option", { name, exact: true }).click();
    assert.equal(await page.locator("#zone").inputValue(), timezone);
    await page.locator("#closePreferences").click();
    zone = timezone;
    zoneName = name;
  }

  async function ask(question) {
    const input = page.locator("#question");
    await input.fill(question);
    await input.press("Enter");
    const answer = page.locator("#answers > article").last().locator(":scope > .answerReading");
    await answer.waitFor();
    return answer;
  }
  const answerTitle = (answer) => answer.getByRole("heading").textContent();
  const waitForLabel = (selector, expected) => page.waitForFunction(({ selector, expected }) =>
    document.querySelector(selector)?.textContent?.replaceAll(" at ", ", ")
      .replace(/[\u00a0\u2009\u202f]/g, " ").replace(/\bSept\b/g, "Sep") === expected,
    { selector, expected: localize(expected) });

  async function pinPreviousCandle(interval, last, previous) {
    // Closing the interval menu may leave the mouse over a historical candle.
    // Arrow navigation starts at the hovered candle, so establish the latest
    // candle as the actual keyboard origin and wait for its rendered readout.
    await page.mouse.move(1, 1);
    await canvas.press("Home");
    await waitForLabel("#candleRead time", marketTime(interval, last.time, dayAndTime));
    await canvas.press("ArrowLeft");
    await waitForLabel("#candleRead time", marketTime(interval, previous.time, dayAndTime));
    await canvas.press("Enter");
    await waitForLabel("#analysisAnchor", marketTime(interval, previous.time, stamp) + " · " + zoneName);
  }

  await page.goto(origin);
  await waitFrame(1);
  const chartNav = page.getByRole("group", { name: "Chart navigation" });
  const changeLabel = page.locator("#changePeriod");
  const candles = frames.get(1).candles;
  const waitForRange = (count) => page.waitForRequest(request => {
    const url = new URL(request.url());
    return request.method() === "POST" && url.pathname === "/api/v1/workspace" &&
      Number(url.searchParams.get("from")) === candles.at(-count).time &&
      Number(url.searchParams.get("to")) === candles.at(-1).time;
  });
  for (const [name, count] of [["Zoom in", 13], ["Zoom out", 20], ["Zoom in", 13], ["Reset view", 20]]) {
    await Promise.all([waitForRange(count), chartNav.getByRole("button", { name, exact: true }).click()]);
    assert.equal(await changeLabel.textContent(), "Visible change");
  }
  await page.getByRole("button", { name: "Expand chart" }).click();
  const lens = page.locator("#candleLens");
  await canvas.press("ArrowLeft");
  await lens.getByText("Closed above open", { exact: true }).waitFor();
  await canvas.press("ArrowRight");
  await lens.getByText("Forming candle", { exact: true }).waitFor();
  assert.equal(await lens.locator("[data-direction], p, .focusPrices").count(), 0);
  await page.getByRole("button", { name: "Back to workspace" }).click();
  await page.getByRole("button", { name: "Chart details", exact: true }).click();
  const details = page.locator("#inspectBody");
  await details.getByText("Forming candle", { exact: true }).waitFor();
  await details.getByText("Last price", { exact: true }).waitFor();
  assert.equal(await details.locator(".detailCandleShape").count(), 0);
  await canvas.press("ArrowLeft");
  await details.getByText("Closed candle", { exact: true }).waitFor();
  await details.getByText("Closed above open", { exact: true }).waitFor();
  await canvas.press("ArrowRight");
  await lens.getByText("Forming candle", { exact: true }).waitFor();
  assert.deepEqual(await lens.locator(".focusPrices dt").allTextContents(), ["Open", "High", "Low", "Last price"]);
  assert.equal(await lens.locator("[data-direction]").count(), 0);
  await canvas.press("Enter");
  await page.getByRole("button", { name: "Twelve Analyst", exact: true }).click();
  const forming = await ask("Is this a doji?");
  assert.equal(await answerTitle(forming), "Forming candle");
  assert.deepEqual(await forming.locator(".answerFacts dt").allTextContents(), ["Open", "High", "Low", "Last price"]);
  let prior = 1;
  for (const [interval, label, short] of [...options.slice(1), options[0]]) {
    const historyCount = historyRequests.length;
    const streamCount = streamRequests.length;
    await change(interval, prior);
    await waitFrame(interval);
    assert.deepEqual(historyRequests.slice(historyCount), interval === 1 ? [] : [interval]);
    assert.deepEqual(streamRequests.slice(streamCount), [interval]);
    assert.equal(await picker.getAttribute("aria-label"), "Candle interval: " + label);
    assert.equal((await picker.locator("span").innerText()).trim(), interval < 60 ? interval + " min" : interval === 43200 ? "1 mo" : short);
    const { candles } = frames.get(interval);
    const last = candles.at(-1);
    const anchored = candles.at(-2);
    const quote = "Last candle · " + marketTime(interval, last.time, stamp) + (interval >= 1440 ? "" : " " + zoneName);
    assert.equal(localize(await page.locator("#quoteStamp").textContent()), localize(quote));
    await waitForLabel("#candleRead time", marketTime(interval, last.time, dayAndTime));
    assert.equal(await page.locator("#sessionShade").isDisabled(), interval >= 1440);
    assert.equal(await page.locator("#analysisSymbol").textContent(), symbol + " · " + short);
    const possibleAxis = new Set(
      candles.map(({ time }) => localize(marketTime(interval, time, interval >= 60 ? dayAndTime : clock))),
    );
    const labels = (await page.evaluate(() => [...new Set(window.intervalQA.axis)])).map(localize);
    assert.ok(labels.some((label) => possibleAxis.has(label)), short + " Canvas time-axis labels: " + labels.join(", "));
    const captureCount = captures.length;
    if (interval === 30) {
      const readout = page.locator("#candleRead time");
      const latestReadout = await readout.textContent();
      const bounds = await canvas.boundingBox();
      await page.mouse.move(bounds.x + bounds.width / 4, bounds.y + bounds.height / 2);
      await page.waitForFunction((latest) => {
        const label = document.querySelector("#candleRead time")?.textContent;
        return label && label !== latest;
      }, latestReadout);
      const hovered = localize(await readout.textContent());
      const hoveredIndex = candles.findIndex(({ time }) => localize(marketTime(interval, time, dayAndTime)) === hovered);
      assert.ok(hoveredIndex > 0 && hoveredIndex < candles.length - 2);
      await canvas.press("ArrowLeft");
      await waitForLabel("#candleRead time", marketTime(interval, candles[hoveredIndex - 1].time, dayAndTime));
      hoverProbe = {
        hovered,
        keyboardFromHover: marketTime(interval, candles[hoveredIndex - 1].time, dayAndTime),
        pinnedFromLatest: marketTime(interval, anchored.time, dayAndTime),
      };
    }
    if (interval < 1440) await pinPreviousCandle(interval, last, anchored);
    const reading = await ask(interval >= 1440 ? "Read the candle on " + isoDate(anchored.time) : "Read the selected candle");
    assert.equal(await answerTitle(reading), "Closed above open", short);
    const candleReading = localize(await reading.locator(":scope > p").textContent());
    const expectedCandleReading = localize("Closed · " + marketTime(interval, anchored.time, stamp) + ".");
    assert.ok(candleReading.endsWith(expectedCandleReading),
      short + " candle summary expected " + expectedCandleReading + " in " + candleReading);
    assert.equal(await reading.locator(".answerFacts dd").filter({ visible: true }).last().textContent(),
      anchored.close.toLocaleString("en-US"), short + " selected close");
    assert.deepEqual(captures.slice(captureCount), [{ interval, from: candles[0].time, to: anchored.time, zone }]);
    await waitForLabel("#candleRead time", marketTime(interval, anchored.time, dayAndTime));
    assert.equal(localize(await page.locator("#analysisAnchor").textContent()),
      localize(marketTime(interval, anchored.time, stamp) + (interval >= 1440 ? "" : " · " + zoneName)));
    if (interval === 15 || interval >= 1440) {
      const session = await ask("Was the Tokyo FX session active at the selected candle?");
      const title = await answerTitle(session);
      const body = await session.locator(":scope > p").textContent();
      sessionAnswers.push({ interval, title, body });
      if (interval < 1440) {
        assert.equal(title, "Tokyo regional FX window is active");
        assert.ok(localize(body).includes(marketTime(interval, anchored.time, stamp)));
      }
    }
    if (interval === 1440) {
      const current = await ask("Is the Tokyo FX session active right now?");
      assert.equal(await answerTitle(current), "Tokyo regional FX window is active");
      assert.ok(localize(await current.locator(":scope > p").textContent()).includes(
        displayTime(sessionNow.getTime() / 1000, zone, stamp),
      ));
    }
    results.push({ interval, label: short, history: interval !== 1, quote, cutoff: anchored.time });
    prior = interval;
  }

  // Changing the viewer's timezone must not move the labels for date-only periods.
  await changeZone("America/New_York", "New York");
  const capturesBeforeMonthlyReading = captures.length;
  await change(43200, prior);
  await waitFrame(43200);
  const monthly = frames.get(43200).candles;
  const monthlyLast = tradingDate.format(monthly.at(-1).time * 1000);
  assert.equal(await page.locator("#quoteStamp").textContent(), "Last candle · " + monthlyLast);
  assert.equal(await page.locator("#candleRead time").textContent(), monthlyLast);
  assert.ok(await page.locator("#analysisWindow").isHidden(), "The range appears when a reading is pinned");
  assert.equal(captures.length, capturesBeforeMonthlyReading, "Changing timezone or interval does not capture a reading");
  await ask("How did price move?");
  assert.deepEqual(captures.slice(capturesBeforeMonthlyReading),
    [{ interval: 43200, from: monthly[0].time, to: monthly.at(-1).time, zone }]);
  await waitForLabel("#analysisWindow",
    "Pinned · " + tradingDate.formatRange(monthly[0].time * 1000, monthly.at(-1).time * 1000));
  await change(45, 43200);
  await waitFrame(45);
  const newYorkQuote = "Last candle · " + marketTime(45, frames.get(45).candles.at(-1).time, stamp) + " " + zoneName;
  assert.equal(localize(await page.locator("#quoteStamp").textContent()), newYorkQuote);

  async function assertActive(interval, quote) {
    await waitFrame(interval);
    assert.equal(await picker.getAttribute("aria-label"),
      "Candle interval: " + options.find(([n]) => n === interval)[1]);
    assert.equal(localize(await page.locator("#quoteStamp").textContent()), quote);
    await waitForLabel("#candleRead time", marketTime(interval, frames.get(interval).candles.at(-1).time, dayAndTime));
  }

  // Resolve stale success and stale rejection only after the latest selection has rendered.
  const allow120 = hold(pendingHistory, 120);
  const allow5 = hold(pendingHistory, 5);
  const allow480Frame = hold(pendingFrames, 480);
  const historyCount = historyRequests.length;
  const streamCount = streamRequests.length;
  await change(120, 45);
  await waitRequest(historyRequests, historyCount, 120);
  await assertActive(45, newYorkQuote);
  assert.equal(openStreams.size, 1);
  await change(5, 45);
  await waitRequest(historyRequests, historyCount, 5);
  await assertActive(45, newYorkQuote);
  assert.equal(openStreams.size, 1);
  await change(480, 45);
  await waitRequest(streamRequests, streamCount, 480);
  await assertActive(45, newYorkQuote);
  assert.equal(openStreams.size, 2);
  allow480Frame();
  await waitFrame(480);
  const old120 = historyResponse(page, 120);
  const old5 = historyResponse(page, 5);
  allow5(503);
  allow120(200);
  await Promise.all([old5, old120]);
  const stale = { ...frames.get(45), state: "Old stream callback leaked", revision: 999999 };
  await page.evaluate((frame) => {
    const old = window.intervalQA.sources.findLast((source) => new URL(source.url).searchParams.get("interval") === "45");
    if (old.readyState !== EventSource.CLOSED) throw Error("Old EventSource was not closed");
    old.dispatchEvent(new MessageEvent("frame", { data: JSON.stringify(frame) }));
  }, stale);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(historyRequests.slice(historyCount), [120, 5, 480]);
  assert.deepEqual(streamRequests.slice(streamCount), [480]);
  assert.equal(openStreams.size, 1);
  assert.equal(await picker.getAttribute("aria-label"), "Candle interval: 8 hours");
  await waitFrame(480);
  assert.ok(await page.locator("#chartMessage").isHidden());

  // A failed current history request leaves the active chart intact and retries only the target.
  const failed120 = hold(pendingHistory, 120);
  const failedFrom = historyRequests.length;
  const failedStreamsFrom = streamRequests.length;
  const oldQuote = localize(await page.locator("#quoteStamp").textContent());
  await change(120, 480);
  await waitRequest(historyRequests, failedFrom, 120);
  await assertActive(480, oldQuote);
  const failed = historyResponse(page, 120);
  failed120(503);
  await failed;
  const retry = page.locator("#chartMessage").getByRole("button", { name: "Retry" });
  await retry.waitFor();
  assert.match(await page.locator("#chartMessage").textContent(), /2h candles could not load.*Showing 8h candles/);
  await assertActive(480, oldQuote);
  assert.equal(openStreams.size, 1);
  await retry.click();
  await waitFrame(120);
  assert.deepEqual(historyRequests.slice(failedFrom), [120, 120]);
  assert.deepEqual(streamRequests.slice(failedStreamsFrom), [120]);
  assert.deepEqual(connections, ["GET /api/v1/feed", "POST /api/v1/connect"]);
  assert.deepEqual(serverErrors, []);
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(upstream, []);
  await changeZone("Asia/Kolkata", "Mumbai");
  await change(60, 120);
  await waitFrame(60);
  const hourly = frames.get(60).candles;
  const expectedMumbai = new Set(hourly.map(({ time }) => marketTime(60, time, dayAndTime)));
  const drawnMumbai = (await page.evaluate(() => [...new Set(window.intervalQA.axis)]))
    .map(localize).filter(label => /Dec,/.test(label));
  const halfHourAxis = drawnMumbai.some(label => expectedMumbai.has(label));
  const mumbaiQuote = localize(await page.locator("#quoteStamp").textContent());
  const failStream = hold(pendingFrames, 30);
  const streamBeforeFailure = streamRequests.length;
  await change(30, 60);
  await waitRequest(streamRequests, streamBeforeFailure, 30);
  await assertActive(60, mumbaiQuote);
  failStream("fail");
  await retry.waitFor();
  assert.match(await page.locator("#chartMessage").textContent(), /30m candles could not load.*Showing 1h candles/);
  await assertActive(60, mumbaiQuote);
  await retry.click();
  await waitFrame(30);
  assert.equal(connections.length, 2);

  const loseFeed = hold(pendingHistory, 120);
  const historyBeforeReconnect = historyRequests.length;
  const activeQuote = localize(await page.locator("#quoteStamp").textContent());
  await change(120, 30);
  await waitRequest(historyRequests, historyBeforeReconnect, 120);
  loseFeed(409);
  await retry.waitFor();
  await assertActive(30, activeQuote);
  assert.equal(connections.length, 2);
  await retry.click();
  await waitFrame(120);
  assert.deepEqual(connections.slice(2), ["GET /api/v1/feed", "POST /api/v1/connect"]);
  await page.evaluate(items => localStorage.setItem("td-saved-symbols", JSON.stringify(items)), listings);
  async function chooseListing(item) {
    await page.locator("#watchlistButton").click();
    await page.locator("#watchlistPanel").getByRole("button", {name:new RegExp(item.name)}).click();
    await page.waitForFunction(text => document.querySelector("#analysisSymbol")?.textContent.startsWith(text), item.id + " · ")
      .catch(async error => { throw new Error(JSON.stringify({target:item.id, actual:await page.locator("#analysisSymbol").textContent(),
        message:await page.locator("#chartMessage").textContent(), pageErrors,serverErrors}), {cause:error}); });
    await page.waitForFunction(() => /\d/.test(document.querySelector("#price").textContent));
  }
  await chooseListing(listings[0]);
  const thread = page.locator("#answers"), draft = page.locator("#question");
  assert.equal(await thread.locator("article").count(), 0);
  await ask("Mark the visible high and low");
  await ask("Share this chart");
  const shared = await thread.getByRole("link", {name:/Open chart view/}).getAttribute("href");
  const originalId = new URL(shared, origin).searchParams.get("snapshot");
  assert.equal(snapshots.get(originalId).symbol, listings[0].id);
  await draft.fill("Nasdaq draft after the range reading");
  await chooseListing(listings[1]);
  assert.equal(await draft.inputValue(), "");
  assert.doesNotMatch(await thread.textContent(), /Nasdaq/);
  holdModel = Promise.withResolvers();
  await draft.fill("Explain the delayed venue reading");
  const requestingModel = page.waitForRequest(req => new URL(req.url()).pathname === "/api/v1/research/chart");
  await draft.press("Enter");
  await requestingModel;
  await chooseListing(listings[0]);
  holdModel.resolve();
  assert.equal(await draft.inputValue(), "Nasdaq draft after the range reading");
  assert.doesNotMatch(await thread.textContent(), /delayed venue|Evidence for AAPL@XNYS/);
  await thread.getByText("Mark the visible high and low", {exact:true}).waitFor();
  const activePeriod = (await page.locator("#analysisSymbol").textContent()).split(" · ")[1];
  if (activePeriod !== "30m") await change(30, options.find(([, , short]) => short === activePeriod)[0]);
  await waitFrame(30);
  assert.equal(await draft.inputValue(), "Nasdaq draft after the range reading");
  const intervalAnswer = await ask("Explain the price action on this chart");
  assert.match(await intervalAnswer.innerText(), /AAPL@XNAS at 30 minutes/);
  assert.equal(modelRequests.at(-1).chart.intervalMinutes, 30);
  assert.ok(modelRequests.at(-1).input.conversation.some(({text}) => text.includes("range") || text.includes("high and low")));
  await page.locator("#chartType").click();
  await page.getByRole("menuitemradio", { name:/Heikin Ashi/i }).click();
  const restyled = await ask("Explain the price action in this chart style");
  assert.match(await restyled.innerText(), /30 minutes in heikin/);
  await draft.fill("Retain this draft after reload");
  await page.reload();
  await page.locator("#analysisSymbol").getByText(/AAPL@XNAS.*30m/).waitFor();
  if (await draft.isHidden()) await page.locator("#askQuick").click();
  assert.equal(await draft.inputValue(), "Retain this draft after reload");
  await thread.getByText(/Evidence for AAPL@XNAS at 30 minutes in heikin/).waitFor();
  assert.equal(await thread.getByRole("link",{name:/Open chart view/}).getAttribute("href"), shared);
  assert.equal(await thread.getByRole("link",{name:/Open original chart/}).count(), 1);
  const rawStorage = await page.evaluate(() => localStorage.getItem("td-analyst-threads-v1"));
  assert.doesNotMatch(rawStorage, /"(?:rows|candles|pattern|levels|symbolData)"/);
  assert.match(rawStorage, /AAPL@XNAS/);
  assert.match(rawStorage, /AAPL@XNYS/);
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(serverErrors, []);
  assert.deepEqual(upstream, []);
  console.log(JSON.stringify({
    browser: browser.version(), results, sessionAnswers, hoverProbe, dateLabelsPreservedInNewYork: true,
    staleHistoryAndStreamIgnored: true, keptActiveChartWhileLoading: true, recoveredAfterHistoryFailure: true,
    recoveredAfterStreamFailure: true, recoveredAfterFeedLoss: true,
    halfHourAxis, drawnMumbai, connectionRequests: connections.slice(0, 2),
    retryAfterFeedLoss: connections.slice(2, 4), upstreamRequests: upstream.length,
    threadPersistence: { testedVenues:listings.map(row => row.id), chartType:true, interval:true, reload:true, staleReplyIgnored:true },
  }, null, 2));
  for (const { interval, title } of sessionAnswers.filter(({ interval }) => interval >= 1440))
    assert.equal(title, "Choose an intraday candle for session hours", "date-only session " + interval);
  assert.ok(halfHourAxis, "Hourly Canvas labels must retain nonzero local minutes: " + drawnMumbai.join(", "));
} finally {
  await browser?.close();
  for (const pending of pendingHistory.values()) pending.resolve(503);
  for (const pending of pendingFrames.values()) pending.resolve();
  for (const response of openStreams) response.end();
  server.closeAllConnections();
  server.close();
}
