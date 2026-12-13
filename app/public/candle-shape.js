import { cashWeekdayMarket } from "./market-sessions.js";

// A three-candle sequence can look back at five candles before its first bar.
export const candleContextBars = 7;
export const candleSchedule = (instrument) => cashWeekdayMarket(instrument) ? "weekdays" : undefined;
const trendBars = 5;
const dojiBody = 0.08;
const epsilon = 1e-12;
const atLeast = (value, limit) => value + epsilon >= limit;
const atMost = (value, limit) => value <= limit + epsilon;
const rawKeys = ["open", "high", "low", "close"];
const heikinKeys = ["haOpen", "haHigh", "haLow", "haClose"];

function geometry(row, keys = rawKeys) {
  if (row?.complete !== true || !keys.every((key) => Number.isFinite(row[key]))) return null;
  const [open, high, low, close] = keys.map((key) => row[key]);
  const bodyLow = Math.min(open, close), bodyHigh = Math.max(open, close);
  if (low > bodyLow || high < bodyHigh) return null;
  const range = high - low;
  if (!Number.isFinite(range)) return null;
  const size = bodyHigh - bodyLow;
  return {
    time: row.time, open, high, low, close, range, size, bodyLow, bodyHigh,
    body: range ? size / range : 0,
    upper: range ? (high - bodyHigh) / range : 0,
    lower: range ? (bodyLow - low) / range : 0,
    direction: Math.sign(close - open),
  };
}

function adjacent(a, b, interval, schedule) {
  if (!Number.isFinite(a?.time) || !Number.isFinite(b?.time)) return false;
  if (interval === 43200) {
    const date = new Date(a.time * 1000);
    return b.time === Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) / 1000;
  }
  if (interval === 1440 && schedule === "weekdays" && new Date(a.time * 1000).getUTCDay() === 5 &&
      b.time - a.time === 3 * 86400) return true;
  return Number.isFinite(interval) && interval > 0 && b.time - a.time === interval * 60;
}

function priorContext(rows, index, keys, interval, schedule) {
  if (index < trendBars) return { trend: 0, typicalRange: 0 };
  const prior = rows.slice(index - trendBars, index).map((bar) => geometry(bar, keys));
  if (prior.some((bar) => !bar) || (interval != null && prior.some((bar, i) =>
    !adjacent(bar, i + 1 < prior.length ? prior[i + 1] : rows[index], interval, schedule))))
    return { trend: 0, typicalRange: 0 };
  const net = prior.at(-1).close - prior[0].close;
  const widths = prior.map((bar) => bar.range).sort((a, b) => a - b);
  const typicalRange = widths[2];
  const travel = prior.slice(1).reduce((sum, bar, i) => sum + Math.abs(bar.close - prior[i].close), 0);
  const trend = travel > 0 && Math.abs(net) >= typicalRange && Math.abs(net) >= 0.65 * travel ? Math.sign(net) : 0;
  return { trend, typicalRange };
}

export function candleShape(rows, index, heikin = false, interval, schedule) {
  const keys = heikin ? heikinKeys : rawKeys;
  const candle = geometry(rows[index], keys);
  if (!candle) return null;
  const { range, body, upper, lower, direction } = candle;
  const up = direction > 0;
  function result(id, name, meaning, tone = "Neutral") {
    return { id, name, meaning, tone, body, upper, lower, up };
  }
  if (!range) return result("four-price-doji", "Four-price doji", "Open, high, low and close were all at one price.");
  if (atMost(body, dojiBody)) {
    if (atLeast(lower, 0.85) && atMost(upper, 0.07))
      return result("dragonfly-doji", "Dragonfly doji", "Price recovered from the low to near its opening level.");
    if (atLeast(upper, 0.85) && atMost(lower, 0.07))
      return result("gravestone-doji", "Gravestone doji", "Price retreated from the high to near its opening level.");
    if (atLeast(upper, 0.35) && atLeast(lower, 0.35))
      return result("long-legged-doji", "Long-legged doji", "Long wicks in both directions surround a nearly unchanged close.");
    return result("doji", "Doji", "Open and close were close together relative to the full range.");
  }
  const lowerTail = atLeast(lower, 2 * body) && atLeast(lower, 0.60) && atMost(upper, 0.10);
  const upperTail = atLeast(upper, 2 * body) && atLeast(upper, 0.60) && atMost(lower, 0.10);
  if (lowerTail || upperTail) {
    const { trend } = priorContext(rows, index, keys, interval, schedule);
    if (lowerTail && trend < 0)
      return result("hammer", "Hammer", "After a decline, price recovered from the low to near the top of the candle.", "Bullish context");
    if (lowerTail && trend > 0)
      return result("hanging-man", "Hanging man", "After a rise, price dipped well below the body and then recovered.", "Bearish context");
    if (upperTail && trend > 0)
      return result("shooting-star", "Shooting star", "After a rise, price pulled back from the high to near the bottom of the candle.", "Bearish context");
    if (upperTail && trend < 0)
      return result("inverted-hammer", "Inverted hammer", "After a decline, price rose well above the body and then pulled back.", "Bullish context");
    return lowerTail
      ? result("long-lower-wick", "Long lower wick", "Price traded well below the body and recovered most of the drop.")
      : result("long-upper-wick", "Long upper wick", "Price traded well above the body and gave back most of the rise.");
  }
  if (atMost(body, 0.30) && atLeast(upper, 0.25) && atLeast(lower, 0.25)) {
    if (atMost(body, 0.20) && atLeast(upper, 0.36) && atLeast(lower, 0.36)) {
      const { typicalRange } = priorContext(rows, index, keys, interval, schedule);
      if (typicalRange > 0 && range >= 1.5 * typicalRange)
        return result("high-wave", "High-wave candle", "Long wicks surround a small body in a wider range than the recent candles.");
    }
    return result("spinning-top", "Spinning top", "Wicks extended in both directions around a small body.");
  }
  if (!upper && !lower)
    return result("marubozu", up ? "Bullish marubozu" : "Bearish marubozu",
      up ? "The candle opened at its low and closed at its high." : "The candle opened at its high and closed at its low.",
      up ? "Buying pressure" : "Selling pressure");
  if (atLeast(body, 0.85)) {
    const pressure = up ? "Buying pressure" : "Selling pressure";
    if (!upper || !lower) {
      const openAtEdge = up ? !lower : !upper;
      return result(openAtEdge ? "opening-marubozu" : "closing-marubozu",
        (up ? "Bullish " : "Bearish ") + (openAtEdge ? "opening marubozu" : "closing marubozu"),
        (openAtEdge ? "The open" : "The close") + " was at the edge of a long body with one wick.", pressure);
    }
    return result("long-body", up ? "Long bullish body" : "Long bearish body",
      "The open-to-close move covered most of the candle’s range.", pressure);
  }
  return result("ordinary", up ? "Closed above open" : "Closed below open",
    "The move from open to close covered " + Math.round(body * 100) + "% of the candle’s range.", "");
}

const long = (bar) => atLeast(bar.body, 0.55);
const doji = (bar) => bar.range > 0 && atMost(bar.body, dojiBody);
const withinBody = (inner, outer) => inner.bodyLow > outer.bodyLow && inner.bodyHigh < outer.bodyHigh;
const midpoint = (bar) => bar.bodyLow + bar.size / 2;
const movedPast = (value, level, direction) => direction * (value - level) > 0;

function sequence(id, name, meaning, bars, direction = 0) {
  return {
    id, name, meaning, tone: direction > 0 ? "Bullish context" : direction < 0 ? "Bearish context" : "Neutral",
    bars: bars.length, from: bars[0].time, to: bars.at(-1).time,
  };
}

function threeBars(rows, index, interval, schedule, bars) {
  const [first, middle, last] = bars;
  const direction = -priorContext(rows, index - 2, rawKeys, interval, schedule).trend;
  if (!direction || bars.some((bar) => bar.range === 0)) return null;
  const bullish = direction > 0;
  const past = (value, level) => movedPast(value, level, direction);
  const starEdge = bullish ? middle.bodyHigh : middle.bodyLow;
  if (first.direction === -direction && long(first) && last.direction === direction && long(last) &&
      atMost(middle.size / first.size, 0.35) && past(first.close, starEdge) &&
      past(midpoint(first), last.open) && past(last.close, midpoint(first))) {
    const star = bullish ? "Morning" : "Evening";
    const starId = star.toLowerCase();
    const withDoji = doji(middle);
    return sequence(starId + (withDoji ? "-doji-star" : "-star"), star + (withDoji ? " doji star" : " star"),
      "After a " + (bullish ? "decline" : "rise") + ", a small middle body separated from the first body, then price closed past the first body’s midpoint in the other direction.", bars, direction);
  }
  if (bars.every((bar) => long(bar) && bar.direction === direction && atMost(bullish ? bar.upper : bar.lower, 0.20)) &&
      bars.slice(1).every((bar, i) => bar.open > bars[i].bodyLow && bar.open < bars[i].bodyHigh && past(bar.close, bars[i].close)))
    return sequence(bullish ? "three-white-soldiers" : "three-black-crows", bullish ? "Three white soldiers" : "Three black crows",
      "Three long bodies closed successively " + (bullish ? "higher after a decline" : "lower after a rise") + ", with each new open inside the preceding body.", bars, direction);
  return null;
}

function twoBars(rows, index, interval, schedule, bars) {
  const [first, last] = bars;
  if (!first.range || !last.range) return null;
  const direction = -priorContext(rows, index - 1, rawKeys, interval, schedule).trend;
  if (direction && first.direction === -direction && !doji(first)) {
    const bullish = direction > 0;
    const nameSide = bullish ? "Bullish " : "Bearish ";
    const past = (value, level) => movedPast(value, level, direction);
    const closesOtherWay = last.direction === direction && !doji(last);
    if (closesOtherWay && !past(last.open, first.close) && past(last.close, first.open))
      return sequence("engulfing", nameSide + "engulfing", "The second body covered the preceding opposite body and closed beyond its open after a " + (bullish ? "decline." : "rise."), bars, direction);
    if (long(first) && withinBody(last, first) && atMost(last.size / first.size, 0.50)) {
      const cross = doji(last);
      return sequence(cross ? "harami-cross" : "harami", nameSide + (cross ? "harami cross" : "harami"),
        (cross ? "The doji’s body" : "The smaller second body") + " stayed strictly inside the first long body after a " + (bullish ? "decline." : "rise."), bars, direction);
    }
    const gapEdge = bullish ? first.low : first.high;
    if (closesOtherWay && long(first) && long(last) && past(gapEdge, last.open) &&
        past(last.close, midpoint(first)) && past(first.open, last.close))
      return sequence(bullish ? "piercing-line" : "dark-cloud-cover", bullish ? "Piercing line" : "Dark cloud cover",
        "The second candle opened beyond the previous range, then closed past the midpoint of the previous body in the other direction.", bars, direction);
  }
  if (last.high < first.high && last.low > first.low)
    return sequence("inside-bar", "Inside bar", "The second candle’s entire high-to-low range stayed strictly within the first candle’s range.", bars);
  if (last.high > first.high && last.low < first.low)
    return sequence("outside-bar", "Outside bar", "The second candle traded above the previous high and below the previous low.", bars);
  return null;
}

// Patterns describe consecutive, confirmed market candles and end at the selected index.
// A missing interval or candle invalidates a sequence. A price gap can be part of it.
export function candlePattern(rows, index, interval, schedule) {
  const last = geometry(rows[index]), first = geometry(rows[index - 1]);
  if (!last || !first || !adjacent(first, last, interval, schedule)) return null;
  const third = geometry(rows[index - 2]);
  const pattern = third && adjacent(third, first, interval, schedule) ? threeBars(rows, index, interval, schedule, [third, first, last]) : null;
  return pattern || twoBars(rows, index, interval, schedule, [first, last]);
}

export function isNamedCandleShape(shape) {
  return Boolean(shape && !["ordinary", "long-body", "long-lower-wick", "long-upper-wick"].includes(shape.id));
}

export function candleStatus(bar) {
  return bar.complete === false ? "Forming" : bar.complete === true ? "Closed" : "Observed";
}
