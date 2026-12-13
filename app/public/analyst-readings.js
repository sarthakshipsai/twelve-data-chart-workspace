import { tokyoWindow, intervalLabel, intervals, zones } from "./chart-tools.js";
import { comparisonSummary } from "./compare-panel.js";
import { sessionClock } from "./market-sessions.js";
import { measureMove } from "./chart-evidence.js";
import { candlesThrough, chartAnnotation, dateCandle, number, priceExtremes, recordedNumber, requestedDate } from "./analyst-annotations.js";
import { breakoutLookback, highVolumeRatio, returnWindow, scanRangeBreak } from "./analyst-breakouts.js";
import { restoreNoteReading } from "./chart-notes.js";
import { candleContextBars, candlePattern, candleShape, candleStatus, isNamedCandleShape } from "./candle-shape.js";
import { localStudyRequests } from "./study-command.js";
import { studies } from "./studies.js";
import { analystTimeframe, timeframeMinutes } from "./chart-intent.js";

export { chartAnnotation } from "./analyst-annotations.js";

const savedQuestions = {
  candle: "Read the selected candle",
  range: "How did price move?",
  levels: "Show support and resistance",
  support: "Show support",
  resistance: "Show resistance",
  pattern: "Is a pattern forming?",
  triangle: "Is a triangle forming?",
  channel: "Is a channel forming?",
  breakout: "Where was the breakout?",
  "failed-breakout": "Was there a fake breakout?",
  "volume-breakout": "Where was the volume breakout?",
  "volume-failed-breakout": "Was there a fake breakout on high volume?",
  volume: "Read volume",
  "volume-peak": "What was the highest volume?",
};

export function readSavedReading(kind, scope, { date, note, scan } = {}) {
  if (kind === "note") return restoreNoteReading(note, scope);
  if (kind === "break-scan") {
    const request = decodeRangeScan(scan);
    return request ? rangeScanAnswer(scope, request, scope.comparison?.study) : null;
  }
  if (!Object.hasOwn(savedQuestions, kind) || (date && requestedDate(date) !== date)) return null;
  const question = savedQuestions[kind] + (date ? " on " + date : "");
  const answer = readChart(question, scope);
  return answer.annotation === kind ? answer : null;
}

function changeCalculation(from, to) {
  if (from <= 0)
    return (
      "Absolute move " +
      number(to - from) +
      ". This reading uses a positive starting price for percentage returns."
    );
  const sign = to < from ? "−" : "";
  const change = number(Math.abs((100 * (to - from)) / from));
  return (
    "((" +
    number(to) +
    " − " +
    number(from) +
    ") ÷ " +
    number(from) +
    ") × 100 = " +
    sign +
    change +
    "%."
  );
}

export function isEvidenceQuestion(question) {
  const text = question.trim();
  return (
    /^(?:why|evidence)[?.!\s]*$/i.test(text) ||
    /^why (?:is that|did you|do you say)\b/i.test(text) ||
    /^how did you (?:calculate|measure|derive|get|work out)(?: (?:this|that|it))?[?.!\s]*$/i.test(
      text,
    ) ||
    /^what(?:'s| is) (?:the|your) (?:math|evidence|calculation)\b/i.test(
      text,
    ) ||
    /^(?:show|explain|give)(?: me)? (?:(?:the|your|some) )?(?:math|evidence|calculation|reasoning)\b/i.test(
      text,
    ) ||
    /^(?:show|explain) (?:this|that)[?.!\s]*$/i.test(text)
  );
}

export function evidenceForReading(previous) {
  return (
    previous?.evidence ?? {
      title: "Start with a chart reading",
      body: "Ask about a visible move, pattern, measurement, study, timeframe or session to see what supports the result.",
      action: "suggestions",
    }
  );
}

function move(from, to) {
  if (from === to) return "Price was unchanged";
  if (from <= 0) return to > from ? "Price rose" : "Price fell";
  const pct = Math.abs((100 * (to - from)) / from);
  const label = pct < 0.01 ? "less than 0.01%" : pct.toFixed(2) + "%";
  return (to > from ? "Price rose " : "Price fell ") + label;
}

function rangeAnswer(scope) {
  const { rows, currency, stamp, anchorTime } = scope;
  const first = rows[0],
    last = rows.at(-1);
  const { high, low } = priceExtremes(rows);
  const drawing = chartAnnotation("range", rows, anchorTime);
  return {
    title: move(first.open, last.close),
    body:
      (anchorTime != null
        ? "From the first visible open through your selected candle across "
        : "From the first open to the last visible price across ") +
      rows.length +
      (rows.length === 1 ? " candle." : " candles."),
    facts: [
      ["First open", number(first.open)],
      [last.complete ? "Last close" : "Forming candle", number(last.close)],
      ["High", number(high.high)],
      ["Low", number(low.low)],
    ],
    note: currency ? "Prices in " + currency : "",
    evidence: {
      title: "How the price range was calculated",
      body: changeCalculation(first.open, last.close),
      facts: [
        ["First candle", stamp(first.time)],
        [
          last.complete ? "Last closed candle" : "Forming candle",
          stamp(last.time),
        ],
        ["Highest traded price", number(high.high) + " · " + stamp(high.time)],
        ["Lowest traded price", number(low.low) + " · " + stamp(low.time)],
      ],
      note:
        rows.length +
        " visible market " +
        (rows.length === 1 ? "candle. " : "candles. ") +
        "The saved chart data carries the original values.",
    },
    annotation: "range",
    levels: drawing.levels,
    callout: drawing.callout,
  };
}

const namedCandle = /\b(?:(?:(?:dragonfly|gravestone|graveyard|long[ -]legged|four[ -]price) )?dojis?|(?:inverted )?hammer|hanging man|shooting star|marubozu|spinning top|high[ -]wave|engulfing|harami(?: cross)?|inside (?:bar|candle)|outside (?:bar|candle)|piercing (?:line|pattern)|dark cloud(?: cover)?|(?:morning|evening) (?:doji )?star|(?:three|3) (?:white soldiers|black crows))\b/i;
const multiCandle = /\b(?:engulfing|harami|inside (?:bar|candle)|outside (?:bar|candle)|piercing (?:line|pattern)|dark cloud|(?:morning|evening) (?:doji )?star|(?:three|3) (?:white soldiers|black crows)|(?:candlestick|multi[ -]candle) patterns?)\b/i;

const normalizeCandleName = (value) => value.toLowerCase().replace(/[\u2010-\u2015-]/g, " ")
  .replace(/\b(inside|outside) candle\b/g, "$1 bar").replace(/\bpiercing pattern\b/g, "piercing line")
  .replace(/\bgraveyard doji/g, "gravestone doji").replace(/\bdojis\b/g, "doji").replace(/\b3\b/g, "three");

export function requestedPatternName(question) {
  const named = namedCandle.exec(question);
  if (named) {
    const term = normalizeCandleName(named[0]);
    const side = /\b(bullish|bearish)\s+$/i.exec(question.slice(0, named.index));
    return side ? side[1].toLowerCase() + " " + term : term;
  }
  const triangle = /\b(?:(ascending|descending|symmetrical)\s+)?triangles?\b/i.exec(question);
  if (triangle) return (triangle[1] ? triangle[1].toLowerCase() + " " : "") + "triangle";
  const channel = /\b(?:(horizontal|rising|falling)(?:\s+parallel)?\s+)?channels?\b/i.exec(question);
  if (channel) return channel[1] ? channel[1].toLowerCase() + (/^(?:rising|falling)$/i.test(channel[1]) ? " parallel" : "") + " channel" : "channel";
  return null;
}

export function isCandleReading(question) {
  return namedCandle.test(question) || multiCandle.test(question) ||
    /\bohlc\b|(?:type|kind|shape|name) of (?:this |the |that |a )?(?:candle|bar)|(?:candle|candlestick) (?:shape|type|name)|\b(?:this|selected|pinned|pointed.at|current) (?:candle|bar)\b/i.test(question);
}

function candleAnswer({ rows, currency, stamp, anchorTime, shapeLead = [], chartType, interval, schedule }, question = "") {
  if (anchorTime == null)
    return {
      title: "Choose a candle to read",
      body: "Click or tap a candle. With the chart focused, use the arrow keys and press Enter.",
      action: "pick",
    };
  const candle = rows.at(-1);
  const drawing = chartAnnotation("candle", rows, anchorTime);
  const sample = rows.length <= candleContextBars
    ? shapeLead.filter((b) => b.time < rows[0].time).concat(rows).slice(-candleContextBars - 1)
    : rows.slice(-candleContextBars - 1);
  const smoothed = chartType === "heikin";
  const shape = candleShape(sample, sample.length - 1, smoothed, interval, schedule);
  const pattern = candlePattern(sample, sample.length - 1, interval, schedule);
  const status = candleStatus(candle);
  const candleTime = stamp(candle.time);
  const closed = status === "Closed";
  const facts = [
    ["Open", number(candle.open)],
    ["High", number(candle.high)],
    ["Low", number(candle.low)],
    [closed ? "Close" : "Last price", number(candle.close)],
  ];
  const patternLabel = pattern ? pattern.name + " · " + pattern.bars + " candles" : "";
  const patternFirst = pattern && !isNamedCandleShape(shape);
  if (pattern) facts.push(patternFirst
    ? ["Sequence length", pattern.bars + (smoothed ? " market candles" : " candles")]
    : [smoothed ? "Market candle sequence" : "Candle sequence", patternLabel]);
  else if (closed && multiCandle.test(question)) facts.push(["Candle sequence", "No supported pattern confirmed"]);
  return {
    title: patternFirst ? pattern.name : shape?.name ?? status + " candle",
    body: [pattern?.meaning ?? shape?.meaning, (shape ? status + " · " : "") + candleTime + "."].filter(Boolean).join(" "),
    facts,
    note: [shape && smoothed ? "Shape uses Heikin Ashi. Prices and sequences use traded candles." : "", currency ? "Prices in " + currency + "." : ""].filter(Boolean).join(" "),
    evidence: closed ? {
      title: "What the candle records",
      body: changeCalculation(candle.open, candle.close),
      facts: [
        ...(shape?.tone ? [["Reading", shape.tone]] : []),
        ...(shape ? [["Body within range", Math.round(shape.body * 100) + "%"]] : []),
        ...(pattern ? [["Candle sequence", patternLabel], ["Pattern candles", stamp(pattern.from) + " – " + stamp(pattern.to)]] : []),
        ["Candle time", candleTime],
        ["High minus low", number(candle.high - candle.low)],
        ["Body size", number(Math.abs(candle.close - candle.open))],
      ],
      note: "The price calculation uses the underlying market candle.",
    } : {
      title: status === "Forming" ? "Prices recorded so far" : "Observed candle prices",
      facts: [["Candle time", candleTime], ...facts],
      note: status === "Forming"
        ? "This view captured the candle before it closed."
        : "The feed has yet to confirm that this interval ended.",
    },
    annotation: "candle",
    levels: drawing.levels,
    callout: drawing.callout,
  };
}

function candleScanAnswer(question, scope) {
  const { rows, shapeLead = [], interval, chartType, stamp, schedule } = scope;
  const limit = /\blast\s+(\d+)\s+(?:(?:closed|completed)\s+)?(?:candles?|bars?)\b/i.exec(question);
  const count = limit ? Number(limit[1]) : rows.length;
  if (count < 1 || !Number.isSafeInteger(count)) return { title: "Choose at least one candle", body: "The scan uses a positive number of closed candles." };
  const offset = shapeLead.length;
  const sample = shapeLead.concat(rows);
  const visible = rows.flatMap((bar, index) => bar.complete === true ? [index + offset] : []).slice(-count);
  const smoothed = chartType === "heikin";
  const requested = requestedPatternName(question);
  const matches = (reading) => reading && (requested
    ? (requested === "hammer" ? reading.id === "hammer" : normalizeCandleName(reading.name).includes(requested))
    : reading.bars > 1);
  const suffix = visible.length < count ? " The view contains " + visible.length + " of the requested " + count + " closed candles." : "";
  const title = requested ? "No confirmed " + requested + " match" : "No supported sequence confirmed";
  const results = visible.flatMap((index) => {
    const pattern = candlePattern(sample, index, interval, schedule);
    const shape = candleShape(sample, index, smoothed, interval, schedule);
    const reading = matches(pattern) ? pattern : matches(shape) ? shape : null;
    return reading ? [{ reading, candle: sample[index] }] : [];
  });
  const latest = results.at(-1);
  if (!latest) return {
    title, body: "Checked " + visible.length + " closed candles." + suffix,
    note: "Directional names require five consecutive candles before the shape or sequence.",
  };
  const { reading, candle } = latest;
  const facts = [
    ["Closed candles checked", String(visible.length)], ["Matching candles", String(results.length)],
    ["Latest candle", stamp(candle.time)],
    ...(reading.bars ? [["Sequence starts", stamp(reading.from)], ["Sequence length", reading.bars + " closed candles"]] : []),
  ];
  return {
    title: "Latest match · " + reading.name,
    body: reading.meaning + suffix,
    facts,
    note: smoothed ? "Shape uses Heikin Ashi. Sequences use traded candles." : "",
    evidence: { title: "What the candlestick scan checked", body: "Each match uses only the closed candles available through that candle.", facts },
    ...(/\b(?:mark|draw|plot|annotate)\b/i.test(question) ? { callout: { time: candle.time, price: candle.close, title: reading.name } } : {}),
  };
}

function levelAnswer(kind, { rows, stamp, anchorTime }) {
  const { levels, callout } = chartAnnotation(kind, rows, anchorTime);
  const count = rows.filter((row) => row.complete === true).length;
  const name = kind === "levels" ? "support or resistance" : kind;
  const title = levels.length
    ? levels.map((level) => level.label).join(" and ")
    : "No qualifying " + name + " level";
  return {
    title,
    body: levels.length
      ? "Dashed lines mark repeated swings through " + stamp(rows.at(-1).time) + "."
      : count < 9
        ? "The scan needs at least nine closed candles."
        : "At least two confirmed swings must agree within the price tolerance.",
    facts: levels.map((point) => [point.label, number(point.price)]),
    note: levels.length === 1 && kind === "levels"
      ? "No qualifying " + (levels[0].label === "Support" ? "resistance" : "support") + " level."
      : "",
    evidence: {
      title: "How the price levels were tested",
      body: "Each swing uses two closed candles on either side. The scan looks for the nearest swing low below the final price or swing high above it with at least one other swing within 35% of the median candle range.",
      facts: [
        ["Closed candles checked", String(count)],
        ...levels.flatMap((level) => [
          [level.label + " touches", String(level.touches.length)],
          ...level.touches.slice(0, 3).map((point) => [stamp(point.time), number(point.price)]),
        ]),
      ],
    },
    annotation: kind,
    levels,
    callout,
  };
}

function patternAnswer(kind, { rows, stamp, anchorTime }) {
  const { pattern, callout } = chartAnnotation(kind, rows, anchorTime);
  const evidence = {
    title: "How the pattern was tested",
    body:
      pattern.count < 16
        ? "The pattern scan needs at least 16 closed candles to test its upper and lower boundaries."
        : "The scan fits separate lines to swing highs and lows. A swing needs two closed candles on each side. Each line needs at least three touches within tolerance.",
    facts: [
      ["Closed candles checked", String(pattern.count)],
      ...(pattern.from == null
        ? []
        : [["Candle window", stamp(pattern.from) + " – " + stamp(pattern.to)]]),
    ],
    note: pattern.reason,
  };
  if (!pattern.name)
    return {
      title:
        pattern.count < 16
          ? "Too few closed candles to test a pattern"
          : "No qualifying " + (kind === "pattern" ? "triangle or channel" : kind),
      body: pattern.reason,
      note: pattern.count + " closed candles checked",
      annotation: kind,
      pattern,
      evidence,
    };
  const { upper, lower } = pattern.boundaries;
  evidence.facts.push(
    ["Upper swing highs", String(upper.touches.length)],
    ["Lower swing lows", String(lower.touches.length)],
    ["Initial line spacing", number(upper.start - lower.start)],
    ["Final line spacing", number(upper.end - lower.end)],
  );
  return {
    title: "Possible " + pattern.name.toLowerCase(),
    body:
      "Within the model’s tolerance, the upper line fits " +
      upper.touches.length +
      " swing highs and the lower line fits " +
      lower.touches.length +
      " swing lows.",
    facts: [
      ["Upper line at the end", number(upper.end)],
      ["Lower line at the end", number(lower.end)],
    ],
    note:
      pattern.count +
      " closed candles checked. A close beyond a boundary can invalidate this fit.",
    annotation: kind,
    pattern,
    callout,
    evidence,
  };
}

function candleTimes({ interval, timezone = "UTC" }) {
  const daily = interval >= 1440;
  const date = new Intl.DateTimeFormat("en-GB", {
    timeZone: daily ? "UTC" : timezone,
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  const clocks = daily ? [] : [false, true].map((seconds) => new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" } : {}),
    hourCycle: "h23",
    timeZoneName: "shortOffset",
  }));
  const time = (epoch) => {
    const instant = new Date(epoch * 1000);
    const [calendarDay, clock] = [date.format(instant), clocks[Number(epoch % 60 !== 0)]];
    return {
      value: daily ? instant.toISOString().slice(0, 10) : instant.toISOString(),
      label: clock ? calendarDay + " · " + clock.format(instant) : calendarDay,
    };
  };
  return {
    time,
    convention: daily ? "Candle dates · UTC" : "Candle starts · " + (zones[timezone] || timezone),
    range: (rows) => time(rows[0].time).label + " – " + time(rows.at(-1).time).label,
  };
}

const scanBounds = (scan, lookback, follow) => scan >= 1 && scan <= 500 && lookback >= 1 && lookback <= 200 && follow >= 1 && follow <= 10;

export function rangeScanRequest(question) {
  const window = /\b(?:last|most recent)\s+(\d+)\s+(?:(?:closed|completed)\s+)?(?:\d+[\s-]*(?:minutes?|mins?|hours?|hrs?|[mh])\s+)?(?:candles?|bars?)\b/i.exec(question);
  const baseline = /\b(?:prior|previous|preceding)\s+(\d+)(?:[\s-]+(?:(?:closed|completed)[\s-]+)?(?:candles?|bars?))?\b/i.exec(question) ??
    /\b(\d+)\s+(?:(?:closed|completed)\s+)?(?:candles?|bars?)\s+(?:immediately\s+)?before\b/i.exec(question);
  if (!window || !baseline || !/\bbreak(?:s|out|outs|ing)?\b/i.test(question)) return null;
  const followMatch = /\bnext\s+(\d+|one|two|three|four|five)\s+(?:(?:closed|completed)\s+)?(?:closes?|candles?|bars?)\b/i.exec(question);
  const followCount = followMatch?.[1]?.toLowerCase();
  const follow = { one: 1, two: 2, three: 3, four: 4, five: 5 }[followCount] ?? Number(followCount ?? 2);
  const [scan, lookback] = [Number(window[1]), Number(baseline[1])];
  if (!scanBounds(scan, lookback, follow))
    return { error: "Use 1–500 candles for the scan, 1–200 for the prior range and 1–10 for the follow-up closes." };
  const comparison = /\bcompar(?:e|ing|ison)\b|\b(?:use|using|check)\s+(?:only\s+)?(?:the\s+)?(?:last|most recent)\s+(?:closed\s+|completed\s+)?(?:hourly|\d+[\s-]*(?:minutes?|mins?|hours?|hrs?|[mh]))\b/i.exec(question);
  const primary = comparison ? question.slice(0, comparison.index) : question;
  const instrument = /\b([a-z]{3})\s*\/\s*([a-z]{3})\b/i.exec(primary);
  const symbol = instrument ? (instrument[1] + "/" + instrument[2]).toUpperCase() : null;
  const primaryTime = [...primary.matchAll(analystTimeframe)][0];
  const interval = primaryTime ? timeframeMinutes(primaryTime) : null;
  const reference = comparison ? question.slice(comparison.index) : "";
  const referenceTime = [...reference.matchAll(analystTimeframe)][0];
  const ema = localStudyRequests(reference).find(({ kind }) => kind === "ema");
  const studyInterval = referenceTime ? timeframeMinutes(referenceTime) : null;
  const studyId = ema && !ema.error && studyInterval ? "ema" + (ema.period ?? studies.ema.period) : null;
  const studyError = ema?.error || (comparison && (!ema || !studyInterval || studyInterval >= 1440 || !Object.hasOwn(intervals, studyInterval))
    ? "Name a supported intraday comparison interval and EMA period, such as 1h EMA20." : null);
  const drawing = [...question.matchAll(/\b(?:mark|draw|plot|annotate|highlight)\b[^.!?]*/gi)];
  const drawFollow = drawing.some(([part]) => /\b(?:confirm\w*|return\w*|follow[ -]?up|invalidation|subsequent|next (?:one|two|three|\d+) (?:closes?|candles?)|closed? back inside)\b/i.test(part));
  return { scan, lookback, follow, symbol, interval, studyInterval, studyId, studyError,
    dubai: /\bdubai\b/i.test(question), draw: drawing.length > 0, drawFollow };
}

export function encodeRangeScan({ scan, lookback, follow, dubai, draw, drawFollow, studyInterval, studyId }) {
  return [scan, lookback, follow, Number(dubai), Number(draw), studyId || "", studyId ? studyInterval : "", Number(Boolean(drawFollow))].join(",");
}

function decodeRangeScan(value = "") {
  const parsed = /^(\d+),(\d+),(\d+),([01]),([01]),(?:(ema\d{1,3}),(\d+)|,)(?:,([01]))?$/.exec(value);
  if (!parsed) return null;
  const [, scan, lookback, follow, dubai, draw, studyId, studyInterval, drawFollow] = parsed;
  if (!scanBounds(+scan, +lookback, +follow) || (studyId && !Object.hasOwn(intervals, studyInterval))) return null;
  return { scan: +scan, lookback: +lookback, follow: +follow, dubai: dubai === "1", draw: draw === "1", drawFollow: drawFollow === "1", studyId, studyInterval: +studyInterval };
}

export function rangeScanAnswer(scope, request, comparison) {
  const { interval, symbol, rows, pipSize } = scope;
  const { scan, lookback, follow, dubai, draw, drawFollow, studyInterval, studyId, studyError } = request;
  if (request.error) return { title: "Check the candle counts", body: request.error };
  if ((request.symbol && request.symbol !== symbol) || (request.interval && request.interval !== interval)) {
    const market = request.symbol || symbol;
    const timeframe = intervalLabel(request.interval || interval);
    return { title: "Open " + market + " · " + timeframe, body: "This chart is " + symbol + " · " + intervalLabel(interval) + ". Open the requested chart and run the scan there." };
  }
  const result = scanRangeBreak(candlesThrough(rows, scope.anchorTime), request);
  const { range, bar, available, total } = result;
  const when = candleTimes({ ...scope, timezone: dubai ? "Asia/Dubai" : scope.timezone });
  const breakoutTime = bar ? when.time(bar.time) : null;
  const zonesNote = when.convention;
  const price = recordedNumber;
  const gap = (a, b) => {
    const change = Math.abs(a - b);
    if (!pipSize) return price(change) + " in price";
    const pips = change / pipSize;
    return pips < 0.01 ? "<0.01 pips" : pips.toLocaleString("en-US", { maximumFractionDigits: 2 }) + " pips";
  };
  const levels = range && draw ? [
    { time: range.high.time, price: range.high.high, label: bar ? "Prior high" : "Current high" },
    { time: range.low.time, price: range.low.low, label: bar ? "Prior low" : "Current low" },
  ].map((level) => ({ ...level, from: range.prior[0].time, to: bar?.time ?? range.prior.at(-1).time })) : [];
  const basis = bar || result.last;
  const cutoff = basis && interval < 1440 ? basis.time + interval * 60 : null;
  const comparisonLabel = studyId && intervalLabel(studyInterval) + " EMA " + studyId.slice(3);
  const facts = range ? [[bar ? "Frozen range" : "Current range", price(range.low.low) + " – " + price(range.high.high)]] : [];
  const notes = [];
  const studyEvidence = [];
  let title = "No qualifying break";
  let body = "None of the last " + scan + " closed candles crossed its prior " + lookback + "-candle range.";
  let callout;
  const steps = [];
  if (available < scan) {
    notes.push("The full scan needs " + (scan + lookback) + " closed candles. Only " + available + " of " + scan + " candidates have a complete prior range in the " + total + " available closed candles.");
    if (!bar) {
      title = "Insufficient history for the full scan";
      body = available ? "No break appeared in the " + available + " candidates checked." : "The scan has no candidate with a complete prior range.";
    }
  }
  if (bar) {
    const primary = result.beyond ?? result.sides[0];
    const side = primary.direction === 1 ? "Upside" : "Downside";
    const crossedBoth = result.sides.length === 2;
    const after = result.after.map((candle) => {
      const inside = candle.close >= range.low.low && candle.close <= range.high.high;
      const sameSide = !inside && (candle.close - primary.level) * primary.direction > 0;
      return { candle, label: inside ? "Inside the frozen range" : crossedBoth && !result.beyond
        ? (candle.close > range.high.high ? "Above the frozen range" : "Below the frozen range")
        : sameSide ? "Held beyond the broken level" : "Crossed the opposite edge", inside, sameSide };
    });
    const allHeld = after.length === follow && after.every(({ sameSide }) => sameSide);
    const returned = after.some(({ inside }) => inside);
    const opposite = after.some(({ inside, sameSide }) => !inside && !sameSide);
    title = result.beyond
      ? side + (returned ? " break returned inside" : opposite ? " break reversed past the opposite edge"
        : allHeld ? " break held for " + follow + (follow === 1 ? " close" : " closes") : " close beyond the range")
      : (crossedBoth ? "Two-sided" : side) + " wick-through";
    body = result.beyond ? "The candle closed beyond the prior " + primary.field + "." : "The break candle closed inside the frozen range.";
    if (crossedBoth) body += " Both edges traded through. Candle data gives no crossing order.";
    for (const edge of result.sides) {
      const closedBeyond = result.beyond === edge;
      const observed = closedBeyond ? bar.close : edge.extreme;
      steps.push({ label: (closedBeyond ? "Closed beyond prior " : "Wicked through prior ") + edge.field,
        value: price(observed), time: breakoutTime,
        detail: gap(observed, edge.level) + " past " + price(edge.level) });
    }
    for (let i = 0; i < follow; i++) {
      const next = after[i];
      steps.push(next ? { label: "Close +" + (i + 1), value: price(next.candle.close),
        time: when.time(next.candle.time), detail: next.label }
        : { label: "Close +" + (i + 1), value: "Unavailable", detail: "No later closed candle in this view" });
    }
    if (drawFollow) {
      const returnedAt = after.find(({ inside }) => inside);
      const reversedAt = result.beyond && after.find(({ inside, sameSide }) => !inside && !sameSide);
      const marked = returnedAt || reversedAt || (allHeld ? after.at(-1) : null);
      if (marked) levels.push({ time: marked.candle.time, price: marked.candle.close,
        label: returnedAt ? "Returned inside" : reversedAt ? "Opposite edge" : "Hold confirmed" });
    }
    callout = draw ? { time: bar.time, price: result.beyond ? bar.close : primary.extreme,
      title: title, detail: gap(result.beyond ? bar.close : primary.extreme, primary.level) + " past " + price(primary.level) } : undefined;
  }
  if (studyError) facts.push(["Timeframe comparison", studyError]);
  if (studyId) {
    const match = comparison?.id === studyId && comparison.intervalMinutes === studyInterval && comparison.cutoff === cutoff;
    if (match && Number.isFinite(comparison.value)) {
      const relation = comparison.close > comparison.value ? "above" : comparison.close < comparison.value ? "below" : "at";
      const digits = pipSize ? Math.round(-Math.log10(pipSize)) + 1 : null;
      let close = digits == null ? price(comparison.close) : comparison.close.toFixed(digits);
      let ema = digits == null ? price(comparison.value) : comparison.value.toFixed(digits);
      if (close === ema && relation !== "at") {
        close = price(comparison.close);
        ema = price(comparison.value);
      }
      facts.push([comparisonLabel, "Close " + close + " · " + relation + " EMA " + ema]);
      facts.push([intervalLabel(studyInterval) + " close time", when.time(comparison.closedAt).label]);
      studyEvidence.push([intervalLabel(studyInterval) + " close", price(comparison.close)], [comparisonLabel + " value", price(comparison.value)]);
      const markedBar = draw && cutoff != null && rows.findLast(({ time, complete }) =>
        complete === true && time < comparison.closedAt && time + interval * 60 >= comparison.closedAt);
      if (markedBar) levels.push({ time: markedBar.time, price: comparison.value, label: comparisonLabel, reference: true });
    } else {
      facts.push([comparisonLabel, (match && comparison.error) || "Unavailable at the comparison cutoff"]);
    }
    if (cutoff != null) facts.push([bar ? "As of break close" : "As of last scan close", when.time(cutoff).label]);
  }
  const evidence = {
    title: "How the range break was checked",
    body: "Each candidate uses the high and low of the " + lookback + " preceding closed candles. Any strict wick or close beyond either edge qualifies. Later closes use the frozen bounds, and a close on an edge counts as inside." +
      (studyId ? " The requested EMA starts with a simple mean, then uses only completed candles through the comparison cutoff." : ""),
    facts: [
      ["Eligible candles in search window", String(available)],
      ...(range ? [["Range candle starts", when.range(range.prior)]] : []),
      ...(bar ? [["Break candle close", price(bar.close)]] : []),
      ...(comparisonLabel && Number.isFinite(comparison?.sampleCount) ? [[comparisonLabel + " history", comparison.sampleCount + " closed candles"]] : []),
      ...studyEvidence,
      ...(pipSize ? [["Pip size", String(pipSize)]] : []),
      ...facts,
    ],
  };
  return { title, body, facts, steps, readingMeta: zonesNote, note: notes.join(" "), evidence,
    annotation: "break-scan", annotationScan: encodeRangeScan(request), levels, callout,
    compareAt: studyId && !studyError && cutoff != null ? { cutoff, interval: studyInterval, id: studyId } : null };
}

function missingVolume({ bar, volume, sampleCount, average }) {
  if (volume == null) return "This candle has no reported volume.";
  if (!bar.complete) return "A volume comparison requires a closed candle.";
  return sampleCount < breakoutLookback
    ? "Only " + sampleCount + " of the " + breakoutLookback + " required prior volumes are available."
    : average === 0 ? "The prior volume average was zero." : "Relative volume is unavailable.";
}

function breakoutAnswer(kind, scope) {
  const { rows, anchorTime, date, currency } = scope;
  const { event, priceEvent, title, callout, levels } = chartAnnotation(kind, rows, anchorTime, scope);
  const observed = event || priceEvent;
  const required = kind.startsWith("volume-");
  const failed = kind.includes("failed");
  const when = candleTimes(scope);
  const closed = rows.filter((row) => row.complete).length;
  const readingMeta = [currency, when.convention].filter(Boolean).join(" · ");
  const rangeRule = "The highest high and lowest low of the prior " + breakoutLookback + " closed market candles set the range.";
  const priceRule = failed
    ? "A wick or a close must cross an edge. The close must return to the original range on that candle or one of the next " + returnWindow + " closed candles. A close on either edge counts as inside."
    : "A close above the high or below the low confirms the breakout.";
  const volumeRule = "The break candle’s reported volume is divided by the mean of all " + breakoutLookback + " prior volumes.";
  const volumeMinimum = "Volume confirmation requires at least " + highVolumeRatio + "× that average.";
  const evidence = {
    title: "How the breakout was tested",
    body: [rangeRule, priceRule, ...(required ? [volumeRule, volumeMinimum] : [])].join(" "),
  };
  const base = { title, evidence, annotation: kind, levels, callout };
  if (!observed) return {
    ...base,
    body: closed <= breakoutLookback
      ? "The first " + breakoutLookback + " closed candles establish the range. This view has " + closed + " closed candles and needs at least " + (breakoutLookback + 1) + "."
      : "No qualifying " + (failed ? "return inside the prior range" : "close outside the prior range") +
        (date ? " on " + date + "." : " through " + when.time(rows.at(-1).time).label + "."),
    evidence: { ...evidence, facts: [["Closed candles in view", String(closed)]] },
  };
  const { bar, prior, confirmation, ratio, average, volume, bounds, label, field, level, outside } = observed;
  const side = label === "Upside" ? "above" : "below";
  const closesLater = confirmation !== bar;
  const elapsed = closesLater ? rows.filter((row) =>
    row.complete && row.time > bar.time && row.time <= confirmation.time,
  ).length : 0;
  const steps = levels.map((point) => ({
    label: point.label, value: recordedNumber(point.price), time: when.time(point.time),
  }));
  steps.push({
    label: bounds ? "Swept both edges" : (outside ? "Closed " : "Wicked ") + side,
    value: bounds ? recordedNumber(bar.high) + " / " + recordedNumber(bar.low) : recordedNumber(outside ? bar.close : bar[field]),
    time: when.time(bar.time),
  });
  if (failed) steps.push({
    label: "Closed back inside",
    value: recordedNumber(confirmation.close),
    time: closesLater ? when.time(confirmation.time) : null,
    detail: closesLater ? elapsed + " " + (elapsed === 1 ? "candle" : "candles") + " later" : "Same candle",
  });
  const band = failed && !bounds ? priceExtremes(prior) : null;
  const otherField = field === "high" ? "low" : "high";
  const otherEdge = band?.[otherField];
  const breakTime = when.time(bar.time).label;
  const measuredPrice = recordedNumber(outside ? bar.close : bar[field]);
  let summary = bounds
    ? "The " + breakTime + " candle crossed both edges of the prior range. The order is unknown."
    : "The " + breakTime + " candle " + (outside ? "closed at " : "wicked to ") + measuredPrice +
      " " + side + " the prior " + field + " of " + recordedNumber(level) + ".";
  if (failed) summary += " Price closed back inside at " + recordedNumber(confirmation.close) +
    (closesLater ? " " + elapsed + (elapsed === 1 ? " candle later." : " candles later.") : " on the same candle.");
  if (required && ratio != null) {
    const displayedRatio = ratio.toLocaleString("en-US", { maximumSignificantDigits: 4 });
    const ratioText = Number(displayedRatio) === highVolumeRatio && ratio !== highVolumeRatio
      ? recordedNumber(ratio) : displayedRatio;
    summary += " Break volume was " + ratioText + "× the prior " + breakoutLookback + "-candle average.";
  }
  evidence.body = required ? evidence.body : [evidence.body, volumeRule].join(" ");
  evidence.facts = [
    ["Range lookback", when.range(prior)],
    ...(otherEdge ? [[otherField === "high" ? "Prior high" : "Prior low",
      recordedNumber(otherEdge[otherField]) + " · " + when.time(otherEdge.time).label]] : []),
    ["Break candle open", recordedNumber(bar.open)],
    ...(bounds || (!outside && field === "high") ? [] : [["Break candle high", recordedNumber(bar.high)]]),
    ...(bounds || (!outside && field === "low") ? [] : [["Break candle low", recordedNumber(bar.low)]]),
  ];
  return {
    ...base,
    body: bounds ? "The order of the two moves is unknown." : "",
    summary,
    readingMeta,
    steps,
    volumeEvidence: ratio == null ? null : { observed: volume, average },
    volumeCutoff: required ? highVolumeRatio : null,
    note: ratio == null
      ? [volume == null ? "" : "Reported break volume was " + recordedNumber(volume) + ".", missingVolume(observed)].filter(Boolean).join(" ")
      : "",
  };
}

function volumeAnswer(kind, scope) {
  const { volume, title, callout } = chartAnnotation(kind, scope.rows, scope.anchorTime, scope);
  const when = candleTimes(scope);
  const timestamp = volume ? when.time(volume.bar.time).label : null;
  return {
    title,
    body: timestamp ? timestamp + "." : "No closed candle reports volume in this view.",
    summary: volume?.ratio != null
      ? "The " + timestamp + " candle recorded " + recordedNumber(volume.volume) + " in volume."
      : undefined,
    facts: volume?.volume == null || volume.ratio != null ? [] : [
      [volume.bar.complete ? "Reported volume" : "Reported so far", recordedNumber(volume.volume)],
    ],
    note: volume && volume.ratio == null ? missingVolume(volume) : "",
    evidence: volume ? {
      title: "Which volumes were used",
      body: "Relative volume is the reported candle volume divided by the arithmetic mean of all " + breakoutLookback + " preceding closed candles’ volumes.",
      facts: volume.prior.length ? [["Volume lookback", when.range(volume.prior)]] : [],
    } : undefined,
    annotation: kind,
    volumeEvidence: volume?.ratio == null ? null : { observed: volume.volume, average: volume.average },
    callout,
  };
}

const namedStudies = [
  ["EMA", /\bema(?=\b|\d)|exponential moving average/i, ["ema"]],
  ["SMA", /\bsma(?=\b|\d)|simple moving average/i, ["sma"]],
  ["WMA", /\bwma(?=\b|\d)|weighted moving average/i, ["wma"]],
  ["RSI", /\brsi(?=\b|\d)|relative strength index/i, ["rsi"]],
  ["MACD", /\bmacd(?=\b|\d)|moving average convergence/i, ["macd", "macdext"]],
  ["ATR", /\batr(?=\b|\d)|average true range/i, ["atr"]],
  ["ADX", /\badx(?=\b|\d)|average directional index/i, ["adx"]],
  ["VWAP", /\bvwap(?=\b|\d)|volume[- ]weighted average price/i, ["vwap"]],
  ["Bollinger Bands", /\bbbands?\b|bollinger/i, ["bb", "bbands"]],
  ["ROC", /\broc(?=\b|\d)|rate of change/i, ["roc"]],
  ["Momentum", /\bmom(?=\b|\d)|\bmomentum\b/i, ["mom"]],
];

const localMethods = {
  ema: "Exponential mean, seeded by a simple mean",
  sma: "Simple mean of recent closes",
  wma: "Linearly weighted mean of recent closes",
  rsi: "Wilder-smoothed gains and losses",
  macd: "Fast and slow exponential means plus a signal mean",
  atr: "Wilder-smoothed true range",
  bb: "Simple mean and two population standard deviations",
  roc: "Percentage change from the lookback close",
  mom: "Difference from the lookback close",
};

function studyAnswer(wanted, scope, requests = []) {
  const { rows, local, remote, stamp } = scope;
  const first = rows[0],
    last = rows.at(-1);
  const readings = local.map(({ key, label }) => ({
    kind: key.match(/^[a-z]+/i)?.[0],
    id: key.match(/^macd\d+x\d+x\d+/)?.[0],
    period: Number(key.match(/^[a-z]+(\d+)/i)?.[1]),
    source: "Local study",
    label: label.trim(),
    reading: last[key],
    time: last.time,
  }));
  for (const study of remote) {
    const point = study.values.findLast(
      (b) => b.time >= first.time && b.time <= last.time,
    );
    for (const field of study.fields) {
      readings.push({
        kind: study.route?.replace(/^\//, ""),
        period: Number(study.params?.time_period),
        source: "Twelve Data",
        label: study.title + (study.fields.length > 1 ? " · " + field : ""),
        reading: point?.[field],
        time: point?.time,
      });
    }
  }
  const matches = (entry, [, name, kinds]) => {
    if (!(entry.kind ? kinds.includes(entry.kind.toLowerCase()) : name.test(entry.label))) return false;
    const request = requests.find(({ kind }) => kinds.includes(kind));
    return !request?.error && (request?.period == null || entry.period === request.period) &&
      (request?.id == null || entry.id === request.id);
  };
  const selected = wanted.length
    ? readings.filter((entry) => wanted.some((term) => matches(entry, term)))
    : readings;
  const missing = wanted
    .filter((term) => !selected.some((entry) => matches(entry, term)))
    .map(([label, , kinds]) => {
      const period = requests.find(({ kind }) => kinds.includes(kind))?.period;
      return label + (period == null ? "" : " " + period);
    });
  if (!selected.length)
    return {
      title: missing.length
        ? missing.join(" and ") + " missing from this view"
        : "No indicators applied",
      body: scope.frozen
        ? "This saved view contains only the studies captured with it."
        : "Choose an indicator to add it to the chart, then read the updated view.",
      action: scope.frozen ? null : "indicators",
    };
  const facts = selected.map(({ label, reading, time }) => [
    label,
    Number.isFinite(reading) && time < last.time
      ? number(reading) + " · " + stamp(time)
      : number(reading),
  ]);
  const notes = [];
  if (missing.length)
    notes.push(missing.join(" and ") + " missing from this view.");
  if (selected.some((entry) => !Number.isFinite(entry.reading)))
    notes.push(
      "Some indicators have no reported value in the selected window.",
    );
  return {
    title:
      facts.length === 1
        ? facts[0][0] + " · " + facts[0][1]
        : "Indicator readings",
    body: "Latest available readings through " + stamp(last.time) + ".",
    facts: facts.length === 1 ? [] : facts,
    note: notes.join(" "),
    evidence: {
      title: "Where the indicator readings came from",
      body: "Local studies use market candles. Provider studies use observations reported by Twelve Data at or before the last visible candle.",
      facts: selected.map(({ label, reading, time, source, kind }) => [
        label,
        [
          number(reading),
          source === "Local study" ? localMethods[kind] || source : source,
          Number.isFinite(time) ? stamp(time) : "",
        ]
          .filter(Boolean)
          .join(" · "),
      ]),
      note: notes.join(" "),
    },
  };
}

const sessions = [
  ["Sydney", /\bsydney\b|\baustralia\b/i],
  ["Tokyo", /\b(?:tokyo|japan|asia|asian)\b/i],
  ["London", /\blondon\b/i],
  ["New York", /\bnew york\b/i],
];

function sessionAnswer(question, { instant, zone }, asOf, selected = false) {
  const names = sessions
    .filter(([, pattern]) => pattern.test(question))
    .map(([name]) => name);
  const centres = sessionClock(asOf).filter(
    (c) => !names.length || names.includes(c.name),
  );
  const active = centres.filter((c) => c.active);
  const title =
    centres.length === 1
      ? centres[0].name +
        (centres[0].active ? " regional FX window is active" : " regional FX window is inactive")
      : active.length
        ? active.map((c) => c.name).join(" and ") +
          (active.length > 1 ? " FX windows are active" : " FX window is active")
        : names.length
          ? "The requested FX windows are inactive"
          : "No regional FX windows are active";
  return {
    title,
    body:
      "Weekday FX reference hours as of " + instant(asOf) + " · " + zone + ".",
    facts: [
      ...active.map((c) => [c.name + " ends", instant(c.window.end)]),
      ...centres
        .filter((c) => names.includes(c.name) && !c.active && c.next)
        .map((c) => [c.name + " starts next", instant(c.next.start)]),
    ],
    note: selected ? "Uses the selected candle’s timestamp." : "Uses the clock at the time you ask.",
    evidence: {
      title: "How session hours were determined",
      body: "The clock checks weekday reference windows using each market’s local timezone and daylight-saving rules.",
      facts: [
        ["Time checked", instant(asOf) + " · " + zone],
        ...centres.map((c) => [
          c.name,
          c.active
            ? instant(c.window.start) + " – " + instant(c.window.end)
            : c.next
              ? "Inactive · next " + instant(c.next.start)
              : "Inactive",
        ]),
      ],
      note: "These regional reference windows describe session timing. Check actual exchange coverage in the instrument data.",
    },
  };
}

export function readChart(question, scope, now = Date.now() / 1000) {
  const scan = rangeScanRequest(question);
  if (scan) return rangeScanAnswer(scope, scan, scope.comparison?.study);
  const date = requestedDate(question);
  if (date === "")
    return {
      title: "Choose a date on the chart",
      body: "Pick a candle or enter one date in YYYY-MM-DD format.",
      action: "pick",
    };
  if (date) {
    const candle = dateCandle(candlesThrough(scope.rows, scope.anchorTime), { ...scope, date });
    if (!candle)
      return {
        title: date + " is outside this view",
        body: "Move the chart to that date and choose a visible candle.",
        action: "pick",
      };
    scope = { ...scope, date, anchorTime: candle.time };
  }
  if (scope.anchorTime != null) {
    const rows = candlesThrough(scope.rows, scope.anchorTime);
    if (!rows.length)
      return {
        title: "The selected candle is outside this view",
        body: "Choose a visible candle or clear the selection.",
        action: "pick",
      };
    const measurement = scope.measurement;
    scope = {
      ...scope,
      rows,
      measurement: measurement ? measureMove(rows, measurement.from, measurement.to) : null,
      comparison: rows.length === scope.rows.length ? scope.comparison : undefined,
    };
  }
  const { rows, measurement, interval, stamp, instant, zone } = scope;
  if (!rows.length)
    return {
      title: "Waiting for candles",
      body: "An answer will be available once the chart has market data.",
    };
  if (/\b(?:at|between|from) \d{1,2}:\d{2}\b/i.test(question))
    return {
      title: "Choose the candle you want",
      body: "Select the candle at that timestamp to read its market prices. Use the ruler to compare two candles.",
      action: scope.frozen ? null : "pick",
    };
  const asksAboutHours = /right now|currently|open now|what time|is .+ (?:open|closed)|hours|next|when.+open|when.+close|\bsessions? (?:is|are|was|were) (?:open|active)\b/i.test(question);
  const asksAboutSession = /session|trading zone|market.*open/i.test(question) ||
    (asksAboutHours && sessions.some(([, pattern]) => pattern.test(question)));
  const atSelectedCandle = /selected (?:bar|candle)|pinned (?:bar|candle)|at this point|\bhere\b/i.test(question);
  const useSelectedTime = atSelectedCandle && !/\b(?:now|currently)\b/i.test(question);
  if (asksAboutSession && (asksAboutHours || atSelectedCandle)) {
    if ((useSelectedTime || date) && interval >= 1440)
      return {
        title: "Choose an intraday candle for session hours",
        body: "This candle spans multiple session windows. Switch to an intraday interval and select a candle at the time you want to check.",
      };
    if (date && !atSelectedCandle)
      return {
        title: "Choose a candle time for session hours",
        body: "Pick a candle on " + date + " and ask which FX windows were active at the selected candle.",
        action: "pick",
      };
    if (useSelectedTime && scope.anchorTime == null)
      return {
        title: "Choose a candle time for session hours",
        body: "Pick a candle to check regional FX hours at that timestamp.",
        action: "pick",
      };
    return sessionAnswer(question, { instant, zone }, useSelectedTime ? scope.anchorTime : now, useSelectedTime);
  }
  if (
    /predict|forecast|\b(buy|sell)\b|will (?:the )?(?:it|price|\w+)(?: price)? (?:rise|fall|go|reach|break|hit)/i.test(
      question,
    )
  )
    return {
      title: "I can describe the observed move",
      body: "Ask for the price range, a chart pattern or an indicator reading.",
      action: "range",
    };
  if (/\bbreak[ -]?outs?\b|\bfake[ -]?outs?\b|(?:false|failed) breaks?|break(?:ing|s)? (?:above|below)\b/i.test(question)) {
    const failed = /fake|fail|false|trap|reject/i.test(question);
    const required = /\b(?:high|heavy|unusual|above.average) volume\b|volume[- ](?:confirmed|backed|breakout)\b/i.test(question);
    return breakoutAnswer((required ? "volume-" : "") + (failed ? "failed-breakout" : "breakout"), scope);
  }
  if (
    /timeframes?|compare intervals|intervals? agree|align|different directions/i.test(
      question,
    )
  )
    return {
      title: scope.comparison
        ? "Timeframe comparison"
        : "Choose the intervals to compare",
      body: comparisonSummary(scope.comparison),
      action: "compare",
      evidence: scope.comparison
        ? {
            title: "What went into the timeframe comparison",
            body: "Each interval uses its most recent completed candles at the cutoff. Returns use the first open and last close of that interval’s sample.",
            facts: [
              ["Cutoff", instant(scope.comparison.cutoff) + " · " + zone],
              ...scope.comparison.readings.map((reading) => {
                const candles = reading.candles;
                const text = candles.length
                  ? candles.length +
                    " closed " +
                    (candles.length === 1 ? "candle. " : "candles. ") +
                    changeCalculation(candles[0].open, candles.at(-1).close)
                  : reading.error ||
                    "No completed candles in the available history.";
                return [intervalLabel(reading.intervalMinutes), text];
              }),
            ],
            note: "Equal numbers of candles can cover different durations.",
          }
        : undefined,
    };
  if (/measure|ruler|selected move/i.test(question))
    return measurement
      ? {
          title: move(measurement.startClose, measurement.endClose),
          body:
            "Close to close across " + measurement.bars + " selected candles.",
          facts: [
            ["Start", number(measurement.startClose)],
            ["End", number(measurement.endClose)],
            ["High", number(measurement.high)],
            ["Low", number(measurement.low)],
          ],
          evidence: {
            title: "How the ruler measured this move",
            body: changeCalculation(
              measurement.startClose,
              measurement.endClose,
            ),
            facts: [
              ["Start candle", stamp(measurement.from)],
              ["End candle", stamp(measurement.to)],
              ["Observed candles", String(measurement.bars)],
              [
                "Absolute price change",
                number(measurement.endClose - measurement.startClose),
              ],
            ],
            note: "The ruler uses traded closes and checks all retained observations within both anchors.",
          },
        }
      : {
          title: "Choose two candles",
          body: scope.frozen
            ? "This saved view has no measurement."
            : "Select the start and end of the move with the chart ruler.",
          action: scope.frozen ? null : "measure",
        };
  const support = /\bsupport\b/i.test(question);
  const resistance = /\bresistance\b/i.test(question);
  if (support || resistance || /\b(?:price |key |horizontal )levels?\b/i.test(question))
    return levelAnswer(support === resistance ? "levels" : support ? "support" : "resistance", scope);
  if (isCandleReading(question) && !/\bbacktest\b/i.test(question)) {
    const explicitShape = namedCandle.test(question) || multiCandle.test(question);
    if (explicitShape && /\b(?:scan|find|how many|frequency|latest match|most recent)\b/i.test(question))
      return candleScanAnswer(question, scope);
    if (explicitShape && scope.anchorTime == null && /\b(?:last|latest) (?:closed |completed )?(?:candle|bar)\b/i.test(question)) {
      const last = /\b(?:closed|completed)\b/i.test(question) ? rows.findLast((row) => row.complete === true) : rows.at(-1);
      if (last) return candleAnswer({ ...scope, rows: candlesThrough(rows, last.time), anchorTime: last.time }, question);
    }
    if (explicitShape || /\b(?:type|kind|shape|name|pattern)\b/i.test(question)) return candleAnswer(scope, question);
  }
  if (/head (?:and|&) shoulders|double (?:top|bottom)|triple (?:top|bottom)|cup (?:and|&) handle|wedge|pennant|\bflag\b/i.test(question))
    return {
      title: "That pattern is outside this scan",
      body: "Ask for a triangle or price channel to test the confirmed swings.",
      action: "suggestions",
    };
  const triangle = /\btriangles?\b/i.test(question);
  const channel = /\bchannels?\b|\bparallel\b/i.test(question);
  if (triangle || channel || /\b(?:formations?|patterns?|trendlines?)\b/i.test(question))
    return patternAnswer(triangle === channel ? "pattern" : triangle ? "triangle" : "channel", scope);
  const wantedStudies = namedStudies.filter(([, name]) => name.test(question));
  if (
    wantedStudies.length ||
    /indicator|moving average|bands|stud(?:y|ies)/i.test(question)
  )
    return studyAnswer(wantedStudies, scope, localStudyRequests(question));
  if (/\bvolume\b/i.test(question))
    return volumeAnswer(/\b(?:highest|peak|max(?:imum)?|most)\b/i.test(question) ? "volume-peak" : "volume", scope);
  if (/\b(?:tokyo|japan|asia|asian)\b/i.test(question) && !asksAboutHours) {
    const s = tokyoWindow(rows, interval);
    const working = rows.find((b) => b.time === s?.to)?.complete === false;
    return s?.count
      ? {
          title: "Tokyo daytime range",
          body:
            s.count +
            " visible candles fall fully inside 09:00–18:00 in Tokyo.",
          facts: [
            ["High", number(s.high)],
            ["Low", number(s.low)],
            [
              working ? "Open to last price" : "Open to close",
              number(s.changePercent) + "%",
            ],
          ],
          note:
            stamp(s.from) +
            " – " +
            stamp(s.to) +
            " · " +
            zone +
            (working ? ". The last candle is forming." : ""),
          evidence: {
            title: "How the Tokyo range was read",
            body: "Use candles from the latest visible Tokyo daytime window whose full interval lies between 09:00 and 18:00 in Tokyo.",
            facts: [
              ["First observation", stamp(s.from) + " · " + zone],
              ["Last observation", stamp(s.to) + " · " + zone],
              ["Candle count", String(s.count)],
              ["Price change", number(s.changePercent) + "%"],
            ],
            note: working ? "The last candle is still forming." : "",
          },
        }
      : {
          title: "This view has no Tokyo session candles",
          body: "Select an intraday chart and a window covering 09:00–18:00 Tokyo time.",
        };
  }
  if (asksAboutSession) {
    return sessionAnswer(question, { instant, zone }, now);
  }
  const datedCandle = date && /\b(?:bar|candle) (?:on|for|dated)\b/i.test(question);
  if ((datedCandle || /\bohlc\b|\b(?:this|selected|pinned|pointed.at|current) (?:candle|bar)\b|\b(?:my |the )?cursor\b|\b(?:here|at this point)\b/i.test(question)) &&
      !/\brange\b|\b(?:high|low) and (?:low|high)\b/i.test(question))
    return candleAnswer(scope, question);
  if (/latest price|price now|current price|last close/i.test(question)) {
    const last = rows.at(-1);
    return {
      title:
        (last.complete ? "Last visible close" : "Last visible price") +
        " · " +
        number(last.close),
      body: (scope.anchorTime == null ? "Candle time " : "Selected candle · ") + stamp(last.time) + ".",
      note: scope.currency ? "Price in " + scope.currency + "." : "",
      evidence: {
        title: "Which candle supplied this price",
        body: scope.anchorTime == null
          ? "The displayed value came from the newest candle in this pinned viewport."
          : "The displayed value came from the selected candle captured with this view.",
        facts: [
          ["Candle time", stamp(last.time)],
          [last.complete ? "Close" : "Last visible price", number(last.close)],
        ],
      },
    };
  }
  if (
    /price|range|summar|change|high|low|what happened|what.*happening|how.*move|trend\b/i.test(
      question,
    )
  )
    return rangeAnswer(scope);
  return {
    title: "What would you like to check?",
    body: "I can measure a move, check for a pattern, read your indicators or compare timeframes.",
    action: "suggestions",
  };
}
