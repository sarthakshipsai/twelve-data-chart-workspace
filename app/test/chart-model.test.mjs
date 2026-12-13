import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { chartModelEvidence } from "../chart-model-evidence.mjs";
import { askChartModel } from "../research-model.mjs";

const day = Date.UTC(2026, 2, 1) / 1000;
const candles = Array.from({ length: 260 }, (_, index) => ({
  time: day + index * 60, open: 100, high: 105, low: index === 0 ? 90 : 95,
  close: 100, complete: true, ignoredStudy: 999,
}));
candles.at(-2).high = 115;
candles.at(-2).close = 111;
candles.at(-2).volume = 0;
candles.at(-1).close = 102;
candles.at(-1).complete = false;
const chart = {
  symbol: "AAPL", priceCurrency: "USD", intervalMinutes: 1,
  displayZone: "America/New_York", quoteTime: day + 86000, quotePrice: 9999, candles,
};
const anchor = candles.at(-1).time;

test("model evidence keeps Heikin Ashi shape and the traded candlestick sequence separate", () => {
  const raw = [[16, 16.5, 15.5, 16], [15, 15.5, 14.5, 15], [14, 14.5, 13.5, 14], [13, 13.5, 12.5, 13], [12, 12.5, 11.5, 12], [12, 12.1, 9.8, 10], [10.3, 11.1, 10, 10.3]]
    .map(([open, high, low, close], i) => ({ time: day + 60 * i, complete: true, open, high, low, close }));
  const displayCandles = raw.map(({ time }) => ({ time, open: 1, high: 2, low: 1, close: 2 }));
  const capture = { ...chart, chartType: "heikin", candles: raw, displayCandles };
  const end = chartModelEvidence(capture, raw.at(-1).time).endCandle;
  assert.equal(end.shape.name, "Bullish marubozu");
  assert.equal(end.shape.series, "Heikin Ashi");
  assert.equal(end.pattern.name, "Bullish harami cross");
  assert.equal(end.pattern.series, "Market");
  assert.equal(end.pattern.bars, 2);
  assert.equal(end.close, 10.3);
  const unknown = raw.map((row, i) => i === raw.length - 1 ? { ...row, complete: undefined } : row);
  const observed = chartModelEvidence({ ...capture, candles: unknown }, raw.at(-1).time).endCandle;
  assert.equal(observed.status, "Observed");
  assert.equal(observed.shape, undefined);
  assert.equal(observed.pattern, undefined);
});

test("chart reasoning receives bounded exact OHLCV and deterministic evidence through the pinned candle", () => {
  const result = chartModelEvidence(chart, anchor);
  assert.equal(result.selectedCandle, anchor);
  assert.deepEqual(result.endCandle, { time: anchor, status: "Forming", open: 100, high: 105, low: 95, lastPrice: 102 });
  assert.equal(result.displayZone, "America/New_York");
  assert.equal(result.window.from, day);
  assert.equal(result.window.to, anchor);
  assert.equal(result.window.candles, 260);
  assert.equal(result.window.low.price, 90);
  assert.equal(result.window.high.price, 115);
  assert.equal(result.window.lastComplete, false);
  assert.equal(result.olderCandlesSummarized, 20);
  assert.equal(result.candles.length, 240);
  assert.deepEqual(result.candles.at(-2), [candles.at(-2).time, 100, 115, 95, 111, 0, true]);
  assert.deepEqual(result.candles.at(-1), [anchor, 100, 105, 95, 102, null, false]);
  const breakout = result.deterministicChecks.find(({ kind }) => kind === "breakout");
  assert.equal(breakout.break.time, candles.at(-2).time);
  assert.equal(breakout.levels[0].price, 105);
  assert.equal(result.deterministicChecks.find(({ kind }) => kind === "failed-breakout").break, undefined);
  assert.equal(Object.hasOwn(result, "quotePrice"), false);
  assert.throws(() => chartModelEvidence(chart, anchor + 60), { status: 400 });
  assert.throws(() => chartModelEvidence(chart, candles[10].time), { status: 400 });
  assert.throws(() => chartModelEvidence(null, null), { status: 404 });
  const closed = chartModelEvidence({ ...chart, candles: candles.slice(0, -1) }, candles.at(-2).time);
  assert.equal(closed.endCandle.status, "Closed");
  assert.equal(closed.endCandle.shape.name, "Closed above open");
  assert.equal(closed.endCandle.close, 111);
});

test("open questions reach the isolated local runner and research summaries omit chart series", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "twelve-model-test-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  // The only codex executable in this child's PATH reads the prompt and replies locally.
  await writeFile(join(folder, "codex"), `#!/usr/bin/env node
let input = "";
for await (const part of process.stdin) input += part;
const [instructions, data] = input.split("\\n\\n");
const parsed = JSON.parse(data);
const payload = JSON.stringify({ instructions, data: parsed, flags: process.argv.slice(2) });
const ref = parsed.question === "Show the entry fill" ? "\\n[[reference:R3]]"
  : parsed.question === "Choose a nonexistent point" ? "\\n[[reference:R99]]" : "";
console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: payload + ref } }));
`, { mode: 0o700 });
  const question = "What stands out about the move into the pinned candle?";
  const program = `
    import { askChartModel, askResearchModel } from "./research-model.mjs";
    import { evaluateStrategy } from "./strategy-service.mjs";
    let input = "";
    for await (const part of process.stdin) input += part;
    const { question, chart, anchor } = JSON.parse(input);
    const chartReply = await askChartModel({ question, anchor, conversation: [{role: "assistant", text: "Earlier reading"}] }, chart);
    const trade = { entryTime: 11, entrySignal: 10, exitTime: 13, exitSignal: 12 };
    const run = { id: "saved", rows: [{ symbol: chart.symbol, to: 13, close: 90, returnPct: 12,
      series: [{ time: 10, close: 40, signal: "entry" }, { time: 11, open: 41, fillPrice: 41.08 },
        { time: 12, close: 92, signal: "exit" }, { time: 13, open: 94, close: 90 }], trades: [trade] }] };
    const researchReply = await askResearchModel({ consent: true, question }, run);
    const focused = await askResearchModel({ consent: true, question: "Show the entry fill" }, run);
    const invalid = await askResearchModel({ consent: true, question: "Choose a nonexistent point" }, run);
    const plan = { mode: "backtest", strategy: "rsi", interval: 1440, bars: 4, feeBps: 10, slippageBps: 20 };
    const closes = [...Array.from({length:15}, (_, i) => 100-i), 92, 94, 74, 90];
    const raw = closes.map((close,i) => {
      const time = Date.UTC(2026,2,i+1)/1000, open = i === 16 ? 93 : close;
      return {time,open,close,high:Math.max(open,close)+1,low:Math.min(open,close)-1,complete:true};
    });
    const row = {symbol:"GBP/USD",...evaluateStrategy(raw,plan)};
    const earlier = {id:"open-fixture",plan,rows:[row]};
    const historical = await askResearchModel({consent:true,question:"Interpret this open position beside recent candles."},earlier);
    const latest = await askResearchModel({consent:true,question:"What is the latest RSI?"},earlier);
    const entry = await askResearchModel({consent:true,question:"What was the entry RSI for the open position?",
      conversation:[{role:"assistant",text:"Earlier messages wrongly report an RSI of 29.56 to 32.04."}]},earlier);
    const reconcile = await askResearchModel({consent:true,question:"Why is the return negative with zero closed trades, and when did it enter?"},earlier);
    const fixedPlan = {...plan, sizing:{capital:10000,units:50}};
    const fixedRow = {symbol:"GBP/USD",...evaluateStrategy(raw,fixedPlan)};
    const partial = await askResearchModel({consent:true,question:"What is the return with zero closed trades and an open position?"}, {id:"fixed-fixture",plan:fixedPlan,rows:[fixedRow]});
    console.log(JSON.stringify({ chartReply, researchReply, focused, invalid, historical, latest, entry, reconcile, row, partial, fixedRow }));
  `;
  const child = spawn(process.execPath, ["--input-type=module", "--eval", program], {
    cwd: new URL("../", import.meta.url),
    env: { ...process.env, PATH: [folder, dirname(process.execPath)].join(delimiter) },
  });
  const ended = once(child, "close");
  const stdout = [], stderr = [];
  child.stdout.on("data", (data) => stdout.push(data));
  child.stderr.on("data", (data) => stderr.push(data));
  child.stdin.end(JSON.stringify({ question, chart: { ...chart, candles: candles.slice(-40) }, anchor }));
  assert.equal((await ended)[0], 0, Buffer.concat(stderr).toString());
  const { chartReply, researchReply, focused, invalid, historical, latest, entry, reconcile, row, partial, fixedRow } = JSON.parse(Buffer.concat(stdout));
  // Exercise a short fixture for the external runner contract. The full-size pure
  // evidence check above confirms that older raw candles are excluded.
  const modelInput = JSON.parse(chartReply.text);
  assert.match(modelInput.instructions, /only source for market facts/);
  assert.match(modelInput.instructions, /incomplete candle using only its status, observed prices and time/);
  assert.equal(modelInput.data.question, question);
  assert.equal(modelInput.data.evidence.selectedCandle, anchor);
  assert.deepEqual(modelInput.data.recent, [{ role: "assistant", text: "Earlier reading" }]);
  assert.equal(modelInput.flags[modelInput.flags.indexOf("--sandbox") + 1], "read-only");
  assert.ok(modelInput.flags.includes("--ephemeral"));
  const researchInput = JSON.parse(researchReply.text);
  assert.deepEqual(researchInput.data.evidence.rows[0],
    { symbol: "AAPL", to: 13, close: 90, returnPct: 12, closedTrades: 1,
      lastTrade: { entryTime: 11, entrySignal: 10, exitTime: 13, exitSignal: 12 } });
  assert.equal(Object.hasOwn(researchReply, "focus"), false);
  assert.deepEqual(focused.focus, { symbol: "AAPL", time: 11 });
  assert.deepEqual(JSON.parse(focused.text).data.reportReferences[2],
    { id: "R3", symbol: "AAPL", time: 11, label: "Trade entry fill", price: 41.08 });
  assert.equal(Object.hasOwn(invalid, "focus"), false);
  assert.doesNotThrow(() => JSON.parse(invalid.text), "Invalid reference line is stripped");
  assert.equal(row.trades.length, 0);
  assert.equal(row.evidence.enter, true, "The latest candle is a different signal while the position is still open");
  const oldReading = row.series[0].signalEvidence;
  assert.notEqual(oldReading.value, row.evidence.value);
  assert.ok(row.candleContext.length);
  assert.equal(Object.hasOwn(JSON.parse(historical.text).data.evidence.rows[0], "candleContext"), false);
  assert.equal(Object.hasOwn(JSON.parse(historical.text).data.evidence.rows[0], "latestObservation"), false);
  assert.deepEqual(JSON.parse(latest.text).data.evidence.rows[0].latestObservation,
    { time: row.to, signal: row.signal, indicator: row.evidence });
  const openSignal = JSON.parse(historical.text).data.reportReferences.find(({ label }) => label === "Open position entry signal");
  assert.equal(openSignal.time, row.openPosition.signalTime);
  assert.deepEqual(openSignal.signalEvidence, oldReading);
  assert.match(entry.text, /On 16 Mar 2026, RSI\(14\) moved from 0 to 31\.58/);
  assert.match(entry.text, /entered at 93\.186 on 17 Mar 2026/);
  assert.doesNotMatch(entry.text, /29\.56|32\.04/);
  assert.deepEqual(entry.focus, { symbol: "GBP/USD", time: row.openPosition.signalTime });
  assert.match(reconcile.text, /93\.186 on 17 Mar 2026.*19 Mar 2026 close of 90.*-3\.52% after the 10 bps entry fee, with zero closed trades/);
  assert.equal((reconcile.text.match(/\.\s|\.$/g) || []).length, 2);
  assert.deepEqual(reconcile.focus, { symbol: "GBP/USD", time: row.openPosition.time });
  assert.notEqual(fixedRow.returnPct, fixedRow.openPositionMark.returnPct);
  assert.match(partial.text, /open position at -3\.52%.*whole-run return was -1\.64%/);
});

test("invalid or expired evidence is rejected before the local runner starts", async () => {
  await assert.rejects(askChartModel({ question: "", anchor }, chart), { status: 400 });
  await assert.rejects(askChartModel({ question: "Read this candle", anchor }, null), { status: 404 });
  await assert.rejects(askChartModel({ question: "Read this candle", anchor: anchor - 60 }, chart), { status: 400 });
});
