import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readChart,
  readSavedReading,
  chartAnnotation,
  evidenceForReading,
  isEvidenceQuestion,
  rangeScanRequest,
  rangeScanAnswer,
} from "../public/analyst-readings.js";
import { measureMove } from "../public/chart-evidence.js";
import { intervals } from "../public/chart-tools.js";
import { volumeComparison } from "../public/volume-comparison.js";

const time = Date.parse("2026-12-11T03:00:00Z") / 1000;
const first = {
  time,
  open: 100,
  high: 105,
  low: 85,
  close: 90,
  complete: true,
  haClose: 98,
};
const last = {
  time: time + 60,
  open: 90,
  high: 120,
  low: 90,
  close: 110,
  complete: false,
  haClose: 106,
  sma20: null,
};
const scope = {
  rows: [first, last],
  currency: "USD",
  interval: 1,
  timezone: "Asia/Dubai",
  zone: "Dubai",
  stamp: (n) => String(n),
  instant: (n) => String(n),
  local: [],
  remote: [],
};

test("chart range reads raw prices and marks a working candle", () => {
  const answer = readChart("How did price move?", scope);
  assert.equal(answer.title, "Price rose 10.00%");
  assert.deepEqual(answer.facts, [
    ["First open", "100"],
    ["Forming candle", "110"],
    ["High", "120"],
    ["Low", "85"],
  ]);
  assert.deepEqual(answer.levels, [
    { time: last.time, price: 120, label: "High" },
    { time: first.time, price: 85, label: "Low" },
  ]);
  assert.match(
    readChart("What is the current price?", scope).title,
    /Last visible price · 110/,
  );
  assert.equal(
    readChart("What was the price at 03:01?", { ...scope, frozen: true })
      .action,
    null,
  );
});

test("analysis uses measured closes and points unmeasured questions to the correct workflow", () => {
  assert.equal(readChart("Read the measurement", scope).action, "measure");
  const measurement = measureMove(scope.rows, last.time, first.time);
  const answer = readChart("Read the measurement", { ...scope, measurement });
  assert.equal(answer.title, "Price rose 22.22%");
  assert.deepEqual(answer.facts, [
    ["Start", "90"],
    ["End", "110"],
    ["High", "120"],
    ["Low", "85"],
  ]);
  assert.equal(readChart("Will the price reach 125?", scope).action, "range");
});

test("indicator acronyms resolve provider routes, keep timestamps, and distinguish missing values", () => {
  const withStudies = {
    ...scope,
    local: [{ key: "sma20", label: "SMA 20" }],
    remote: [
      {
        route: "/ema",
        title: "Exponential Moving Average",
        params: { time_period: 20 },
        fields: ["ema"],
        values: [
          { time: time - 60, ema: 77 },
          { time, ema: 88 },
          { time: last.time + 60, ema: 111 },
        ],
      },
      {
        route: "/natr",
        title: "Normalized Average True Range",
        fields: ["natr"],
        values: [{ time: last.time, natr: 1.1 }],
      },
    ],
  };
  const answer = readChart("Read EMA20, SMA, RSI and ATR", withStudies);
  assert.deepEqual(answer.facts, [
    ["SMA 20", "Unavailable"],
    ["Exponential Moving Average", "88 · " + time],
  ]);
  assert.match(answer.note, /RSI and ATR missing from this view/);
  assert.match(answer.note, /Some indicators have no reported value/);
  assert.equal(
    readChart("What does RSI show?", { ...scope, frozen: true }).action,
    null,
  );
});

test("explicit current Tokyo hours are distinct from Tokyo prices", () => {
  const current = Date.parse("2026-12-11T08:00:00Z") / 1000;
  assert.equal(
    readChart("Is Tokyo open?", scope, current).title,
    "Tokyo regional FX window is active",
  );
  assert.equal(
    readChart("Is Tokyo open right now?", scope, current + 3600).title,
    "Tokyo regional FX window is inactive",
  );
  const answer = readChart("How did Tokyo session move?", scope, current);
  assert.equal(answer.title, "Tokyo daytime range");
  assert.equal(answer.facts.at(-1)[0], "Open to last price");
  assert.match(answer.note, /forming/);
});

test("long period timestamps cannot answer historical intraday session questions", () => {
  const current = Date.parse("2026-12-11T08:00:00Z") / 1000;
  for (const interval of [1440, 10080, 43200]) {
    const selected = { ...scope, interval, anchorTime: first.time };
    const dated = readChart("Which FX sessions were active at the selected candle?", selected, current);
    assert.equal(dated.title, "Choose an intraday candle for session hours");
    assert.match(dated.body, /spans multiple session windows/);
    assert.equal(readChart("Is Tokyo open right now?", selected, current).title, "Tokyo regional FX window is active");
  }
  const historical = readChart("Which FX sessions were active at the selected candle?", { ...scope, anchorTime: first.time }, current);
  assert.equal(historical.evidence.facts[0][1], first.time + " · Dubai");
});

test("sparse data does not confirm a pattern and comparison keeps a visible action", () => {
  assert.equal(readChart("Is a triangle forming?", scope).pattern.count, 1);
  assert.match(
    readChart("Is a triangle forming?", scope).title,
    /Too few closed candles/,
  );
  assert.equal(readChart("Do the timeframes align?", scope).action, "compare");
  assert.equal(
    readChart("Unknown unrelated question", scope).action,
    "suggestions",
  );
});

test("a follow-up explains the pinned scope across available read types", () => {
  for (const input of [
    "why?",
    "how did you calculate that?",
    "show evidence",
    "Show me the math",
  ]) {
    assert.equal(isEvidenceQuestion(input), true);
  }
  assert.equal(isEvidenceQuestion("Is a triangle forming?"), false);
  assert.equal(isEvidenceQuestion("How did you calculate RSI?"), false);
  assert.equal(evidenceForReading(null).action, "suggestions");
  const range = readChart("How did price move?", scope);
  assert.match(evidenceForReading(range).body, /110 − 100.+10%/);
  assert.deepEqual(evidenceForReading(range).facts.at(-1), [
    "Lowest traded price",
    "85 · " + time,
  ]);
  const measurement = measureMove(scope.rows, first.time, last.time);
  const ruler = readChart("Read the ruler", { ...scope, measurement });
  assert.match(evidenceForReading(ruler).body, /110 − 90.+22\.2222%/);
  const pattern = readChart("Is a triangle forming?", scope);
  assert.deepEqual(evidenceForReading(pattern).facts[0], [
    "Closed candles checked",
    "1",
  ]);
  const tokyo = readChart("Is Tokyo open?", scope, time);
  assert.match(evidenceForReading(tokyo).body, /daylight-saving/);
  assert.equal(evidenceForReading(tokyo).facts[0][1], time + " · Dubai");
  const study = readChart("What does SMA show?", {
    ...scope,
    local: [{ key: "sma20", label: "SMA 20" }],
  });
  assert.match(evidenceForReading(study).facts[0][1], /mean of recent closes/);
  const comparison = readChart("Do the timeframes align?", {
    ...scope,
    comparison: {
      cutoff: last.time,
      readings: [{ intervalMinutes: 1, candles: [first], changePercent: -10 }],
    },
  });
  assert.deepEqual(evidenceForReading(comparison).facts[0], [
    "Cutoff",
    last.time + " · Dubai",
  ]);
  assert.match(evidenceForReading(comparison).facts[1][1], /90 − 100.+−10%/);
});

test("the selected candle bounds prices, studies, measurements and drawings", () => {
  const selected = {
    ...scope,
    anchorTime: first.time,
    measurement: measureMove(scope.rows, first.time, last.time),
    local: [{ key: "sma20", label: "SMA 20" }],
    rows: [{ ...first, sma20: 97 }, { ...last, sma20: 102 }],
  };
  const candle = readChart("Read the selected candle", selected);
  assert.equal(candle.title, "Closed below open");
  assert.match(candle.body, /Closed/);
  assert.equal(candle.callout.time, first.time);
  assert.deepEqual(candle.facts, [["Open", "100"], ["High", "105"], ["Low", "85"], ["Close", "90"]]);
  assert.equal(readChart("What does SMA show?", selected).title, "SMA 20 · 97");
  assert.equal(readChart("Read the ruler", selected).title, "Choose two candles");
  assert.equal(readChart("Mark the high and low", selected).levels[0].price, 105);
  assert.equal(readChart("What happened here?", scope).action, "pick");
  assert.equal(chartAnnotation("candle", scope.rows, time - 60), null);
});

test("a forming candle and an older capture with unconfirmed status show observed prices only", () => {
  const working = { ...last, close: last.open, haOpen: 95, haHigh: 100, haLow: 95, haClose: 100 };
  const frozen = { ...scope, frozen: true, chartType: "heikin", rows: [first, working], anchorTime: working.time };
  const forming = readChart("Is this a doji?", frozen);
  assert.equal(forming.title, "Forming candle");
  assert.equal(forming.callout.title, "Forming candle");
  assert.deepEqual(forming.facts, [["Open", "90"], ["High", "120"], ["Low", "90"], ["Last price", "90"]]);
  assert.deepEqual(evidenceForReading(forming).facts, [["Candle time", String(working.time)], ...forming.facts]);
  assert.deepEqual(readSavedReading("candle", frozen), forming);
  const older = readSavedReading("candle", { ...frozen, rows: [first, { ...working, complete: undefined }] });
  assert.equal(older.title, "Observed candle");
  assert.equal(older.callout.title, "Observed candle");
  assert.deepEqual(older.facts, forming.facts);
});

test("candle questions resolve colloquial names and foreground a named sequence over an ordinary bar", () => {
  const gravestone = { ...first, open: 100, low: 100, high: 110, close: 100 };
  const dragonfly = { ...first, time: first.time + 60, open: 110, high: 110, low: 100, close: 110 };
  const rows = [gravestone, dragonfly, { ...gravestone, time: first.time + 120, complete: false }];
  const alias = readChart("Find the latest graveyard doji", { ...scope, rows });
  assert.equal(alias.title, "Latest match · Gravestone doji");
  assert.deepEqual(alias.facts.slice(0, 2), [["Closed candles checked", "2"], ["Matching candles", "1"]]);
  assert.equal(readChart("Is this a graveyard doji?", { ...scope, rows, anchorTime: gravestone.time }).title, "Gravestone doji");

  const outside = { ...first, time: first.time + 60, open: 90, high: 106, low: 80, close: 102 };
  const selected = readChart("What candlestick pattern is this?", { ...scope, rows: [first, outside], anchorTime: outside.time });
  assert.equal(selected.title, "Outside bar");
  assert.deepEqual(selected.facts.at(-1), ["Sequence length", "2 candles"]);
});

test("support and resistance use repeated confirmed swings before the candle", () => {
  const rows = Array.from({ length: 19 }, (_, i) => ({
    time: time + i * 60,
    open: 100,
    close: 100,
    high: i % 4 === 1 ? 107 : 103,
    low: i % 4 === 3 ? 95 : 98,
    complete: true,
  }));
  const anchorTime = rows[14].time;
  const levels = readChart("Show support and resistance", { ...scope, rows, anchorTime });
  assert.deepEqual(levels.facts, [["Support", "95"], ["Resistance", "107"]]);
  for (const level of levels.levels) {
    assert.equal(level.to, anchorTime);
    assert.ok(level.touches.every((point) => point.time <= rows[12].time));
  }
  assert.deepEqual(chartAnnotation("levels", rows, anchorTime).levels, levels.levels);
  assert.equal(readChart("Draw a wedge", { ...scope, rows, anchorTime }).annotation, undefined);
});

const dayBoundary = Date.parse("2026-12-10T19:40:00Z") / 1000;
const baseBars = Array.from({ length: 20 }, (_, i) => ({
  time: dayBoundary + i * 60,
  open: 100,
  high: 105,
  low: 95,
  close: 101,
  complete: true,
  volume: 100,
}));
const breakout = { ...baseBars[0], time: dayBoundary + 1200, high: 112, close: 109, volume: 220 };
const backInside = { ...baseBars[0], time: dayBoundary + 1260, high: 108, close: 103, volume: 120 };

test("volume breakouts use the previous 20 closed-candle volumes and report the event timestamp", () => {
  const rows = [...baseBars, breakout, backInside];
  const reading = readChart("Where was the volume breakout?", { ...scope, rows, symbol: "AAPL" });
  assert.equal(reading.title, "Upside high-volume breakout");
  assert.match(reading.summary, /11 Dec 2026 · 00:00 GMT\+4 candle closed at 109 above the prior high of 105/);
  assert.match(reading.summary, /2\.2× the prior 20-candle average/);
  assert.deepEqual(reading.volumeEvidence, { observed: 220, average: 100 });
  assert.equal(reading.volumeCutoff, 1.5);
  assert.equal(reading.readingMeta, "USD · Candle starts · Dubai");
  assert.deepEqual(reading.steps, [
    {
      label: "Prior high",
      value: "105",
      time: { value: "2026-12-10T19:40:00.000Z", label: "10 Dec 2026 · 23:40 GMT+4" },
    },
    {
      label: "Closed above",
      value: "109",
      time: { value: "2026-12-10T20:00:00.000Z", label: "11 Dec 2026 · 00:00 GMT+4" },
    },
  ]);
  assert.equal(reading.levels[0].to, breakout.time);
  assert.deepEqual(chartAnnotation("volume-breakout", rows).callout, reading.callout);
  assert.equal(readChart("Show the volume breakout", { ...scope, rows, anchorTime: baseBars.at(-1).time }).callout, undefined);
  const incomplete = [...baseBars, { ...breakout, complete: false }];
  assert.equal(readChart("Where was the volume breakout?", { ...scope, rows: incomplete }).callout, undefined);
  const volumeReading = readChart("What was the highest volume?", { ...scope, rows });
  assert.match(volumeReading.summary, /candle recorded 220 in volume/);
});

test("a failed breakout needs the return candle and a two-sided sweep reports both levels", () => {
  const rows = [...baseBars, breakout, backInside];
  const early = readChart("Was there a fake breakout?", { ...scope, rows, anchorTime: breakout.time });
  assert.equal(early.callout, undefined);
  const failed = readChart("Was there a fake breakout?", { ...scope, rows });
  assert.equal(failed.title, "Upside failed breakout");
  assert.equal(failed.steps[2].label, "Closed back inside");
  assert.equal(failed.steps[2].value, "103");
  assert.equal(failed.steps[2].time.label, "11 Dec 2026 · 00:01 GMT+4");
  assert.equal(failed.steps[2].detail, "1 candle later");
  assert.deepEqual(failed.evidence.facts[1], ["Prior low", "95 · 10 Dec 2026 · 23:40 GMT+4"]);
  assert.equal(failed.callout.originTime, breakout.time);
  assert.equal(failed.callout.time, backInside.time);
  const sweep = { ...breakout, low: 94, close: 103 };
  const ambiguous = readChart("What was the fakeout?", { ...scope, rows: [...baseBars, sweep] });
  assert.equal(ambiguous.title, "Two-sided sweep");
  assert.match(ambiguous.body, /order of the two moves is unknown/);
  assert.equal(ambiguous.steps[2].value, "112 / 94");
  assert.equal(ambiguous.steps.at(-1).detail, "Same candle");
  assert.deepEqual(ambiguous.levels.map(({ price }) => price), [105, 95]);
  const wick = { ...breakout, high: 105.000123456, close: 103 };
  const sameCandle = readChart("Where was the failed break?", { ...scope, rows: [...baseBars, wick] });
  assert.equal(sameCandle.steps[1].label, "Wicked above");
  assert.equal(sameCandle.steps[1].value, "105.000123456");
  assert.equal(sameCandle.steps[2].time, null);
  assert.equal(sameCandle.steps[2].detail, "Same candle");
});

test("failed breaks require a close inside the original range on every timeframe", () => {
  for (const interval of Object.keys(intervals).map(Number)) {
    const closeOnOtherSide = { ...backInside, close: 92, low: 90 };
    const twoWicksWithOutsideClose = { ...breakout, low: 93 };
    const confirmed = { ...backInside, close: 104, time: backInside.time + 60 };
    const stretch = (rows) => rows.map((row, i) => ({
      ...row,
      time: interval === 43200
        ? Date.UTC(2023, i, 1) / 1000
        : dayBoundary + i * interval * 60,
    }));
    const entered = stretch([...baseBars, twoWicksWithOutsideClose]);
    const crossed = stretch([...baseBars, twoWicksWithOutsideClose, closeOnOtherSide]);
    const returned = stretch([...baseBars, twoWicksWithOutsideClose, closeOnOtherSide, confirmed]);
    assert.equal(readChart("Was there a fake breakout?", { ...scope, interval, rows: entered }).callout, undefined);
    assert.equal(readChart("Was there a fake breakout?", { ...scope, interval, rows: crossed }).callout, undefined);
    const answer = readChart("Was there a fake breakout?", { ...scope, interval, rows: returned });
    assert.match(answer.title, /failed breakout/i);
    assert.equal(answer.callout.time, returned.at(-1).time);
    assert.equal(answer.callout.originTime, returned.at(-2).time, "the most recent break wins a tied confirmation");
    assert.equal(answer.steps[0].label, "Prior low");
    assert.equal(answer.steps[1].label, "Closed below");
    assert.equal(answer.steps[2].value, "104");
    if (interval < 1440)
      assert.match(answer.steps[1].time.label, /GMT\+4$/);
    else {
      assert.match(answer.steps[1].time.value, /^\d{4}-\d{2}-\d{2}$/);
      assert.match(answer.readingMeta, /Candle dates · UTC$/);
    }
  }
});

test("volume is never inferred from missing bars, forming candles or all-zero baselines", () => {
  const rows = [...baseBars, breakout, backInside];
  rows[5] = { ...rows[5], volume: undefined };
  const answer = readChart("Where was the volume breakout?", { ...scope, rows });
  assert.equal(answer.title, "No confirmed high-volume breakout");
  assert.equal(answer.callout.time, breakout.time);
  assert.match(answer.callout.title, /volume unconfirmed/);
  assert.match(answer.note, /Reported break volume was 220.*Only 19 of the 20/);
  assert.equal(answer.volumeEvidence, null);
  const noVolume = readChart("Read volume", { ...scope, rows, anchorTime: rows[5].time });
  assert.equal(noVolume.callout, null);
  assert.equal(noVolume.volumeEvidence, null);
  const forming = readChart("Read volume", { ...scope, rows: [...baseBars, { ...breakout, complete: false }] });
  assert.deepEqual(forming.facts, [["Reported so far", "220"]]);
  assert.equal(forming.volumeEvidence, null);
  const zero = readChart("Read volume", { ...scope, rows: [...baseBars.map((bar) => ({ ...bar, volume: 0 })), breakout] });
  assert.equal(zero.volumeEvidence, null);
  assert.match(zero.note, /average was zero/);
  const weakest = { ...breakout, volume: 149.999 };
  const below = readChart("Where was the volume breakout?", { ...scope, rows: [...baseBars, weakest] });
  assert.equal(below.title, "No confirmed high-volume breakout");
  assert.deepEqual(below.volumeEvidence, { observed: 149.999, average: 100 });
  assert.match(volumeComparison(below.volumeEvidence, below.volumeCutoff), /1\.49999×.*Below the 1\.5× cutoff/);
  assert.equal(volumeComparison(answer.volumeEvidence), "");
  const noBreakVolume = readChart("Where was the volume breakout?", { ...scope, rows: [...baseBars, { ...breakout, volume: null }] });
  assert.match(noBreakVolume.note, /no reported volume/);
});

test("dated readings use the display day and cannot move past a selected candle", () => {
  const rows = [...baseBars, breakout, backInside];
  assert.deepEqual(
    readChart("Read the candle on 2026-12-11", { ...scope, rows }),
    readChart("Read the OHLC on 2026-12-11", { ...scope, rows }),
  );
  assert.equal(readChart("Volume breakout on 2026-12-11?", { ...scope, rows }).callout.time, breakout.time);
  assert.equal(readChart("Volume breakout on 2026-12-10?", { ...scope, rows }).callout, undefined);
  assert.equal(readChart("Breakout on 2026-12-11?", { ...scope, rows, timezone: "UTC" }).action, "pick");
  assert.equal(readChart("Breakout on 2026-12-11?", { ...scope, rows, anchorTime: baseBars.at(-1).time }).action, "pick");
  assert.equal(readChart("Breakout on 12/11/2026?", { ...scope, rows }).action, "pick");
  assert.equal(readChart("Breakout at 00:00?", { ...scope, rows }).action, "pick");
});

test("saved explanations reconstruct their evidence and drawings from the captured candles", () => {
  const rows = [...baseBars, breakout, backInside];
  const active = { ...scope, rows, anchorTime: backInside.time };
  const restored = readSavedReading("volume-breakout", active, { date: "2026-12-11" });
  assert.deepEqual(restored, readChart("Where was the volume breakout? on 2026-12-11", active));
  assert.deepEqual(evidenceForReading(restored).facts[0], [
    "Range lookback", "10 Dec 2026 · 23:40 GMT+4 – 10 Dec 2026 · 23:59 GMT+4",
  ]);
  for (const kind of ["range", "candle", "levels", "support", "resistance", "pattern", "triangle", "channel", "breakout", "failed-breakout", "volume-failed-breakout", "volume", "volume-peak"])
    assert.equal(readSavedReading(kind, active).annotation, kind);
  const text = 'Retest at “the open” or "close"?';
  const note = readSavedReading("note", active, { note: text });
  assert.equal(note.body, text);
  assert.equal(note.callout.title, text);
  assert.equal(note.callout.time, backInside.time);
  assert.equal(readSavedReading("note", { ...active, anchorTime: null }, { note: text }), null);
  assert.equal(readSavedReading("volume-breakout", active, { date: "December 11" }), null);
  assert.equal(readSavedReading("constructor", active), null);
});

const scanQuestion = "On AUD/USD 15m, scan the last 48 closed candles. Find the latest break of the prior 20 candles’ high or low. Freeze that range. Give the Dubai time, level and distance in pips. Did the candle wick through or close beyond it? Did the next two closes hold or return inside? Mark the range and break. Compare with the last 1h close vs its EMA20 using only data available then. Lead with a verdict. If no break qualifies, show the current range.";
const scanRows = Array.from({ length: 69 }, (_, i) => ({
  time: time + i * 900, open: 0.655, high: 0.656, low: 0.654, close: 0.655, complete: i < 68,
}));
const scanScope = { ...scope, symbol: "AUD/USD", interval: 15, timezone: "UTC", rows: scanRows, pipSize: 0.0001 };

test("a full AUD/USD scan marks both fixed edges, checks future closes separately and binds the comparison to the break close", () => {
  const rows = scanRows.map((row, i) => i === 65 ? { ...row, high: 0.657, close: 0.6565 }
    : i === 66 ? { ...row, close: 0.6562, high: 0.6565 }
      : i === 67 ? { ...row, high: 0.6562 }
        : i === 68 ? { ...row, high: 0.7 } : row);
  const result = readChart(scanQuestion, { ...scanScope, rows });
  assert.equal(result.title, "Upside break returned inside");
  assert.deepEqual(result.facts[0], ["Frozen range", "0.654 – 0.656"]);
  assert.equal(result.levels.length, 2);
  assert.ok(result.levels.every((edge) => edge.from === rows[45].time && edge.to === rows[65].time));
  assert.equal(result.callout.time, rows[65].time);
  assert.match(result.steps[0].detail, /5 pips past 0\.656/);
  assert.match(result.steps[0].time.label, /GMT\+4/);
  assert.match(result.steps[1].detail, /Held beyond/);
  assert.match(result.steps[2].detail, /Inside the frozen range/);
  assert.deepEqual(result.compareAt, { cutoff: rows[66].time, interval: 60, id: "ema20" });
  const study = { cutoff: result.compareAt.cutoff, intervalMinutes: 60, id: "ema20", value: 0.655, close: 0.6555,
    sampleCount: 100, closedAt: result.compareAt.cutoff - 1800 };
  const full = rangeScanAnswer({ ...scanScope, rows }, rangeScanRequest(scanQuestion), study);
  assert.deepEqual(full.facts[1], ["1h EMA 20", "Close 0.65550 · above EMA 0.65500"]);
  assert.deepEqual(full.levels.at(-1), { time: rows[63].time, price: 0.655, label: "1h EMA 20", reference: true });
  assert.deepEqual(readSavedReading("break-scan", { ...scanScope, rows, comparison: { study } }, { scan: result.annotationScan }), full);
  assert.match(readChart(scanQuestion, { ...scanScope, rows, comparison: { study: { ...study, id: "ema50" } } }).facts[1][1], /Unavailable/);
  const marked = readChart(scanQuestion.replace("Mark the range and break", "Mark the range, break and return candle"), { ...scanScope, rows });
  assert.deepEqual(marked.levels.at(-1), { time: rows[67].time, price: 0.655, label: "Returned inside" });
});

test("the longer candle wording resolves the same hourly period and marks the break", () => {
  const long = "On AUD/USD 15m, use the last 48 completed 15-minute candles as your search window. For each candle, define the range from the 20 completed candles immediately before it. Find the most recent break. Check the next two completed candles. Using only the last hourly candle that had closed by the time of the break, tell me whether its close was above or below the hourly 20-period EMA. Mark the original range high and low and the breakout candle in Dubai time.";
  assert.deepEqual(rangeScanRequest(long), rangeScanRequest(scanQuestion));
});

test("a wick-through uses the wick distance and requires closed follow-up candles; no break shows the current range", () => {
  const rows = scanRows.map((row, i) => i === 67 ? { ...row, low: 0.6534 } : row);
  const reading = readChart(scanQuestion, { ...scanScope, rows });
  assert.equal(reading.title, "Downside wick-through");
  assert.equal(reading.steps[0].detail, "6 pips past 0.654");
  assert.equal(reading.steps[1].value, "Unavailable");
  assert.equal(reading.steps[2].value, "Unavailable");
  const noBreak = readChart(scanQuestion, scanScope);
  assert.equal(noBreak.title, "No qualifying break");
  assert.deepEqual(noBreak.facts[0], ["Current range", "0.654 – 0.656"]);
  assert.equal(noBreak.levels.at(-1).from, scanRows[48].time);
  assert.equal(noBreak.callout, undefined);
  const short = readChart(scanQuestion, { ...scanScope, rows: scanRows.slice(-35) });
  assert.equal(short.title, "Insufficient history for the full scan");
  assert.match(short.note, /Only 14 of 48/);
  assert.match(readChart(scanQuestion, { ...scanScope, interval: 5 }).title, /Open AUD\/USD · 15m/);
});
