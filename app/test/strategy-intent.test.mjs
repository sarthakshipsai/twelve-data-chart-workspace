import test from "node:test";
import assert from "node:assert/strict";
import { intervals } from "../public/chart-tools.js";
import { examples } from "../public/strategy-catalog.js";
import { isNiftyHighVolumeRequest, isNiftyScreenFeedback, planFromPrompt } from "../public/strategy-intent.js";
import { equityScreenPrompt } from "../public/strategy-rules.js";
import { validatePlan } from "../strategy-service.mjs";

test("every catalog suggestion produces its intended rule and instrument scope", () => {
  const expected = {
    screen: [
      ["channel", ["BTC/USD", "ETH/USD", "SOL/USD"], 1440, 250, 0],
      ["rsi", ["EUR/USD", "GBP/USD", "USD/JPY"], 240, 120, 0],
      ["channel", ["NVDA", "AAPL", "MSFT"], 10080, 104, 0],
      ["rsi", ["AMZN", "GOOGL", "META"], 1440, 120, 0],
      ["channel", ["USD/JPY", "EUR/JPY", "GBP/JPY"], 60, 96, 0],
      ["custom", ["SOL/USD", "DOGE/USD", "XRP/USD"], 60, 120, 0, {kind:"smaCross", fast:20, slow:50}],
    ],
    backtest: [
      ["channel", ["AAPL"], 1440, 250, 10],
      ["rsi", ["EUR/USD"], 240, 250, 5],
      ["channel", ["BTC/USD", "ETH/USD"], 1440, 250, 8],
      ["custom", ["NVDA"], 10080, 156, 5, {kind:"donchian", period:55}, {kind:"donchian", period:20}],
      ["rsi", ["SPY"], 1440, 500, 3],
      ["custom", ["GBP/USD"], 60, 500, 2.5, {kind:"smaCross", fast:10, slow:30}],
    ],
  };
  for (const [mode, suggestions] of Object.entries(examples)) {
    suggestions.forEach(([label, question], index) => {
      const [strategy, symbols, interval, bars, feeBps, entry, exit = entry] = expected[mode][index];
      const plan = planFromPrompt(question, mode).plan;
      assert.deepEqual(plan, { mode, strategy, symbols, interval, bars, feeBps,
        ...(entry && {rules:{entry, exit, contractingRange:false}}),
      }, label);
      assert.deepEqual(validatePlan(plan), plan, label);
    });
  }
});

test("edited crossover prompts preserve both SMA periods and reject reversed or contradictory rules", () => {
  const prefix = "Can you backtest an SMA crossover on Apple over 200 daily candles with 5 bps per side? ";
  const request = prefix + "Buy when SMA(12) crosses above SMA(40). Sell when SMA(13) crosses below SMA(45).";
  assert.deepEqual(planFromPrompt(request, "screen").plan.rules, {
    entry: {kind:"smaCross", fast:12, slow:40}, exit: {kind:"smaCross", fast:13, slow:45}, contractingRange:false,
  });
  assert.ok(planFromPrompt(request.replace("above SMA(40)", "below SMA(40)"), "backtest").error);
  assert.ok(planFromPrompt(request.replace("SMA(12)", "SMA(90)"), "backtest").error);
  assert.ok(planFromPrompt(request.replace("SMA crossover", "Donchian breakout"), "backtest").error);
});

test("research prompts accept native intervals, issuer aliases, and qualified listings", () => {
  for (const [minutes, interval] of Object.entries(intervals)) {
    assert.equal(planFromPrompt(`Screen EURUSD for RSI on ${interval} candles`, "screen").plan.interval, Number(minutes));
  }
  assert.deepEqual(planFromPrompt(
    'Backtest Donchian on bitcoin, BRK.B@XNYS, 0700@XHKG, NASDAQ:NVDA and SAP:"Frankfurt Stock Exchange" over 1,000 thirty-minute bars with 2.5 basis points per side',
    "screen",
  ).plan, {
    mode: "backtest", strategy: "channel", symbols: ["BTC/USD", "BRK.B@XNYS", "0700@XHKG", "NVDA:NASDAQ", "SAP:Frankfurt Stock Exchange"],
    interval: 30, bars: 1000, feeBps: 2.5,
  });
  assert.equal(planFromPrompt("Backtest RSI 1h on shop with no fees", "screen").plan.interval, 60);
  assert.equal(planFromPrompt("Screen GBP/USD for RSI momentum on 1M", "screen").plan.interval, 43200);
  assert.equal(planFromPrompt("Screen GBP/USD for RSI momentum on 1m", "screen").plan.interval, 1);
});

test("an explicit follow-up inherits the last plan and updates only the requested fields", () => {
  const prior = planFromPrompt("Backtest the Donchian breakout on BTC/USD over 120 daily bars with 5 bps", "backtest").plan;
  assert.deepEqual(planFromPrompt("try on ETH/USD instead", "backtest", prior).plan, {
    ...prior, symbols: ["ETH/USD"],
  });
  assert.deepEqual(planFromPrompt("Add EUR/JPY and turn it into a screen", "backtest", prior).plan, {
    ...prior, mode: "screen", symbols: ["BTC/USD", "EUR/JPY"],
  });
  assert.deepEqual(planFromPrompt("Add EUR/JPY and use monthly bars", "backtest", prior).plan, {
    ...prior, symbols: ["BTC/USD", "EUR/JPY"], interval: 43200,
  });
  assert.deepEqual(planFromPrompt("Screen AAPL for RSI", "screen", prior).plan, {
    mode: "screen", strategy: "rsi", symbols: ["AAPL"], interval: 1440, bars: 250, feeBps: 0,
  });
});

test("ambiguous strategies, dates, unsupported constraints and invalid limits ask for clarification", () => {
  const prompts = [
    "Backtest AAPL for Donchian and RSI",
    "Screen for RSI on AAPL or MSFT",
    "Backtest Apple for Donchian from 2026-03-10 to 2022-01-03",
    "Backtest Apple for Donchian over the past 30 days",
    "Backtest Apple for Donchian 07/01",
    "Backtest RSI recovery on GBP/USD with a stop loss",
    "Backtest RSI recovery when RSI crosses above 40 on EURUSD",
    "Backtest Apple using a 100-bar Donchian entry threshold",
    "Backtest Apple using 20% position size for Donchian",
    "Backtest Apple for Donchian with 10 bps round trip",
    "Backtest Apple for Donchian with 100.01 bps per side",
    "Backtest Apple for Donchian over 1,001 daily bars",
    "Backtest Apple for Donchian over 1 daily bar",
    "Backtest Apple for Donchian on 7-hour bars",
    "Backtest Apple for Donchian on both daily and weekly bars",
  ];
  for (const question of prompts) assert.equal(typeof planFromPrompt(question, "backtest").error, "string", question);
});

const niftyPrompt = "Nifty 500 stocks with LTP within 5% of their 52-week high and today's volume at least 1.5 times the 20-day average volume";
const niftyPlan = {
  mode: "screen", strategy: "equityHighVolume", universe: "NIFTY500", highWeeks: 52,
  withinPct: 5, volumePeriod: 20, minVolumeMultiple: 1.5, session: "today",
};

test("the filter-only Nifty 500 request keeps the full scope and converts any selected task to Screen", () => {
  for (const mode of ["ask", "screen", "backtest"]) {
    assert.deepEqual(planFromPrompt(niftyPrompt, mode).plan, niftyPlan);
    assert.deepEqual(planFromPrompt(
      "Screen the NIFTY 500: up to 5 percent below the 52wk peak, with volume >=1.5x the prior 20 sessions’ mean volume",
      mode,
    ).plan, niftyPlan);
  }
  const latest = { ...niftyPlan, highWeeks:13, withinPct:0, volumePeriod:12, minVolumeMultiple:2, session:"latest" };
  assert.deepEqual(planFromPrompt(
    "Find stocks in Nifty-500 within 0% of their 13-week high and volume in the latest completed NSE session ≥ 2× the average volume over 12 trading days",
    "backtest",
  ).plan, latest);
  assert.deepEqual(planFromPrompt(equityScreenPrompt(latest), "backtest").plan, latest);
  assert.deepEqual(validatePlan(niftyPlan), niftyPlan);
});

test("Nifty 500 feedback and unsupported filters do not produce a different or narrowed screen", () => {
  const feedback = 'I asked Research Chat, "' + niftyPrompt + '," and got a schema error.';
  assert.equal(isNiftyHighVolumeRequest(feedback), false);
  assert.equal(isNiftyScreenFeedback(feedback), true);
  assert.equal(planFromPrompt(feedback, "screen").plan, undefined);
  for (const request of [
    niftyPrompt.replace("at least", "strictly greater than"),
    niftyPrompt.replace("and today's", "or today's"),
    niftyPrompt.replace("within 5%", "within 100%"),
    niftyPrompt.replace("52-week", "53-week"),
    niftyPrompt.replace("20-day", "1-day"),
    niftyPrompt.replace("today's volume", "yesterday's volume"),
    niftyPrompt + " and only stocks with a positive return",
    niftyPrompt + " with RSI above 60",
    "Backtest " + niftyPrompt,
  ]) {
    assert.equal(isNiftyHighVolumeRequest(request), true, request);
    assert.equal(typeof planFromPrompt(request, "screen").error, "string", request);
  }
});
