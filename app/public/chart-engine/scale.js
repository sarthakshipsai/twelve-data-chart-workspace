import { lowerBound } from "./series.js";

export function isPriceRange(range) {
  if (!range || typeof range !== "object") return false;
  const { low, high } = range;
  return (
    Number.isFinite(low) &&
    Number.isFinite(high) &&
    low < high &&
    Number.isFinite(high - low)
  );
}

// The anchor is measured from the top of the plot. Larger factors magnify.
export function zoomPriceRange(range, factor, anchorFraction = 0.5) {
  if (
    !isPriceRange(range) ||
    !Number.isFinite(factor) ||
    factor <= 0 ||
    !Number.isFinite(anchorFraction)
  ) return null;
  const { low, high } = range;
  const span = high - low;
  const nextSpan = span / factor;
  if (!Number.isFinite(nextSpan) || nextSpan <= 0) return null;
  const anchor = Math.max(0, Math.min(1, anchorFraction));
  const adjustment = span - nextSpan;
  const next = {
    low: low + (1 - anchor) * adjustment,
    high: high - anchor * adjustment,
  };
  return isPriceRange(next) ? next : null;
}

// Moving down brings a higher price into the same position on the plot.
export function panPriceRange(range, fraction) {
  if (!isPriceRange(range) || !Number.isFinite(fraction)) return null;
  const { low, high } = range;
  const offset = (high - low) * fraction;
  const next = { low: low + offset, high: high + offset };
  return isPriceRange(next) ? next : null;
}

export function priceDomain(bars, priceValues = [], padding = 0.1) {
  if (!Number.isFinite(padding) || padding < 0)
    throw new RangeError("Invalid price padding.");
  let low = Infinity,
    high = -Infinity;
  for (const bar of bars) {
    low = Math.min(low, bar.low);
    high = Math.max(high, bar.high);
  }
  for (const price of priceValues) {
    if (!Number.isFinite(price)) continue;
    low = Math.min(low, price);
    high = Math.max(high, price);
  }
  if (low > high) return { low: 0, high: 1 };
  const pad = Math.max(
    (high - low) * padding,
    low === high ? Math.abs(high) * 0.00003 : 0,
    low === high ? 1e-12 : 0,
  );
  return { low: low - pad, high: high + pad };
}

export function elapsedBounds(firstTime, lastTime, intervalSeconds) {
  return {
    origin: firstTime - intervalSeconds / 2,
    span: lastTime - firstTime + intervalSeconds,
  };
}

export function chartFrame(
  bars,
  {
    left = 0,
    top = 0,
    width,
    height,
    priceValues,
    padding,
    priceRange = null,
    intervalSeconds = 60,
    timeMode = "ordinal",
  },
) {
  if (
    ![left, top, width, height].every(Number.isFinite) ||
    width <= 0 ||
    height <= 0
  )
    throw new RangeError("A chart needs a positive plot width and height.");
  if (priceRange !== null && !isPriceRange(priceRange))
    throw new RangeError("Invalid price range.");
  const from = bars[0]?.time ?? null;
  const to = bars.at(-1)?.time ?? null;
  const domain = priceRange === null
    ? priceDomain(bars, priceValues, padding)
    : { low: priceRange.low, high: priceRange.high };
  const priceSpan = domain.high - domain.low;
  const { origin, span } = elapsedBounds(from, to, intervalSeconds);
  const ordinal = timeMode === "ordinal";
  const step = ordinal
    ? width / Math.max(1, bars.length)
    : (width * intervalSeconds) / span;
  const elapsedX = (time) => left + ((time - origin) * width) / span;
  const xAt = (index) =>
    !bars[index]
      ? null
      : ordinal
        ? left + (index + 0.5) * step
        : elapsedX(bars[index].time);
  const containsX = (x) =>
    Number.isFinite(x) && x >= left && x <= left + width && bars.length > 0;
  const elapsedTimeAt = (x) =>
    !ordinal && containsX(x) ? origin + ((x - left) / width) * span : null;
  function indexAt(x) {
    if (!containsX(x)) return -1;
    if (ordinal)
      return Math.min(bars.length - 1, Math.floor((x - left) / step));
    const time = elapsedTimeAt(x);
    const right = lowerBound(bars, time);
    const before = right > 0 ? time - bars[right - 1].time : Infinity;
    const after = right < bars.length ? bars[right].time - time : Infinity;
    if (Math.min(before, after) > intervalSeconds / 2 + 1e-6) return -1;
    return before < after ? right - 1 : right;
  }
  function xForTime(time) {
    if (!Number.isFinite(time) || !bars.length || time < from || time > to)
      return null;
    if (!ordinal) return elapsedX(time);
    const index = lowerBound(bars, time);
    return bars[index]?.time === time ? xAt(index) : null;
  }
  return {
    bars,
    from,
    to,
    left,
    top,
    width,
    height,
    step,
    domain,
    timeMode,
    intervalSeconds,
    xAt,
    indexAt,
    xForTime,
    timeAt(x) {
      return bars[indexAt(x)]?.time ?? null;
    },
    elapsedTimeAt,
    yForPrice(price) {
      const difference = domain.high - price;
      const fraction = Number.isFinite(difference)
        ? difference / priceSpan
        : domain.high / priceSpan - price / priceSpan;
      return top + fraction * height;
    },
    priceAt(y) {
      const fraction = (y - top) / height;
      return fraction <= 0.5
        ? domain.high - fraction * priceSpan
        : domain.low + (1 - fraction) * priceSpan;
    },
  };
}
