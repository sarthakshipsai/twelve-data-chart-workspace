import { createSeries, lowerBound } from "./series.js";
import { chartFrame, elapsedBounds, isPriceRange } from "./scale.js";

const defaultBucket = (time, intervalSeconds) =>
  Math.floor(time / intervalSeconds) * intervalSeconds;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function positiveInteger(value, name) {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new RangeError(name + " must be a positive integer.");
}

function upperBound(rows, time) {
  const index = lowerBound(rows, time);
  return rows[index]?.time === time ? index + 1 : index;
}

// For a fixed count of observed bars, find the nearest screen position for the
// anchor time. Sliding right advances both time bounds. The fraction therefore
// crosses the target once, even when the window contains a long market closure.
function elapsedAnchorEnd(rows, count, time, fraction, interval, previousEnd) {
  function coordinate(end) {
    const { origin, span } = elapsedBounds(
      rows[end - count].time,
      rows[end - 1].time,
      interval,
    );
    return (time - origin) / span;
  }

  let low = count,
    high = rows.length + 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (coordinate(mid) > fraction) low = mid + 1;
    else high = mid;
  }
  const a = clamp(low - 1, count, rows.length);
  const b = clamp(low, count, rows.length);
  const atA = coordinate(a),
    atB = coordinate(b);
  const visibleA = atA >= 0 && atA <= 1,
    visibleB = atB >= 0 && atB <= 1;
  if (visibleA !== visibleB) return visibleA ? a : b;
  const errorA = Math.abs(fraction - atA),
    errorB = Math.abs(fraction - atB);
  if (Math.abs(errorA - errorB) < 1e-9)
    return Math.abs(a - previousEnd) < Math.abs(b - previousEnd) ? a : b;
  return errorA < errorB ? a : b;
}

export function createChartCore({
  maxBars = 5000,
  maxTickIds = 8192,
  visibleBars = 74,
  minVisibleBars = 4,
  key,
  intervalSeconds = 60,
  bucketStart = defaultBucket,
  timeMode = "ordinal",
} = {}) {
  positiveInteger(maxBars, "Maximum history bars");
  positiveInteger(maxTickIds, "Maximum recent tick IDs");
  positiveInteger(visibleBars, "Visible bars");
  positiveInteger(minVisibleBars, "Minimum visible bars");
  minVisibleBars = Math.min(minVisibleBars, maxBars);
  bucketStart ??= defaultBucket;

  const create = () =>
    createSeries({ maxBars, maxTickIds, intervalSeconds, bucketStart });
  function validateSeries(seconds, bucket, mode) {
    positiveInteger(seconds, "Interval in seconds");
    if (typeof bucket !== "function")
      throw new TypeError("Bucket start must be a function.");
    if (mode !== "ordinal" && mode !== "elapsed")
      throw new RangeError("Time mode must be ordinal or elapsed.");
  }
  validateSeries(intervalSeconds, bucketStart, timeMode);
  let series = create(),
    limit = clamp(visibleBars, 1, maxBars),
    follow = true,
    left = null,
    right = null;
  let priceRange = null;

  function edges() {
    const rows = series.rows;
    const after =
      follow || right == null ? rows.length : upperBound(rows, right);
    if (left != null && rows[0]?.time <= left) {
      const start = lowerBound(rows, left);
      if (start < after) return { start, end: after };
    }
    const end = clamp(after, Math.min(rows.length, limit), rows.length);
    return { start: Math.max(0, end - limit), end };
  }
  function getViewport() {
    const rows = series.rows,
      { start, end } = edges();
    return {
      key,
      intervalSeconds,
      timeMode,
      limit,
      follow,
      total: rows.length,
      from: rows[start]?.time ?? null,
      to: rows[end - 1]?.time ?? null,
      bars: end - start,
      startIndex: start,
      endIndex: end,
    };
  }
  function getVisibleBars() {
    const { start, end } = edges();
    return series.rows.slice(start, end);
  }

  function setSeries(options = {}) {
    const {
      key: nextKey = key,
      intervalSeconds: seconds = intervalSeconds,
      timeMode: mode = timeMode,
      bucketStart: requestedBucket = bucketStart,
      preserveViewport = nextKey === key,
    } = options;
    const bucket = requestedBucket ?? defaultBucket;
    validateSeries(seconds, bucket, mode);
    if (
      nextKey === key &&
      seconds === intervalSeconds &&
      bucket === bucketStart
    ) {
      if (mode === timeMode) return false;
      timeMode = mode;
      return true;
    }
    if (preserveViewport) {
      if (!follow && left == null) right = getViewport().to ?? right;
      if (seconds !== intervalSeconds)
        limit = clamp(
          Math.round((limit * intervalSeconds) / seconds),
          minVisibleBars,
          maxBars,
        );
    } else {
      limit = clamp(visibleBars, 1, maxBars);
      left = null;
      right = null;
      follow = true;
    }
    if (nextKey !== key || seconds !== intervalSeconds) priceRange = null;
    key = nextKey;
    intervalSeconds = seconds;
    timeMode = mode;
    bucketStart = bucket;
    series = create();
    return true;
  }
  function setPriceRange(range) {
    if (range !== null && !isPriceRange(range))
      throw new RangeError("Invalid price range.");
    if (range?.low === priceRange?.low && range?.high === priceRange?.high)
      return false;
    priceRange = range === null ? null : { low: range.low, high: range.high };
    return true;
  }
  function setViewport({ from, to, bars, follow: track } = {}) {
    if (
      (from != null && !Number.isFinite(from)) ||
      (to != null && !Number.isFinite(to)) ||
      (from != null && to != null && from > to)
    )
      throw new RangeError("Invalid chart range.");
    if (bars != null) positiveInteger(bars, "Visible bars");
    const current = getViewport(),
      rows = series.rows;
    const endTime = to ?? current.to;
    let desired = bars ?? limit;
    if (from != null && rows.length && bars == null)
      desired = Math.max(1, upperBound(rows, endTime) - lowerBound(rows, from));
    limit = clamp(desired, 1, maxBars);
    follow = track ?? (from == null && to == null ? follow : false);
    // Explicit timestamp ranges carry both endpoints across corrections and
    // backfilled gaps. Count-based gestures continue to anchor the right edge.
    left = !follow && from != null && to != null && bars == null ? from : null;
    right = follow ? null : endTime;
    const after = getViewport();
    return (
      current.from !== after.from ||
      current.to !== after.to ||
      current.limit !== after.limit ||
      current.follow !== after.follow
    );
  }
  function viewAt(end, followAtEnd = true) {
    const rows = series.rows;
    const last = clamp(end, Math.min(limit, rows.length), rows.length);
    follow = followAtEnd && last === rows.length;
    left = null;
    right = follow ? null : rows[last - 1].time;
  }
  function pan(deltaBars) {
    if (!Number.isFinite(deltaBars) || !series.rows.length) return false;
    const delta = Math.round(deltaBars);
    if (!delta) return false;
    const before = edges(),
      oldFollow = follow;
    if (left != null) limit = before.end - before.start;
    viewAt(before.end + delta);
    const after = edges();
    return (
      before.start !== after.start ||
      before.end !== after.end ||
      oldFollow !== follow
    );
  }
  function panBetween(fromFraction, toFraction, anchorTime) {
    if (
      ![fromFraction, toFraction].every(Number.isFinite) ||
      (anchorTime != null && !Number.isFinite(anchorTime))
    )
      throw new RangeError("Invalid chart pan.");
    const { start, end } = edges(),
      rows = series.rows;
    const from = clamp(fromFraction, 0, 1),
      to = clamp(toFraction, 0, 1);
    if (!rows.length || from === to) return false;
    const count = end - start;
    if (timeMode !== "elapsed") return pan((from - to) * count);
    const { origin, span } = elapsedBounds(
      rows[start].time,
      rows[end - 1].time,
      intervalSeconds,
    );
    const after = elapsedAnchorEnd(
      rows,
      count,
      anchorTime ?? origin + span * from,
      to,
      intervalSeconds,
      end,
    );
    if (after === end) return false;
    if (left != null) limit = count;
    viewAt(after);
    return true;
  }

  function zoom(factor, anchorFraction = 1, anchorTime) {
    if (
      !Number.isFinite(factor) ||
      factor <= 0 ||
      !Number.isFinite(anchorFraction) ||
      (anchorTime != null && !Number.isFinite(anchorTime))
    )
      throw new RangeError("Invalid chart zoom.");
    const { start, end } = edges(),
      total = series.rows.length;
    if (!total || factor === 1) return false;
    const previous = limit,
      shown = end - start;
    const next = clamp(
      Math.round(shown * factor),
      Math.min(total, minVisibleBars),
      total,
    );
    if (next === shown) return false;
    const anchor = clamp(anchorFraction, 0, 1);
    let after = Math.round(end + (next - shown) * (1 - anchor));
    if (timeMode === "elapsed") {
      const rows = series.rows;
      const { origin, span } = elapsedBounds(
        rows[start].time,
        rows[end - 1].time,
        intervalSeconds,
      );
      after = elapsedAnchorEnd(
        rows,
        next,
        anchorTime ?? origin + span * anchor,
        anchor,
        intervalSeconds,
        end,
      );
    }
    limit = next;
    viewAt(after, follow);
    return previous !== limit || end !== edges().end;
  }
  function latest() {
    const changed = !follow;
    follow = true;
    left = null;
    right = null;
    return changed;
  }

  return {
    setSeries,
    setHistory: (history, options) => series.setHistory(history, options),
    updateBars: (updates, options) => series.updateBars(updates, options),
    pushTick: (tick) => series.pushTick(tick),
    getBars: () => series.rows.slice(),
    getVisibleBars,
    setViewport,
    getViewport,
    setPriceRange,
    getPriceRange: () => priceRange && { ...priceRange },
    pan,
    panBetween,
    zoom,
    latest,
    getFrame: (options) =>
      chartFrame(getVisibleBars(), {
        ...options,
        intervalSeconds,
        timeMode,
        priceRange,
      }),
  };
}
