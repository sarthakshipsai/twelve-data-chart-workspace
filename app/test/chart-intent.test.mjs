import { test } from "node:test";
import assert from "node:assert/strict";
import { chartQuestionIntent, chartTimeframes, patternScanDates } from "../public/chart-intent.js";
import { requestedPatternName } from "../public/analyst-readings.js";

const intent = (question, daily = false) => chartQuestionIntent(question, {
  namedPattern: requestedPatternName(question), currentInterval: 15, daily,
});

test("dated pattern scans use an inclusive start boundary and a historical close cutoff in the display zone", () => {
  const now = Date.parse("2026-12-13T17:00:00Z") / 1000;
  const span = patternScanDates("Find hammers between 2026-12-01 and 2026-12-02", "Asia/Dubai", now);
  assert.equal(span.start, Date.parse("2026-11-30T20:00:00Z") / 1000);
  assert.equal(span.cutoff, Date.parse("2026-12-02T20:00:00Z") / 1000);
  const dst = patternScanDates("Find triangles on March 8, 2026", "America/New_York", now);
  assert.equal(dst.cutoff - dst.start, 23 * 3600);
  assert.equal(patternScanDates("Find a hammer as of 2026-12-02", "UTC", now).start, null);
  assert.equal(patternScanDates("Find hammers on 12/02/2026", "UTC", now).error.includes("YYYY-MM-DD"), true);
  assert.deepEqual(intent("Find doji on 2026-12-02").scan.intervals, [15]);
});

test("analyst chart intervals accept notation, provider aliases and natural language", () => {
  assert.deepEqual(chartTimeframes("1MIN 5-minute 15m thirty minutes forty-five minutes one hour 2h four hours 8h daily weekly one month"),
    [1, 5, 15, 30, 45, 60, 120, 240, 480, 1440, 10080, 43200]);
  assert.equal(intent("Analyze BTC on an hour chart").interval, 60);
  assert.deepEqual(chartTimeframes("Find a hammer on BTC 4h and mark it"), [240]);
  assert.equal(intent("Show the chart for 1M").interval, 43200);
  assert.equal(intent("Show the chart for 1m").interval, 1);
  assert.equal(intent("What changed in the last 15 minutes?").interval, null);
  assert.equal(intent("Look back one month for a hammer").interval, null);
  assert.equal(intent("Analyze 7h").invalid, 420);
});

test("comparison stays on its primary chart, and pattern scope is bounded and predictable", () => {
  assert.equal(intent("Compare 15m and 1h for BTC").interval, null);
  assert.equal(intent("Compare this chart with 1h").scan, null);
  assert.deepEqual(intent("Find the latest bullish harami cross on BTC 1h").scan, { intervals: [60], broad: false });
  assert.equal(requestedPatternName("Find a graveyard doji on 1h"), "gravestone doji");
  assert.equal(requestedPatternName("Find a descending triangle on 4h"), "descending triangle");
  assert.deepEqual(intent("Scan any timeframe on BTC").scan.intervals, [15, 60, 240, 1440]);
  assert.deepEqual(intent("Find patterns across intervals", true).scan.intervals, [1440, 10080, 43200]);
  assert.equal(intent("Find patterns on all timeframes").scan.intervals.length, 12);
  assert.equal(intent("Is this selected candle a doji?").scan, null);
  assert.deepEqual(intent("Find a hammer on 1h as of the pinned candle").scan.intervals, [60]);
  assert.equal(intent("Find a hammer on 1h as of the pinned candle").interval, null);
});
