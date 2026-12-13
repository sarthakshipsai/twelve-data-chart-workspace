const noRevision = -1;

export function lowerBound(rows, time) {
  let left = 0,
    right = rows.length;
  while (left < right) {
    const middle = (left + right) >>> 1;
    if (rows[middle].time < time) left = middle + 1;
    else right = middle;
  }
  return left;
}

function candle(input) {
  if (!input) return null;
  const { time, open, high, low, close } = input;
  if (
    !Number.isSafeInteger(time) ||
    !Number.isFinite(open) || !Number.isFinite(high) ||
    !Number.isFinite(low) || !Number.isFinite(close) ||
    high < Math.max(open, close) ||
    low > Math.min(open, close)
  )
    return null;
  // Keep scalar study readings alongside OHLC without sharing mutable inputs.
  const row = {};
  for (const key of Object.keys(input)) {
    const value = input[key];
    if (
      value === null ||
      typeof value === "boolean" ||
      typeof value === "string" ||
      Number.isFinite(value)
    ) {
      if (key === "__proto__")
        Object.defineProperty(row, key, { value, enumerable: true });
      else row[key] = value;
    }
  }
  row.time = time;
  row.open = open;
  row.high = high;
  row.low = low;
  row.close = close;
  return Object.freeze(row);
}

function sameCandle(a, b) {
  if (!a || !b) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && a[key] === b[key])
  );
}

function revisionOf(revision) {
  if (revision === undefined) return noRevision;
  if (!Number.isSafeInteger(revision) || revision < 0)
    throw new RangeError("Chart revisions must be non-negative integers.");
  return revision;
}

function compareTick(a, b) {
  if (a.time !== b.time) return a.time - b.time;
  if (a.sequence !== undefined && b.sequence !== undefined)
    return a.sequence - b.sequence;
  return 0;
}

export function createSeries({
  maxBars,
  maxTickIds,
  bucketStart,
  intervalSeconds,
}) {
  const revisions = new Map(),
    candleTicks = new Map(),
    seenTicks = new Set();
  let rows = [],
    historyRevision = noRevision,
    newestRevision = noRevision;
  let watermark = -Infinity,
    inclusiveWatermark = false;

  function trim() {
    const count = rows.length - maxBars;
    if (count <= 0) return;
    for (const bar of rows.splice(0, count)) {
      revisions.delete(bar.time);
      candleTicks.delete(bar.time);
    }
  }

  function setHistory(
    history,
    { revision, resetRevision = false, confirmedThrough } = {},
  ) {
    const version = revisionOf(revision);
    if (version !== noRevision && version < newestRevision && !resetRevision)
      return false;
    let next = [];
    let ordered = true;
    for (const input of history) {
      const row = candle(input);
      if (!row) continue;
      const previous = next[next.length - 1];
      if (previous?.time === row.time) next[next.length - 1] = row;
      else {
        if (previous && previous.time > row.time) ordered = false;
        next.push(row);
      }
    }
    // Chronological snapshots already have the order the viewport needs.
    if (!ordered) {
      const byTime = new Map();
      for (const row of next) byTime.set(row.time, row);
      next = [...byTime.values()].sort((a, b) => a.time - b.time);
    }
    if (next.length > maxBars) next = next.slice(-maxBars);
    const changed =
      next.length !== rows.length ||
      next.some((row, index) => !sameCandle(row, rows[index]));
    // A full authoritative snapshot also starts the stream watermark and deduplication window.
    revisions.clear();
    candleTicks.clear();
    seenTicks.clear();
    historyRevision = newestRevision = version;
    watermark = Number.isFinite(confirmedThrough)
      ? confirmedThrough
      : (next.at(-1)?.time ?? -Infinity);
    inclusiveWatermark = Number.isFinite(confirmedThrough);
    if (changed) rows = next;
    return changed;
  }

  function updateBars(updates, { revision, confirmedThrough } = {}) {
    const version = revisionOf(revision);
    if (version !== noRevision && version < historyRevision) return false;
    let changed = false;
    for (const input of updates) {
      const row = candle(input);
      if (!row || (rows.length === maxBars && row.time < rows[0].time))
        continue;
      const index = lowerBound(rows, row.time);
      const before = rows[index]?.time === row.time ? rows[index] : undefined;
      const previous =
        revisions.get(row.time) ?? (before ? historyRevision : noRevision);
      if (version !== noRevision && version <= previous) continue;
      if (version !== noRevision) {
        revisions.set(row.time, version);
        newestRevision = Math.max(newestRevision, version);
      }
      if (sameCandle(row, before)) continue;
      if (before) rows[index] = row;
      else rows.splice(index, 0, row);
      candleTicks.delete(row.time);
      changed = true;
      trim();
    }
    if (Number.isFinite(confirmedThrough) && confirmedThrough >= watermark) {
      watermark = confirmedThrough;
      inclusiveWatermark = true;
    }
    return changed;
  }

  function pushTick(input) {
    if (
      !input ||
      !Number.isFinite(input.time) ||
      !Number.isFinite(input.price) ||
      input.time < watermark ||
      (inclusiveWatermark && input.time === watermark)
    )
      return false;
    const { time, price } = input;
    const sequence = Number.isSafeInteger(input.sequence)
      ? input.sequence
      : undefined;
    const start = bucketStart(time, intervalSeconds);
    if (
      !Number.isSafeInteger(start) ||
      start > time ||
      (rows.length === maxBars && start < rows[0].time)
    )
      return false;
    const index = lowerBound(rows, start);
    const before = rows[index]?.time === start ? rows[index] : undefined;
    const previousTicks = candleTicks.get(start);
    if (before?.complete === true && !previousTicks) return false;
    const key =
      typeof input.id === "string" || Number.isSafeInteger(input.id)
        ? JSON.stringify(["id", input.id])
        : JSON.stringify([time, sequence, price]);
    if (seenTicks.has(key)) return false;
    seenTicks.add(key);
    if (seenTicks.size > maxTickIds)
      seenTicks.delete(seenTicks.values().next().value);

    const tick = { time, sequence, price };
    const first =
      !previousTicks || compareTick(tick, previousTicks.first) < 0
        ? tick
        : previousTicks.first;
    const last =
      !previousTicks || compareTick(tick, previousTicks.last) >= 0
        ? tick
        : previousTicks.last;
    // An authoritative candle already has an open. Only raw-tick buckets derive it from the tape.
    const fixedOpen = previousTicks ? previousTicks.fixedOpen : before?.open;
    candleTicks.set(start, { first, last, fixedOpen });
    const row = Object.freeze({
      ...before,
      time: start,
      open: fixedOpen ?? first.price,
      high: Math.max(before?.high ?? price, price),
      low: Math.min(before?.low ?? price, price),
      close: last.price,
      complete:
        before?.complete ?? index < rows.length - Number(Boolean(before)),
    });
    if (sameCandle(row, before)) return false;

    if (before) rows[index] = row;
    else {
      if (
        index === rows.length &&
        index > 0 &&
        rows[index - 1].complete === false
      )
        rows[index - 1] = Object.freeze({ ...rows[index - 1], complete: true });
      rows.splice(index, 0, row);
      trim();
    }
    return true;
  }

  return {
    get rows() {
      return rows;
    },
    setHistory,
    updateBars,
    pushTick,
  };
}
