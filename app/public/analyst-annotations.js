import { formation } from "./chart-tools.js";
import { breakoutReading, volumeReading } from "./analyst-breakouts.js";
import { candleStatus } from "./candle-shape.js";
import { chartNote } from "./chart-notes.js";

const breakoutKinds = ["breakout", "failed-breakout", "volume-breakout", "volume-failed-breakout"];
export const annotationKinds = [
  "candle", "range", "levels", "support", "resistance", "pattern", "triangle", "channel",
  ...breakoutKinds, "break-scan", "volume", "volume-peak", "note",
];

export const number = (value) => {
  if (!Number.isFinite(value)) return "Unavailable";
  if (value !== 0 && Math.abs(value) < 1e-8) return value.toExponential(4);
  return value.toLocaleString("en-US", {
    maximumFractionDigits: Math.abs(value) < 1 ? 8 : 4,
  });
};

export const recordedNumber = (value) => {
  if (!Number.isFinite(value)) return "Unavailable";
  if (value !== 0 && Math.abs(value) < 1e-8) return String(value);
  return value.toLocaleString("en-US", { maximumSignificantDigits: 21 });
};

export function requestedDate(question) {
  const dates = [...question.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)].map(([date]) => date);
  if (!dates.length) {
    const otherFormat = /\b\d{1,4}[/-]\d{1,2}[/-]\d{1,4}\b|\b(?:today|yesterday|last (?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b|\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.? \d{1,2}\b/i.test(question);
    return otherFormat ? "" : null;
  }
  const candidate = new Date(dates[0] + "T00:00:00Z");
  return dates.length === 1 && Number.isFinite(candidate.getTime()) && candidate.toISOString().slice(0, 10) === dates[0]
    ? dates[0]
    : "";
}

function dateMatch({ date, timezone = "UTC", interval = 1 }) {
  if (!date) return () => true;
  const formatter = new Intl.DateTimeFormat("fr-CA", {
    timeZone: interval >= 1440 ? "UTC" : timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return (time) => formatter.format(time * 1000) === date;
}

export function dateCandle(rows, options) {
  const matches = dateMatch(options);
  return rows.findLast((row) => matches(row.time));
}

export function candlesThrough(rows, anchorTime) {
  if (anchorTime == null || rows.at(-1)?.time === anchorTime) return rows;
  const index = rows.findIndex((row) => row.time === anchorTime);
  return index < 0 ? [] : rows.slice(0, index + 1);
}

export function priceExtremes(rows) {
  return {
    high: rows.reduce((a, b) => (a.high >= b.high ? a : b)),
    low: rows.reduce((a, b) => (a.low <= b.low ? a : b)),
  };
}

function median(rows) {
  const middle = Math.floor(rows.length / 2);
  return rows.length % 2 ? rows[middle] : (rows[middle - 1] + rows[middle]) / 2;
}

function levelsFor(rows, kind) {
  const last = rows.at(-1);
  const closed = rows.filter((row) => row.complete === true);
  if (closed.length < 9) return [];
  const widths = closed.map((row) => row.high - row.low).sort((a, b) => a - b);
  const tolerance = median(widths) * 0.35;
  const levels = [];

  for (const [field, label, direction] of [
    ["low", "Support", -1],
    ["high", "Resistance", 1],
  ]) {
    if (kind !== "levels" && kind !== label.toLowerCase()) continue;
    const pivots = [];
    for (let i = 2; i < closed.length - 2; i++) {
      const row = closed[i];
      const price = row[field];
      if (
        (price - last.close) * direction > 0 &&
        (price - closed[i - 1][field]) * direction > 0 &&
        [-2, 1, 2].every((offset) =>
          (price - closed[i + offset][field]) * direction >= 0,
        )
      )
        pivots.push({ time: row.time, price });
    }
    pivots.sort((a, b) => direction * (a.price - b.price) || a.time - b.time);
    const index = pivots.findIndex(
      (point, i) => pivots[i + 1] && Math.abs(point.price - pivots[i + 1].price) <= tolerance,
    );
    if (index < 0) continue;
    const level = pivots[index];
    const touches = [];
    for (let i = index; i < pivots.length; i++) {
      if (Math.abs(pivots[i].price - level.price) > tolerance) break;
      touches.push(pivots[i]);
    }
    touches.sort((a, b) => a.time - b.time);
    levels.push({ ...level, label, from: touches[0].time, to: last.time, touches });
  }
  return levels;
}

export function chartAnnotation(kind, sourceRows, anchorTime = null, options = {}) {
  let rows = candlesThrough(sourceRows, anchorTime);
  if (options.date) {
    const dated = dateCandle(rows, options);
    if (!dated) return null;
    rows = candlesThrough(rows, dated.time);
  }
  if (!rows.length) return null;
  if (kind === "note") return chartNote(options.note, rows, anchorTime);
  const last = rows.at(-1);
  const at = (bar, title, detail) => ({ time: bar.time, price: bar.close, title, detail });
  const onDate = dateMatch(options);
  if (breakoutKinds.includes(kind)) {
    const event = breakoutReading(rows, kind, onDate);
    const failed = kind.includes("failed");
    const required = kind.startsWith("volume-");
    const title = event?.bounds ? "Two-sided sweep" : event
      ? event.label + (failed ? " failed breakout" : required ? " high-volume breakout" : " breakout")
      : "No confirmed " + (required ? "high-volume " : "") + (failed ? "failed break" : "breakout");
    const priceEvent = !event && required
      ? breakoutReading(rows, failed ? "failed-breakout" : "breakout", onDate)
      : null;
    const plotted = event || priceEvent;
    if (!plotted) return { kind, title };
    const { confirmation, ratio } = plotted;
    const detail = ratio != null ? ratio.toLocaleString("en-US", { maximumFractionDigits: 2 }) + "× prior volume" : "Volume comparison unavailable";
    const calloutTitle = priceEvent
      ? (priceEvent.bounds ? "Two-sided sweep" : "Price break") + " · " + (ratio == null ? "volume unconfirmed" : "below volume cutoff")
      : title;
    return {
      kind,
      title,
      event,
      priceEvent,
      levels: (plotted.bounds ?? [plotted]).map(({ pivot, level, label }) => ({
        time: pivot.time,
        price: level,
        label: label === "Upside" ? "Prior high" : "Prior low",
        from: pivot.time,
        to: confirmation.time,
      })),
      callout: {
        ...at(confirmation, calloutTitle, detail),
        ...(confirmation === plotted.bar ? {} : { originTime: plotted.bar.time }),
      },
    };
  }
  if (kind === "volume" || kind === "volume-peak") {
    const volume = volumeReading(rows, kind, onDate);
    const title = volume?.volume == null ? "Reported volume unavailable"
      : kind === "volume-peak" ? "Highest reported volume"
        : volume.bar.complete ? "Reported volume" : "Volume so far";
    const detail = volume?.volume == null ? undefined : number(volume.volume) +
      (volume.ratio == null ? "" : " · " + number(volume.ratio) + "× prior average");
    const callout = volume?.volume == null ? null : at(volume.bar, title, detail);
    return { kind, volume, title, callout };
  }
  if (["levels", "support", "resistance"].includes(kind)) {
    const levels = levelsFor(rows, kind);
    const callout = levels.length
      ? at(last, levels.map((level) => level.label).join(" and "), levels.map((level) => number(level.price)).join(" · "))
      : null;
    return { kind, levels, callout };
  }
  if (["pattern", "triangle", "channel"].includes(kind)) {
    const pattern = formation(rows);
    if (kind !== "pattern" && pattern.name && !pattern.name.toLowerCase().endsWith(kind)) {
      pattern.reason = "The swing boundaries fit a " + pattern.name.toLowerCase() + ".";
      pattern.name = pattern.boundaries = null;
    }
    if (pattern.boundaries)
      pattern.sampleTimes = rows.filter((row) => row.complete).map((row) => row.time);
    const callout = pattern.name
      ? at(last, "Possible " + pattern.name.toLowerCase(), pattern.count + " closed candles checked")
      : null;
    return { kind, pattern, callout };
  }
  if (kind === "range" || (kind === "candle" && anchorTime != null)) {
    const first = rows[0];
    const { high, low } = kind === "candle"
      ? { high: last, low: last }
      : priceExtremes(rows);
    const span = kind === "range" && anchorTime != null && first !== last
      ? { from: first.time, to: last.time }
      : {};
    return {
      kind,
      levels: [
        { ...span, time: high.time, price: high.high, label: "High" },
        { ...span, time: low.time, price: low.low, label: "Low" },
      ],
      callout: kind === "candle"
        ? at(last, last.complete === true ? "Selected candle" : candleStatus(last) + " candle",
          "Open " + number(last.open) + " · " + (last.complete === true ? "Close " : "Last price ") + number(last.close))
        : at(last, "Observed price range", number(low.low) + " – " + number(high.high)),
    };
  }
  return null;
}
