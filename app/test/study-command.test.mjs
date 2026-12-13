import assert from "node:assert/strict";
import test from "node:test";
import { catalog } from "../provider.mjs";
import { parseStudyCommand, runStudyCommand } from "../public/study-command.js";
import { parseStudy } from "../public/studies.js";

const list = async () => catalog.filter(({ section }) => section === "Technical indicators")
  .map((spec) => ({ ...spec, available: spec.route !== "/adx", managed: spec.route === "/cci" }));

function chart() {
  const overlays = new Set();
  let remote = [];
  return {
    overlays, symbol: "BTC/USD", interval: 5,
    isCurrent: () => true,
    getRemote: () => remote,
    applyLocal(kind, id) {
      for (const previous of overlays) if (parseStudy(previous).kind === kind) overlays.delete(previous);
      if (id) overlays.add(id);
    },
    applyRemote(study) { remote = [...remote.filter(({ route }) => route !== study.route), study]; },
    removeRemote(route) { remote = remote.filter((study) => study.route !== route); },
  };
}
const ask = (text, context, load) => runStudyCommand(parseStudyCommand(text), context, { list, load });

test("short unambiguous study prompts apply defaults and request a local reading", async () => {
  const context = chart();
  for (const [prompt, id] of [["RSI", "rsi14"], ["add an EMA", "ema9"], ["show me MACD", "macd12x26x9"]]) {
    assert.ok(parseStudyCommand(prompt), prompt);
    const answer = await ask(prompt, context);
    assert.equal(answer.changed, true);
    assert.equal(answer.reading, id);
    assert.ok(context.overlays.has(id));
  }
  await ask("set EMA to 25", context);
  assert.deepEqual(await ask("show me EMA", context),
    { body: "EMA 25 is already on this chart.", changed: false, reading: "ema25" });
  assert.equal(parseStudyCommand("RSI on AAPL 1h"), null);
  assert.equal(parseStudyCommand("Show me MACD and RSI"), null);
  context.frozen = true;
  assert.equal((await ask("RSI", context)).reading, "rsi14");
});

test("local indicator commands preserve chart state for queries and rejected settings", async () => {
  const context = chart();
  assert.equal(parseStudyCommand("What happens if I add RSI 14?"), null);
  assert.equal(parseStudyCommand("Add RSI 14?"), null);
  assert.equal(parseStudyCommand("Add a note here"), null);
  assert.equal(parseStudyCommand("Plot the support levels"), null);
  await ask("add RSI 14", context);
  await ask("plot EMA 50", context);
  await ask("configure MACD with 12 / 26 / 9", context);
  assert.match((await ask("set RSI to 300", context)).body, /2 and 200/);
  assert.match((await ask("set EMA to 50 on 4h", context)).body, /lookback/);
  assert.match((await ask("set RSI to 21", context)).body, /Updated to RSI 21/);
  assert.match((await ask("add RSI", context)).body, /RSI 21 is already on/);
  assert.deepEqual([...context.overlays], ["ema50", "macd12x26x9", "rsi21"]);
  assert.match((await ask("What indicators are active?", context)).body, /EMA 50, MACD 12 \/ 26 \/ 9, RSI 21/);
  await ask("remove RSI", context);
  context.frozen = true;
  assert.match((await ask("remove EMA", context)).body, /Open a live chart/);
  assert.deepEqual([...context.overlays], ["ema50", "macd12x26x9"]);
});

test("provider indicators validate catalog settings and use the active chart after confirmation", async () => {
  const context = chart();
  const loads = [];
  const load = async ({ route, title }, params) => {
    loads.push({ route, params });
    return { route, title, params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])), id: loads.length };
  };
  const add = await ask("Add KAMA with time_period=20, series_type=high", context, load);
  assert.match(add.body, /BTC\/USD · 5m.*1 credit/);
  assert.deepEqual(loads, []);
  assert.match((await add.confirm()).body, /Added Kaufman/);
  assert.deepEqual(loads, [{ route: "/kama", params: { symbol: "BTC/USD", interval: "5min", time_period: 20, series_type: "high" } }]);
  assert.match((await ask("Configure KAMA time_period=20", context, load)).body, /already on/);
  assert.match((await ask("Update KAMA with symbol=NYSE:SPY", context, load)).body, /settings in the indicator picker/);
  assert.match((await ask("Add KAMA 801", context, load)).body, /Check the range/);
  assert.match((await ask("Add VWAP with sd=2", context, load)).body, /together/);
  assert.match((await ask("Add ADX", context, load)).body, /locked/);
  assert.match((await ask("Add CCI", context, load)).body, /unavailable/);
  const update = await ask("Update KAMA with time_period=40", context, load);
  context.isCurrent = () => false;
  assert.match((await update.confirm()).body, /chart changed/);
  assert.equal(loads.length, 1);
});
