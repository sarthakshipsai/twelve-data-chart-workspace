import { intervals } from "./chart-tools.js";

const numbers = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, eight: 8,
  seven: 7, fifteen: 15, "twenty four": 24, thirty: 30, "forty five": 45, sixty: 60,
};
const amount = "\\d+(?:\\.\\d+)?|(?:forty[ -]five|twenty[ -]four|fifteen|thirty|sixty|one|two|three|four|five|seven|eight|an?)(?=[\\s-])";
const unit = "months?|mos?|weeks?|wks?|days?|hours?|hrs?|minutes?|mins?|[wdhm]";
export const analystTimeframe = new RegExp("\\b(?:(" + amount + ")[\\s-]*(" + unit + ")|(daily|weekly|monthly|hourly))\\b", "gi");

export function timeframeMinutes([, count, unit, frequency]) {
  if (!count) return { daily: 1440, weekly: 10080, monthly: 43200, hourly: 60 }[frequency.toLowerCase()];
  const marker = unit.toLowerCase();
  const minutes = unit === "M" || /^mo/.test(marker) ? 43200 : { w: 10080, d: 1440, h: 60, m: 1 }[marker[0]];
  const value = numbers[count.toLowerCase().replaceAll("-", " ")] ?? Number(count);
  return value * minutes;
}

export function chartTimeframes(text) {
  return [...new Set([...text.matchAll(analystTimeframe)].filter((match) => {
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    // A rolling duration such as “last 15 minutes” is not a chart interval.
    const duration = /\b(?:last|past|next|first|within|over|during|every|look back|up to|for the)\s+(?:the\s+)?$/i.test(before);
    return !duration || /^\s+(?:chart|interval|time[ -]?frame|candles?|bars?)\b/i.test(after);
  }).map(timeframeMinutes))];
}

export const comparesTimeframes = (text) => /\b(?:compar(?:e|ing|ison)|align(?:ment)?|against which|timeframes? agree)\b/i.test(text);
const dated = /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,4}\/\d{1,2}\/\d{1,4}\b|\b(?:today|yesterday|last (?:week|month))\b|\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.? \d{1,2}\b/i;

export function patternIntervals(question, namedPattern, current, daily = false) {
  const broad = /\b(?:all|every|any|multiple|different|available|supported|which)\s+(?:of the\s+)?(?:chart\s+)?(?:time[ -]?frames?|intervals?)\b|\bacross\s+(?:the\s+)?(?:time[ -]?frames?|intervals?)\b/i.test(question);
  const targets = chartTimeframes(question);
  if (!namedPattern && !/\b(?:patterns?|formations?|candlestick(?:s| shapes?)?)\b/i.test(question) &&
      !(broad && /\b(?:scan|search|check|find|analy[sz]e|look)\b/i.test(question))) return null;
  if (comparesTimeframes(question) || (!broad && !targets.length && !dated.test(question))) return null;
  if (/\bthis\s+(?:candle|bar)\b/i.test(question) && !broad) return null;
  const all = /\b(?:all|every)\s+(?:available\s+|supported\s+|chart\s+)?(?:time[ -]?frames?|intervals?)\b/i.test(question);
  const defaults = daily ? [1440, 10080, 43200] : [15, 60, 240, 1440];
  const selected = all ? Object.keys(intervals).map(Number).filter((n) => !daily || n >= 1440) : targets.length ? targets : broad ? defaults : [current];
  return { intervals: selected, broad: broad || selected.length > 1 };
}

const monthNames = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const secondsPerDay = 86400;
const nextDate = (date, days) => new Date((Date.parse(date + "T00:00:00Z") / 1000 + days * secondsPerDay) * 1000).toISOString().slice(0, 10);

function zoneDate(time, format) {
  const parts = Object.fromEntries(format.formatToParts(time * 1000).map(({ type, value }) => [type, value]));
  return parts.year + "-" + parts.month + "-" + parts.day;
}

function zoneMidnight(date, format) {
  const nominal = Date.parse(date + "T00:00:00Z") / 1000;
  let left = nominal - secondsPerDay, right = nominal + secondsPerDay;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (zoneDate(middle, format) < date) left = middle + 1;
    else right = middle;
  }
  return left;
}

export function patternScanDates(question, timezone = "UTC", now = Math.floor(Date.now() / 1000), utcLabels = false) {
  if (!dated.test(question)) return null;
  const format = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" });
  const iso = /\b\d{4}-\d{2}-\d{2}\b|\b([A-Za-z]{3,9})\.? (\d{1,2}),? (\d{4})\b/g;
  const dates = [...question.matchAll(iso)].flatMap(([date, month, day, year]) => {
    if (!month) return [date];
    const index = monthNames.indexOf(month.slice(0, 3).toLowerCase());
    return index === -1 ? [] : [year + "-" + String(index + 1).padStart(2, "0") + "-" + day.padStart(2, "0")];
  });
  if (!dates.length && /\b(?:today|yesterday)\b/i.test(question))
    dates.push(nextDate(zoneDate(now, format), /\byesterday\b/i.test(question) ? -1 : 0));
  if (!dates.length || dates.length > 2 || dates.some((date) => {
    const parsed = new Date(date + "T00:00:00Z");
    return !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date;
  }) || (dates.length === 2 && dates[0] > dates[1]))
    return { error: "Enter one date or a chronological range in YYYY-MM-DD format." };
  const end = dates.at(-1);
  const before = dates.length === 1 && /\bbefore\b/i.test(question);
  const through = before || (dates.length === 1 && /\bas of\b|\b(?:through|until)\b/i.test(question));
  const start = through ? null : utcLabels ? Date.parse(dates[0] + "T00:00:00Z") / 1000 : zoneMidnight(dates[0], format);
  const candidateCutoff = zoneMidnight(before ? end : nextDate(end, 1), format);
  if (start != null && start >= now) return { error: "Choose a date with completed market history." };
  return { start, cutoff: Math.min(now, candidateCutoff), label: dates.join(" – "), through, before };
}

export function chartQuestionIntent(question, { allowPattern = true, namedPattern, currentInterval, daily } = {}) {
  const targets = chartTimeframes(question);
  const comparison = comparesTimeframes(question);
  const scan = allowPattern && patternIntervals(question, namedPattern, currentInterval, daily);
  const invalid = (scan?.intervals ?? targets).find((n) => !Object.hasOwn(intervals, n));
  const useAnchor = /\b(?:selected|pinned)\s+(?:candle|bar)\b/i.test(question);
  const primary = !comparison && !scan?.broad && !useAnchor && targets.length === 1 ? targets[0] : null;
  return { scan: scan || null, comparison, invalid, interval: primary };
}
