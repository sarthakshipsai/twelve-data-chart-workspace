// Browser check for Research Chat. Provider and Codex responses are fixtures.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname } from "node:path";
import { strategyRule } from "../public/strategy-rules.js";
import { validatePlan } from "../strategy-service.mjs";

const require = createRequire(import.meta.url);
const { chromium, webkit } = require(process.env.PLAYWRIGHT_PATH || "playwright");
const origin = "http://127.0.0.1:4196";
const root = new URL("../public/", import.meta.url);
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".ttf": "font/ttf" };
const browser = process.env.QA_BROWSER === "webkit"
  ? await webkit.launch()
  : await chromium.launch({ channel: "chrome" });
const context = await browser.newContext({
  viewport: { width: 1200, height: 850 }, hasTouch: true, serviceWorkers: "block",
});
context.setDefaultTimeout(5000);
const upstream = [], runRequests = [], chatRequests = [], planRequests = [], errors = [];
const reports = new Map();
let interruptReport;
let releaseFirstRun;
const firstRunGate = new Promise((resolve) => { releaseFirstRun = resolve; });
const screenId = "11111111-1111-4111-8111-111111111111";
const backtestId = "22222222-2222-4222-8222-222222222222";
const customId = "33333333-3333-4333-8333-333333333333";
const sizedRsiId = "44444444-4444-4444-8444-444444444444";
const niftyTodayId = "55555555-5555-4555-8555-555555555555";
const niftyLatestId = "66666666-6666-4666-8666-666666666666";
const fixtureDate = Date.parse("2026-01-02T00:00Z") / 1_000;
const niftyPrompt = "Nifty 500 stocks with LTP within 5% of their 52-week high and today's volume at least 1.5 times the 20-day average volume";
const drafted = {
  mode: "backtest", strategy: "custom", symbols: ["AAPL"], interval: 1440, bars: 250, feeBps: 10,
  rules: { entry: { kind: "donchian", period: 18 }, exit: { kind: "hold", bars: 4 }, contractingRange: false },
  dateRange: { from: "2025-01-01", to: "2025-12-31" },
  sizing: { capital: 10_000, units: 1 }, slippageBps: 3,
};

await context.addInitScript(() => {
  if (!localStorage.getItem("td-zone")) localStorage.setItem("td-zone", "America/New_York");
});
await context.route("**/*", async (route) => {
  const request = route.request(), url = new URL(request.url());
  if (url.origin !== origin) {
    upstream.push(url.href);
    return route.abort();
  }
  if (url.pathname === "/api/v1/research/chat") {
    const body = request.postDataJSON();
    chatRequests.push(body);
    if (body.question === "Why is this report unavailable?")
      return route.fulfill({ status: 502, json: { error: "GET /time_series?mic_code=XNYS&symbol=AAPL failed with a warm-up exception" } });
    return route.fulfill({ json: {
      text: "**Finding:** The gain and drawdown come from the recorded candles. The report shows a 3% return.\n\n- **Benchmark:** Down 1%.\n- Drawdown stayed at 2%.",
      source: "Codex", runId: backtestId, focus: { symbol: "EUR/USD", time: fixtureDate + 14400 },
    } });
  }
  if (url.pathname === "/api/v1/research/plan") {
    const body = request.postDataJSON();
    planRequests.push(body);
    if (body.question === "Try MSFT instead")
      return route.fulfill({ json: { plan: { ...body.priorPlan, symbols: ["MSFT"] } } });
    if (body.question === "Use 12 bps instead")
      return route.fulfill({ json: { plan: { ...body.priorPlan, feeBps: 12 } } });
    return route.fulfill({ json: body.clarification
      ? { plan: drafted }
      : { question: "Which candle interval and dates should I use?" }
    });
  }
  if (url.pathname === "/api/v1/research/run") {
    const plan = request.postDataJSON();
    runRequests.push(plan);
    if (plan.strategy === "equityHighVolume") {
      const latest = plan.session === "latest";
      const result = {
        id: latest ? niftyLatestId : niftyTodayId, plan, kind:"equityHighVolume",
        dataSource:"Twelve Data", asOf:Date.parse("2026-12-13T13:05Z") / 1_000,
        universeSource:{ publisher:"NSE Indices", fetchedAt:"2026-12-13T09:00:00Z" },
        sessionDate:latest ? "2026-12-11" : "2026-12-13", sessionStatus:latest ? "closed" : "no-session",
        status:latest ? "partial" : "no-session",
        ...(latest && { priceAsOf:Date.parse("2026-12-11T10:00Z") / 1_000, priceKind:"session-close", volumeStatus:"complete-session" }),
        matches:latest ? [
          { symbol:"BHARTIARTL", name:"Bharti Airtel", price:2120.65, high:2194, distancePct:3.34, volume:280000, averageVolume:100000, volumeMultiple:2.8 },
          { symbol:"RELIANCE", name:"Reliance Industries", price:1560.90, high:1574, distancePct:0.83, volume:245560, averageVolume:100000, volumeMultiple:2.4556 },
        ] : [],
        coverage:latest ? { total:500, evaluated:478, missing:22, reasons:[{reason:"NSE history unavailable", count:22}],
          unavailable:[{symbol:"TCS", reason:"NSE history unavailable"}] } : {total:500, evaluated:0, missing:500},
        note:latest ? "Members without the required data were not ranked." : "NSE has no trading session on Sunday.",
      };
      reports.set(result.id, result);
      return route.fulfill({ status:201, json:result });
    }
    if (runRequests.length === 2) await firstRunGate;
    const backtest = plan.mode === "backtest";
    const from = plan.dateRange ? Date.parse(plan.dateRange.from) / 1_000 : fixtureDate;
    const step = plan.interval * 60;
    const bars = backtest ? 4 : 3;
    const to = from + (bars - 1) * step;
    const rows = plan.symbols.map((symbol) => ({
      symbol, from, to, bars, warmupBars: 21,
      close: 150.1234, currency: "USD", signal: "Entry signal",
      evidence: backtest ? { before: 28.5, value: 31.2 } : { upper: 145, lower: 131 },
      candleContext: [{ time:from - step, open:141, high:154, low:134, close:135, complete:true }],
      series: Array.from({ length: bars }, (_, index) => ({
        time: from + index * step, open: 140 + index, high: 154, low: 132, close: 150, complete:true,
        ...(index === 2 ? { signal: "entry" } : {}),
        ...(backtest ? { equityPct: index, buyHoldPct: -index / (bars - 1) } : {}),
      })),
      ...(backtest ? {
        returnPct: 3, buyHoldPct: -1, maxDrawdownPct: 2,
        trades: [{ entrySignal: from, entryTime: from + step, entryPrice: 145, exitSignal: from + 2 * step, exitTime: from + 3 * step, exitPrice: 150, returnPct: 3 }],
      } : {}),
    }));
    if (!backtest && rows[2]) rows[2] = { symbol: rows[2].symbol, error: "Market history unavailable" };
    const result = {
      id: plan.strategy === "custom" ? customId : backtest ? backtestId : screenId,
      plan, source: "Twelve Data", asOf: Math.max(fixtureDate, to + step),
      rule: strategyRule(plan), rows,
    };
    reports.set(result.id, result);
    return route.fulfill({ status: 201, json: result });
  }
  if (url.pathname.startsWith("/api/v1/research/runs/")) {
    const id = url.pathname.split("/").at(-1);
    if (interruptReport === id) {
      interruptReport = undefined;
      return route.abort("internetdisconnected");
    }
    const run = reports.get(id);
    return run
      ? route.fulfill({ json: run })
      : route.fulfill({ status: 404, json: { error: "This research run has expired." } });
  }
  if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 404 });
  const file = new URL(url.pathname.slice(1), root);
  assert.ok(file.href.startsWith(root.href));
  try {
    return route.fulfill({
      body: await readFile(file),
      contentType: mime[extname(url.pathname)] || "application/octet-stream",
    });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return route.fulfill({ status: 404 });
  }
});

try {
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin + "/research-chat.html");
  const button = (name) => page.getByRole("button", { name, exact: true });
  const prompt = page.getByLabel("Research prompt");
  const transcript = page.getByRole("log");
  const starters = page.getByRole("list", { name: "Example prompts" });
  const task = page.getByRole("group", { name: "Research task" });
  const preview = page.locator("#researchPreview");
  const report = page.locator("#researchReport");
  const history = page.locator("#researchHistoryPanel");
  const historyDrawer = page.getByRole("dialog", { name: "History" });
  const tab = (name) => page.getByRole("tab", { name, exact: true });
  const screenshot = async (state) => {
    if (!process.env.RESEARCH_TEST_SCREENSHOT) return;
    const ext = extname(process.env.RESEARCH_TEST_SCREENSHOT);
    await page.screenshot({ path: process.env.RESEARCH_TEST_SCREENSHOT.replace(ext, "-" + state + ext) });
  };

  await page.getByRole("heading", { name: "Explore a market" }).waitFor();
  assert.equal(await page.locator("canvas").count(), 0);
  assert.equal(await page.locator("#researchMain").getAttribute("data-report-open"), "false");
  assert.ok(await page.locator("#researchResultsPane").isHidden());
  assert.ok(await button("Send").isDisabled());
  assert.equal(await page.getByRole("link", { name: "Earnings", exact: true }).count(), 0);
  assert.equal(await starters.getByRole("button").count(), 3);
  assert.match(await starters.innerText(), /If BTC\/USD trades above its 20-day high/);
  assert.equal(await task.getByRole("button", { name: "Ask" }).getAttribute("aria-pressed"), "true");
  assert.ok(await page.getByRole("complementary", { name: "History" }).isVisible());
  assert.ok(await historyDrawer.isHidden());
  await button("Close history").click();
  assert.ok(await history.isHidden());
  await button("History").click();
  assert.ok(await history.isVisible());
  await screenshot("desktop-welcome");
  assert.equal(await button("Prompt guide").count(), 0);
  const composer = page.locator("#researchComposer");
  assert.ok((await starters.boundingBox()).y >= (await composer.boundingBox()).y + (await composer.boundingBox()).height);
  const askSamples = [
    [/BTC\/USD.*prior|BTC\/USD.*20-day high/, /12%.*20% maximum drawdown/, /RSI\(14\).*28 to 32.*Donchian/],
    [/EUR\/USD.*four-hour candles/, /Apple.*opens 2% higher/, /SPY closes at 100.*opens at 103/],
  ];
  const verifyAskSamples = async (samples) => {
    assert.equal(await starters.getByRole("button").count(), samples.length);
    for (const [index, text] of samples.entries()) {
      await starters.getByRole("button").nth(index).press("Enter");
      assert.match(await prompt.inputValue(), text);
      assert.ok(await button("Send").isEnabled());
    }
  };
  await verifyAskSamples(askSamples[0]);
  assert.equal(await button("More examples").getAttribute("aria-controls"), "researchStarters");
  await button("More examples").press("Enter");
  assert.equal(await page.locator("#researchExampleStatus").textContent(), "Showing examples 4 to 6 of 6.");
  assert.ok(await button("Previous examples").evaluate((element) => element === document.activeElement));
  // WebKit on macOS uses Option-Tab to include every page control.
  await page.keyboard.press(process.platform === "darwin" && process.env.QA_BROWSER === "webkit" ? "Alt+Tab" : "Tab");
  assert.ok(await starters.getByRole("button").first().evaluate((element) => element === document.activeElement));
  await verifyAskSamples(askSamples[1]);
  await button("Previous examples").press("Enter");
  assert.equal(await page.locator("#researchExampleStatus").textContent(), "Showing examples 1 to 3 of 6.");
  assert.match(await starters.innerText(), /upper wick/);
  assert.match(await prompt.inputValue(), askSamples[1].at(-1));
  await button("More examples").press("Enter");
  await prompt.fill("");
  await task.getByRole("button", { name: "Screen" }).press("Enter");
  assert.equal(await task.getByRole("button", { name: "Screen" }).getAttribute("aria-pressed"), "true");
  assert.ok(await button("More examples").isVisible());
  assert.equal(await page.locator("#researchExampleStatus").textContent(), "");
  assert.match(await starters.innerText(), /screen Bitcoin, Ethereum and Solana.*250 completed daily candles/);
  await prompt.fill("Apple breakout on daily candles.");
  await button("Review plan").click();
  await preview.getByText("Review screen").waitFor();
  await button("Edit prompt").click();
  await task.getByRole("button", { name: "Backtest" }).click();
  assert.match(await starters.innerText(), /backtest Donchian breakouts on Apple over 250 completed daily candles with 10 bps in fees per side/);
  await button("Review plan").click();
  await preview.getByText("Review backtest").waitFor();
  await button("Edit prompt").click();
  await button("New chat").click();

  // A typed draft and a locally parsed review can both be resumed without an API call.
  await task.getByRole("button", { name: "Backtest" }).click();
  const unfinished = "Apple breakout on daily candles over 200 candles";
  await prompt.fill(unfinished);
  await button("New chat").click();
  assert.equal(await prompt.inputValue(), "");
  await history.getByRole("button", { name: /Apple breakout.*200 candles.*Draft/ }).click();
  assert.equal(await prompt.inputValue(), unfinished);
  assert.equal(await task.getByRole("button", { name: "Backtest" }).getAttribute("aria-pressed"), "true");
  await button("Review plan").click();
  await preview.getByText("Latest 200 candles").waitFor();
  await page.reload();
  await preview.getByText("Latest 200 candles").waitFor();
  assert.equal(await prompt.inputValue(), unfinished);
  assert.ok(await history.getByRole("button", { name: /Apple breakout.*200 candles.*Plan ready/ }).isVisible());
  await screenshot("desktop-history-review");
  await button("New chat").click();

  const scenarios = {
    Screen: [
      [/Bitcoin · September breakout/, /Markets\s+BTC\/USD/, /Dates.*Sept? 2026/s],
      [/Euro · September RSI recovery/, /Markets\s+EUR\/USD/, /Dates.*Sept? 2026/s],
      [/Crypto at the daily close/, /BTC\/USD, ETH\/USD, SOL\/USD/, /Price interval\s+Daily/],
      [/FX momentum after a selloff/, /EUR\/USD, GBP\/USD, USD\/JPY/, /Price interval\s+Every 4 hours/],
      [/Weekly tech watchlist/, /NVDA, AAPL, MSFT/, /Price interval\s+Weekly/],
      [/US tech bounce watch/, /AMZN, GOOGL, META/, /RSI recovery/],
      [/Yen pairs during the day/, /USD\/JPY, EUR\/JPY, GBP\/JPY/, /Price interval\s+Every 1 hour/],
      [/Altcoin trend crossover/, /SOL\/USD, DOGE\/USD, XRP\/USD/, /20-period SMA crosses above the 50-period SMA/],
    ],
    Backtest: [
      [/Bitcoin · follow a breakout to its exit/, /Markets\s+BTC\/USD/, /Dates.*Oct 2026/s],
      [/Euro · review a completed RSI trade/, /Markets\s+EUR\/USD/, /Dates.*Sept? 2026/s],
      [/Apple breakouts after fees/, /Markets\s+AAPL/, /Trading fee\s+0\.1%/],
      [/Euro bounce after a selloff/, /Markets\s+EUR\/USD/, /Trading fee\s+0\.05%/],
      [/Bitcoin and Ethereum side by side/, /BTC\/USD, ETH\/USD/, /Price interval\s+Daily/],
      [/Nvidia’s longer trend/, /Markets\s+NVDA/, /preceding 55 candles/],
      [/S&P 500 rebounds/, /Markets\s+SPY/, /Latest 500 candles/],
      [/Sterling trend crossover/, /Markets\s+GBP\/USD/, /10-period SMA crosses below the 30-period SMA/],
    ],
  };
  for (const [mode, items] of Object.entries(scenarios)) {
    await task.getByRole("button", { name: mode }).click();
    for (const [index, [name, markets, setting]] of items.entries()) {
      if (index === 3 || index === 6) await button("More examples").click();
      assert.equal(await starters.getByRole("button").count(), index < 6 ? 3 : 2);
      await starters.getByRole("button", { name }).click();
      await button("Review plan").click();
      await preview.getByText("Review " + mode.toLowerCase()).waitFor();
      assert.match(await preview.innerText(), markets);
      assert.match(await preview.innerText(), setting);
      const plan = await page.evaluate(async () => {
        const { openResearchHistory } = await import("/research-history.js");
        const saved = openResearchHistory(localStorage).initial;
        return saved.chats.find((item) => item.id === saved.active).review.plan;
      });
      assert.deepEqual(validatePlan(plan), plan);
      await button("Edit prompt").click();
    }
  }
  assert.equal(runRequests.length + planRequests.length + chatRequests.length, 0);
  await prompt.fill("");
  await button("New chat").click();

  assert.equal(await button("Connect an agent").count(), 0);
  assert.equal(await button("Ask Codex").count(), 0);

  await task.getByRole("button", { name: "Screen" }).click();
  await starters.getByRole("button", { name: /Crypto at the daily close/ }).press("Enter");
  assert.match(await prompt.inputValue(), /Bitcoin, Ethereum and Solana/);
  assert.equal(runRequests.length + planRequests.length + chatRequests.length, 0);
  assert.ok(await prompt.evaluate((element) => element === document.activeElement));
  await task.getByRole("button", { name: "Backtest" }).click();
  await button("Review plan").click();
  assert.equal(runRequests.length, 0);
  assert.ok(await page.locator("#researchSubmit").isHidden());
  assert.equal(await page.locator("#researchMain").getAttribute("data-report-open"), "true");
  assert.match(await preview.innerText(), /BTC\/USD, ETH\/USD, SOL\/USD/);
  assert.match(await preview.innerText(), /Latest 250 candles/);
  assert.match(await preview.innerText(), /Price interval\s+Daily/);
  assert.match(await preview.innerText(), /Review screen/);
  assert.doesNotMatch(await preview.innerText(), /GET|time_series|warm-up|bps/i);
  await button("Run screen").click();
  await report.getByRole("heading", { name: "Donchian breakout" }).waitFor();
  assert.ok(await starters.isHidden());
  assert.ok(await task.isHidden());
  assert.deepEqual(runRequests[0], {
    mode: "screen", strategy: "channel", symbols: ["BTC/USD", "ETH/USD", "SOL/USD"],
    interval: 1440, bars: 250, feeBps: 0,
  });
  assert.match(await report.innerText(), /Jan 2026/);
  assert.match(await report.innerText(), /Trading dates/);
  await report.getByText("Rules & assumptions", { exact: true }).click();
  assert.match(await report.innerText(), /Prior high\s+145/);
  assert.ok(await report.locator("canvas").isVisible());
  await button("SOL/USD · unavailable").click();
  assert.match(await report.innerText(), /Price history is unavailable for this market/);
  await button("BTC/USD").click();
  const save = report.locator(".rrSave");
  await save.click();
  assert.equal(await save.innerText(), "Saved");
  assert.ok(await save.isDisabled());
  await button("Run again").click();
  assert.equal(runRequests.length, 1);
  await button("Edit prompt").click();

  await prompt.fill("Backtest RSI recovery on EUR/USD over 2,500 daily bars.");
  await prompt.press("Enter");
  assert.match(await page.getByRole("alert").innerText(), /candle count from 2 to 1,000/);
  assert.equal(runRequests.length + chatRequests.length + planRequests.length, 1);

  await prompt.fill("Backtest RSI recovery on EUR/USD over 250 four-hour bars with 10 bps.");
  await button("Review plan").click();
  assert.match(await preview.innerText(), /Trading fee\s+0.1% when buying or selling/);
  assert.match(await preview.innerText(), /Price interval\s+Every 4 hours/);
  await button("Run backtest").click();
  const runStatus = page.locator("#researchReportStatus");
  await runStatus.getByText("Running the backtest…").waitFor();
  assert.equal(await runStatus.evaluate(el => getComputedStyle(el, "::before").animationName), "pending-spin");
  assert.ok(await page.locator("#researchActivity").isHidden(), "Only the result pane shows the running state on desktop");
  await page.emulateMedia({reducedMotion:"reduce"});
  assert.equal(await runStatus.evaluate(el => getComputedStyle(el, "::before").animationName), "none");
  await page.emulateMedia({reducedMotion:"no-preference"});
  assert.ok(await report.getByRole("heading", { name: "Donchian breakout" }).isVisible());
  releaseFirstRun();
  const backtest = report.getByRole("heading", { name: "RSI recovery" });
  await backtest.waitFor();
  assert.equal(runRequests[1].interval, 240);
  assert.equal(runRequests[1].feeBps, 10);
  assert.match(await report.innerText(), /3\.00%/);
  assert.match(await report.innerText(), /New York time/);
  await report.getByText("Trade log", { exact: true }).click();
  assert.ok(await report.getByRole("table").isVisible());
  assert.equal(new URL(page.url()).searchParams.get("run"), backtestId);
  assert.ok(await transcript.getByRole("button", { name: /Screen · Donchian breakout/ }).isVisible());
  assert.ok(await transcript.getByRole("button", { name: /Backtest · RSI recovery/ }).isVisible());

  assert.match(await page.locator("#selectedResearchRun").innerText(), /RSI recovery.*EUR\/USD/);
  await prompt.fill("Explain the drop while the position was open.");
  assert.equal(chatRequests.length, 0);
  await button("Send").click();
  await transcript.getByText("The gain and drawdown come from the recorded candles.").waitFor();
  assert.equal(await transcript.locator(".researchReplyLead").textContent(), "The gain and drawdown come from the recorded candles.");
  assert.equal(await transcript.locator(".researchReply li").count(), 2);
  assert.doesNotMatch(await transcript.locator(".researchReply").innerText(), /\*\*Finding|\*\*Benchmark/);
  assert.equal(chatRequests[0].consent, true);
  assert.equal(chatRequests[0].runId, backtestId);
  assert.equal(chatRequests[0].conversation.length, 2);
  assert.ok(await backtest.isVisible());
  assert.equal(await button("Price").getAttribute("aria-pressed"), "true");
  await screenshot("desktop-answer");

  await button("Remove run context").click();
  await page.reload();
  await transcript.getByText("The gain and drawdown come from the recorded candles.").waitFor();
  await backtest.waitFor();
  assert.ok(await page.locator("#selectedResearchRun").isHidden());
  assert.equal(await page.evaluate(() => /"(?:series|candleContext)"/.test(localStorage.getItem("td-research-chats"))), false);
  const requestsBeforeGreeting = [chatRequests.length, planRequests.length, runRequests.length];
  await prompt.fill("Hello!");
  await prompt.press("Enter");
  await transcript.getByText("Hi!", { exact: true }).waitFor();
  assert.match(await transcript.locator(".researchReply").last().innerText(), /screen markets, test a strategy, or understand a result/);
  assert.deepEqual([chatRequests.length, planRequests.length, runRequests.length], requestsBeforeGreeting);
  assert.ok(await backtest.isVisible());
  await button("New chat").click();
  assert.ok(await transcript.isHidden());
  assert.equal(new URL(page.url()).searchParams.has("run"), false);
  assert.equal(await report.locator("canvas").count(), 0);
  for (const [width, height] of [[1024, 720], [768, 680], [390, 680], [320, 360]]) {
    await page.setViewportSize({ width, height });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, width + "px welcome overflows horizontally");
    assert.ok(await page.getByRole("link", { name: "Research Chat", exact: true }).isVisible());
    assert.ok(await tab("Results").isHidden());
    const promptRect = await prompt.boundingBox();
    assert.ok(promptRect.y >= 0 && promptRect.y + promptRect.height <= height);
    const header = await page.getByRole("banner").boundingBox();
    assert.equal(header.height, width <= 400 ? 80 : 55);
    assert.ok(promptRect.y >= header.y + header.height);
    assert.equal(await starters.getByRole("button").count(), 3);
    const welcome = await page.getByRole("heading", { name: "Explore a market" }).boundingBox();
    const visibleThread = await page.locator("#researchThread").boundingBox();
    assert.ok(welcome.y >= visibleThread.y && welcome.y + welcome.height <= visibleThread.y + visibleThread.height + 1,
      JSON.stringify({ welcome, visibleThread }));
    if (width === 1024 || width === 390) await screenshot("welcome-" + width);
    if (width === 1024) {
      await button("History").click();
      await historyDrawer.waitFor();
      await button("Close history").click();
      await historyDrawer.waitFor({ state: "hidden" });
    }
  }
  await screenshot("short-welcome");
  await page.setViewportSize({ width: 320, height: 680 });
  await task.getByRole("button", { name: "Backtest" }).tap();
  await starters.getByRole("button", { name: /Apple breakouts after fees/ }).waitFor();
  await screenshot("mobile-starters");
  await button("More examples").tap();
  await starters.getByRole("button", { name: /Nvidia’s longer trend/ }).waitFor();
  await screenshot("mobile-more-examples");
  await button("More examples").tap();
  await starters.getByRole("button", { name: /Sterling trend crossover/ }).waitFor();
  await button("First examples").tap();
  await starters.getByRole("button", { name: /Apple breakouts after fees/ }).waitFor();
  await button("History").tap();
  await historyDrawer.waitFor();
  const drawer = await historyDrawer.boundingBox();
  assert.equal(drawer.x, 0);
  assert.ok(drawer.width < 320 && drawer.height === 680);
  await screenshot("mobile-history");
  await page.keyboard.press("Escape");
  assert.ok(await historyDrawer.isHidden());
  assert.equal(await button("History").evaluate((element) => element === document.activeElement), true);
  await button("History").tap();
  await historyDrawer.getByRole("button", { name: /Donchian breakout.*BTC/ }).tap();
  await preview.getByRole("heading", { name: "Donchian breakout" }).waitFor();
  assert.equal(await tab("Results").getAttribute("aria-selected"), "true");
  assert.equal(runRequests.length, 2);
  await tab("Chat").tap();
  await button("Review plan").tap();
  assert.equal(await tab("Results").getAttribute("aria-selected"), "true");
  await button("Edit prompt").tap();
  await button("History").tap();
  await historyDrawer.getByRole("button", { name: /screen Bitcoin, Ethereum and Solana/i }).tap();
  await transcript.getByText("The gain and drawdown come from the recorded candles.").waitFor();
  await button("View candle").tap();
  assert.equal(await tab("Results").getAttribute("aria-selected"), "true");
  await backtest.waitFor();
  assert.equal(await button("Price").getAttribute("aria-pressed"), "true");
  await tab("Chat").tap();
  await transcript.getByRole("button", { name: /Screen · Donchian breakout/ }).tap();
  await report.getByRole("heading", { name: "Donchian breakout" }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await button("Switch to light theme").tap();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
  const contrast = await report.locator(".rrSymbols [aria-pressed=true]").evaluate((element) => {
    const style = getComputedStyle(element);
    const luminance = (color) => {
      const rgb = color.match(/[\d.]+/g).slice(0, 3).map((channel) => Number(channel) / 255);
      const linear = rgb.map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
      return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
    };
    return {
      contrast: (luminance(style.backgroundColor) + 0.05) / (luminance(style.color) + 0.05),
      foreground: style.color,
      background: style.backgroundColor,
      blueSoft: style.getPropertyValue("--blueSoft"),
    };
  });
  assert.ok(contrast.contrast >= 4.5, "Selected symbol needs accessible text contrast in light mode: " + JSON.stringify(contrast));
  await screenshot("mobile-report");

  interruptReport = screenId;
  await page.reload();
  const reportStatus = page.locator("#researchReportStatus");
  await reportStatus.getByText(/could not be loaded.*saved figures/i).waitFor();
  await report.getByRole("heading", { name: "Donchian breakout" }).waitFor();
  assert.equal(await report.locator("canvas").count(), 0);
  assert.equal(new URL(page.url()).searchParams.get("run"), screenId);
  await button("Retry report").tap();
  await reportStatus.waitFor({ state: "hidden" });
  await report.locator("canvas").first().waitFor();

  reports.delete(screenId);
  await page.reload();
  await page.getByText(/recorded chart series has expired/).waitFor();
  await report.getByRole("heading", { name: "Donchian breakout" }).waitFor();
  assert.equal(await report.locator("canvas").count(), 0);
  await page.evaluate(() => Object.keys(localStorage).filter((key) => key === "td-research-chats" ||
    key.startsWith("td-research-chats:pending:")).forEach((key) => localStorage.removeItem(key)));
  await page.goto(origin + "/research-chat.html?run=" + backtestId);
  await backtest.waitFor();
  await tab("Chat").tap();
  await page.getByRole("heading", { name: "Ask about this backtest" }).waitFor();
  assert.ok(await transcript.isHidden());
  const comparisonPrompt = starters.getByRole("button", { name: /How did this strategy compare with buying and holding/ });
  await comparisonPrompt.waitFor();
  assert.ok(await button("More examples").isHidden());
  assert.ok(await task.isHidden());
  const requestCount = runRequests.length + planRequests.length + chatRequests.length;
  await comparisonPrompt.tap();
  assert.equal(await prompt.inputValue(), "How did this strategy compare with buying and holding?");
  assert.equal(runRequests.length + planRequests.length + chatRequests.length, requestCount);
  assert.match(await page.locator("#selectedResearchRun").innerText(), /RSI recovery/);

  await page.setViewportSize({ width: 1200, height: 850 });
  await history.waitFor();
  await button("New chat").click();
  const draftQuestion = "Would buying Apple when its price breaks the prior 18 highs have worked? Hold for four sessions.";
  await prompt.fill(draftQuestion);
  await prompt.press("Enter");
  await transcript.getByText("Which candle interval and dates should I use?").waitFor();
  assert.equal(planRequests[0].question, draftQuestion);
  assert.equal(runRequests.length, 2);
  assert.equal(chatRequests.length, 1);
  assert.ok(await page.locator("#researchResultsPane").isHidden());
  await prompt.fill("Use daily candles for calendar year 2025 with 10 bps fees and 3 bps slippage.");
  await button("Send").click();
  await preview.getByRole("heading", { name: "Channel breakout" }).waitFor();
  assert.equal(planRequests[1].question, draftQuestion);
  assert.match(planRequests[1].clarification, /calendar year 2025/);
  assert.match(await preview.innerText(), /1 Jan\s*–\s*31 Dec 2025/);
  assert.match(await preview.innerText(), /preceding 18 candles/);
  assert.match(await preview.innerText(), /Hold for 4 completed candles/);
  assert.doesNotMatch(await preview.innerText(), /1 unit|slippage/i);
  await screenshot("desktop-plan");
  await preview.getByText("Assumptions", { exact: true }).click();
  assert.match(await preview.innerText(), /Trade size\s+1 unit\b/);
  assert.doesNotMatch(await preview.innerText(), /\b1 units\b|GET|time_series|warm-up|bps/i);
  assert.equal(runRequests.length, 2);
  await button("Run backtest").click();
  await report.getByRole("heading", { name: "Channel breakout" }).waitFor();
  assert.deepEqual(runRequests[2], drafted);
  assert.equal(await transcript.getByText(draftQuestion, { exact: true }).count(), 1);
  await report.getByText("Rules & assumptions", { exact: true }).click();
  assert.match(await report.innerText(), /1 unit per trade/);
  assert.doesNotMatch(await report.innerText(), /\b1 units\b/);

  await prompt.fill("Try MSFT instead");
  await button("Send").click();
  await preview.getByRole("heading", { name: "Channel breakout" }).waitFor();
  assert.deepEqual(planRequests[2].priorPlan, drafted);
  assert.match(await preview.innerText(), /MSFT/);
  assert.match(await preview.innerText(), /Hold for 4 completed candles/);
  await preview.getByText("Assumptions", { exact: true }).click();
  assert.match(await preview.innerText(), /Slippage\s+0.03% when buying or selling/);
  assert.equal(runRequests.length, 3);

  const { rules, ...parameters } = drafted;
  const sizedRsi = { ...parameters, strategy: "rsi" };
  reports.set(sizedRsiId, { ...reports.get(customId), id: sizedRsiId, plan: sizedRsi, rule: strategyRule(sizedRsi) });
  await page.goto(origin + "/research-chat.html?run=" + sizedRsiId);
  await report.getByRole("heading", { name: "RSI recovery" }).waitFor();
  assert.ok(await page.getByRole("heading", { name: "Ask about this backtest" }).isVisible());
  await screenshot("linked-report");
  await prompt.fill("Use 12 bps instead");
  await button("Send").click();
  await preview.getByRole("heading", { name: "RSI recovery" }).waitFor();
  assert.equal(planRequests[3].question, "Use 12 bps instead");
  assert.deepEqual(planRequests[3].priorPlan, sizedRsi);
  assert.match(await preview.innerText(), /1 Jan\s*–\s*31 Dec 2025/);
  assert.match(await preview.innerText(), /Trading fee\s+0.12% when buying or selling/);
  await preview.getByText("Assumptions", { exact: true }).click();
  assert.match(await preview.innerText(), /Trade size\s+1 unit\b/);
  assert.match(await preview.innerText(), /Slippage\s+0.03% when buying or selling/);
  assert.equal(runRequests.length, 3);
  await button("Edit prompt").click();
  await prompt.fill("Why is this report unavailable?");
  await button("Send").click();
  await transcript.getByText("I couldn't answer that right now. Try again in a moment.").waitFor();
  assert.doesNotMatch(await transcript.innerText(), /time_series|mic_code|warm-up/i);

  await button("New chat").click();
  const priorCount = runRequests.length + planRequests.length + chatRequests.length;
  for (const mode of ["Ask", "Screen", "Backtest"]) {
    await task.getByRole("button", { name: mode, exact:true }).click();
    await prompt.fill(niftyPrompt);
    await button("Review plan").click();
    await preview.getByRole("heading", { name:"Near highs with volume" }).waitFor();
    assert.match(await preview.innerText(), /Review screen.*Nifty 500.*Today.*5%.*52-week high.*1\.5×.*prior 20/s);
    assert.doesNotMatch(await preview.innerText(), /buy signal|sell signal|entry or exit/i);
    if (mode !== "Backtest") await button("Edit prompt").click();
  }
  assert.equal(runRequests.length + planRequests.length + chatRequests.length, priorCount);
  await button("Run screen").click();
  await report.getByRole("heading", { name:"No NSE trading session" }).waitFor();
  assert.equal(await report.getByRole("table").count(), 0);
  assert.match(await report.innerText(), /13 Dec 2026.*0 of 500 members evaluated/s);
  assert.deepEqual(runRequests.at(-1), { mode:"screen", strategy:"equityHighVolume", universe:"NIFTY500", highWeeks:52,
    withinPct:5, volumePeriod:20, minVolumeMultiple:1.5, session:"today" });
  await button("Use latest completed session").click();
  await preview.getByText("Latest completed session", {exact:true}).waitFor();
  await button("Run screen").click();
  await report.getByRole("heading", { name:"Partial NSE data coverage" }).waitFor();
  assert.equal(runRequests.at(-1).session, "latest");
  assert.match(await report.innerText(), /11 Dec 2026.*2 matches.*478 of 500 members evaluated.*22 unavailable/s);
  assert.match(await report.getByRole("row").nth(2).innerText(), /RELIANCE.*₹1,560\.90.*0\.83% below.*₹1,574\.00.*2\.46×.*2,45,560.*1,00,000/s);
  assert.match(await report.getByRole("row").nth(1).innerText(), /BHARTIARTL.*2\.8×/s);
  assert.match(await report.innerText(), /Twelve Data.*NSE Indices.*Prices as of.*IST/s);
  await report.getByText("Unavailable NSE data", {exact:false}).first().click();
  assert.match(await report.innerText(), /NSE history unavailable.*22.*Affected symbols: TCS/s);
  await button("Save screen").click();
  assert.ok(await button("Saved").isDisabled());
  await page.reload();
  await report.getByRole("heading", {name:"Partial NSE data coverage"}).waitFor();
  await page.setViewportSize({width:320,height:640});
  assert.ok(await report.getByRole("row").nth(1).isVisible());
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.setViewportSize({width:1200,height:850});
  await page.reload();
  await report.getByRole("heading", {name:"Partial NSE data coverage"}).waitFor();
  await button("New chat").click();
  await task.getByRole("button", {name:"Backtest"}).click();
  await prompt.fill('I asked Research Chat for "' + niftyPrompt + '" and got a schema error.');
  const plansBeforeFeedback = planRequests.length, queriesBeforeFeedback = chatRequests.length;
  await button("Send").click();
  await transcript.locator(".researchReply").waitFor();
  assert.equal(planRequests.length, plansBeforeFeedback);
  assert.equal(chatRequests.length, queriesBeforeFeedback + 1);

  assert.deepEqual(errors, []);
  assert.deepEqual(upstream, []);
  console.log(JSON.stringify({ browser: browser.version(), screen: true, backtest: true, nifty500:true, fixtureFreeScenarioPlans: 16, examplePagination: true, clarification: true, amendments: true, lightSymbolContrast: contrast, nativeChat: true, localGreeting: true, directRun: true, timezone: true, localHistory: true, testedWidths: [1200, 1024, 768, 390, 320], upstreamRequests: 0 }));
} finally {
  releaseFirstRun();
  await browser.close();
}
