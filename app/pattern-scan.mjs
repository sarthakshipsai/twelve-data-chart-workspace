import { candleContextBars, candlePattern, candleSchedule, candleShape, isNamedCandleShape } from "./public/candle-shape.js";
import { formation } from "./public/chart-tools.js";
import { fault } from "./provider.mjs";

const candleNames = new Set([
  "doji", "four price doji", "dragonfly doji", "gravestone doji", "long legged doji",
  "hammer", "hanging man", "shooting star", "inverted hammer", "high wave candle", "spinning top",
  "morning star", "morning doji star", "evening star", "evening doji star",
  "three white soldiers", "three black crows", "piercing line", "dark cloud cover", "inside bar", "outside bar",
  ...["engulfing", "harami", "harami cross", "marubozu", "opening marubozu", "closing marubozu"]
    .flatMap((name) => [name, "bullish " + name, "bearish " + name]),
]);
const formationNames = new Set([
  "triangle", "ascending triangle", "descending triangle", "symmetrical triangle",
  "channel", "horizontal channel", "rising parallel channel", "falling parallel channel",
]);
const aliases = new Map([
  ["graveyard", "gravestone doji"], ["graveyard doji", "gravestone doji"], ["gravestone", "gravestone doji"],
  ["dragonfly", "dragonfly doji"], ["high wave", "high wave candle"],
  ["inside bars", "inside bar"], ["outside bars", "outside bar"],
  ["rising channel", "rising parallel channel"], ["falling channel", "falling parallel channel"],
  ["parallel channel", "channel"], ["symmetrical", "symmetrical triangle"],
]);
const generic = new Set(["inside-bar", "outside-bar"]);
const descriptive = new Set(["marubozu", "opening-marubozu", "closing-marubozu", "doji", "four-price-doji", "spinning-top"]);
const formationWidths = [16, 24, 40, 64, 80];

const normalizeName = (value) => value.toLowerCase().trim().replace(/[\s-]+/g, " ");

export function scanPatternName(value) {
  if (value == null) return null;
  const name = typeof value === "string" ? normalizeName(value) : "";
  const canonical = aliases.get(name) || name;
  if (!candleNames.has(canonical) && !formationNames.has(canonical))
    throw fault(400, "Choose a supported candlestick pattern, triangle or price channel.");
  return canonical;
}

export function patternContext(name) {
  return !name || formationNames.has(name) ? formationWidths.at(-1) - 1 : candleContextBars;
}

function matchName(candidate, name) {
  if (!name) return true;
  const label = normalizeName(candidate.name);
  return label === name || normalizeName(candidate.id) === name || candidate.kind === name ||
    (name === "doji" && label.endsWith(" doji"));
}

function candleEvidence(row) {
  const { time, open, high, low, close } = row;
  const range = high - low;
  return {
    time, open, high, low, close, range,
    bodyFraction: range ? Math.abs(close - open) / range : 0,
    upperWickFraction: range ? (high - Math.max(open, close)) / range : 0,
    lowerWickFraction: range ? (Math.min(open, close) - low) / range : 0,
  };
}

function candlestick(shape, rows, index) {
  const candles = rows.slice(index + 1 - (shape.bars || 1), index + 1).map(candleEvidence);
  return {
    id: shape.id, name: shape.name, meaning: shape.meaning, tone: shape.tone, kind: "candlestick",
    from: candles[0].time, to: candles.at(-1).time, geometry: { candles },
  };
}

function priority(match) {
  if (generic.has(match.id)) return 0;
  if (descriptive.has(match.id)) return 1;
  if (match.kind !== "candlestick") return 2;
  return match.geometry.candles.length + 2;
}

function stronger(candidate, best) {
  return !best || priority(candidate) > priority(best) ||
    (priority(candidate) === priority(best) && candidate.to > best.to);
}

export function scanClosedPatterns(rows, interval, instrument, lookback, name, start = -Infinity) {
  let first = Math.max(0, rows.length - lookback);
  while (first < rows.length && rows[first].time < start) first++;
  const schedule = candleSchedule(instrument);
  const testCandles = !name || candleNames.has(name);
  const testFormations = !name || formationNames.has(name);
  let latest = null, recent = null, strongest = null;
  for (let index = first; index < rows.length; index++) {
    let atCandle = null;
    if (testCandles) {
      const sequence = candlePattern(rows, index, interval, schedule);
      const shape = candleShape(rows, index, false, interval, schedule);
      for (const candidate of [sequence, isNamedCandleShape(shape) ? shape : null]) {
        if (!candidate) continue;
        const match = candlestick(candidate, rows, index);
        if (matchName(match, name) && stronger(match, atCandle)) atCandle = match;
      }
    }
    if (testFormations && (!atCandle || priority(atCandle) < 2)) {
      for (const width of formationWidths) {
        if (index + 1 < width) break;
        const fit = formation(rows.slice(index + 1 - width, index + 1));
        if (!fit.name) continue;
        const id = normalizeName(fit.name).replaceAll(" ", "-");
        const kind = id.endsWith("triangle") ? "triangle" : "channel";
        const match = {
          id, name: fit.name, meaning: fit.reason, kind, from: fit.from, to: fit.to,
          candidate: true, geometry: { boundaries: fit.boundaries },
        };
        if (matchName(match, name)) {
          atCandle = match;
          break;
        }
      }
    }
    if (atCandle) {
      recent = atCandle;
      if (stronger(atCandle, strongest)) strongest = atCandle;
    }
    if (index === rows.length - 1) latest = atCandle;
  }
  return { examined: rows.length - first, from: rows[first]?.time ?? null, to: first < rows.length ? rows.at(-1).time : null, latest, recent, strongest };
}
