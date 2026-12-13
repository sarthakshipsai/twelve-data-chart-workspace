export const historyLimit = 5000;
export const minuteOf = (time) => Math.floor(time / 60) * 60;

const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

export function providerNumber(value) {
  if (typeof value === "string") {
    const input = value.trim();
    if (!decimal.test(input)) return NaN;
    value = Number(input);
  }
  return Number.isFinite(value) ? value : NaN;
}

export function indexAtOrAfter(rows, time) {
  let left = 0;
  let right = rows.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (rows[mid].time < time) left = mid + 1;
    else right = mid;
  }
  return left;
}

function sameBar(a, b) {
  return (
    a.time === b.time &&
    a.open === b.open &&
    a.high === b.high &&
    a.low === b.low &&
    a.close === b.close &&
    a.complete === b.complete &&
    a.volume === b.volume
  );
}

// Price events carry no trade identifier. Repeated timestamp/price pairs are
// ambiguous even when delivered by two different connections.
export function acceptTick(feed, time, price, maxLateMinutes) {
  if (
    !Number.isFinite(time) ||
    time < 0 ||
    !Number.isFinite(price) ||
    price <= 0
  )
    return false;
  const rows = feed.rows;
  const start = minuteOf(time);
  const tail = rows.at(-1)?.time ?? start;
  if (
    start < tail - maxLateMinutes * 60 ||
    (start < rows[0]?.time && rows.length >= historyLimit)
  )
    return false;
  const index = indexAtOrAfter(rows, start);
  const previous = rows[index]?.time === start ? rows[index] : undefined;
  if (previous?._reconciled) return false;
  if (feed.tickPrices) {
    const key = time + "|" + price;
    if (feed.tickPrices.has(key)) return false;
    const cutoff = Math.max(tail, start) - maxLateMinutes * 60;
    if (feed.tickCutoff !== cutoff) {
      feed.tickCutoff = cutoff;
      for (const [seen, when] of feed.tickPrices)
        if (when < cutoff) feed.tickPrices.delete(seen);
    }
    if (feed.tickPrices.size >= 1024)
      feed.tickPrices.delete(feed.tickPrices.keys().next().value);
    feed.tickPrices.set(key, time);
  }
  if (previous) {
    previous.high = Math.max(previous.high, price);
    previous.low = Math.min(previous.low, price);
    if (time < (previous._first ?? previous.time)) {
      previous.open = price;
      previous._first = time;
    }
    if (time >= (previous._latest ?? previous.time)) {
      previous.close = price;
      previous._latest = time;
    }
    // A tick price carries no per-bar volume. The REST volume can resume
    // when a subsequent REST history request finalizes this candle.
    delete previous.volume;
  } else {
    rows.splice(index, 0, {
      time: start,
      open: price,
      high: price,
      low: price,
      close: price,
      _latest: time,
      _first: time,
    });
    if (rows.length > historyLimit) feed.commitMinute?.(rows.shift());
  }
  return true;
}

export function providerRows(raw, interval) {
  const byTime = new Map();
  for (const value of Array.isArray(raw?.values) ? raw.values : []) {
    if (typeof value?.datetime !== "string") continue;
    const day = value.datetime.slice(0, 10);
    const clock = interval >= 1440 ? "00:00:00" : value.datetime.slice(11);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{2}:\d{2}:00$/.test(clock))
      continue;
    const time = Date.parse(day + "T" + clock + "Z") / 1000;
    const open = providerNumber(value.open), high = providerNumber(value.high),
      low = providerNumber(value.low), close = providerNumber(value.close);
    if (
      !Number.isFinite(time) ||
      new Date(time * 1000).toISOString().slice(0, 10) !== day ||
      ![open, high, low, close].every(
        (price) => Number.isFinite(price) && price > 0,
      ) ||
      high < Math.max(open, low, close) ||
      low > Math.min(open, close)
    )
      continue;
    const row = { time, open, high, low, close };
    const volume = providerNumber(value.volume);
    if (volume >= 0) row.volume = volume;
    byTime.set(time, row);
  }
  return [...byTime.values()]
    .sort((a, b) => a.time - b.time)
    .slice(-historyLimit);
}

export function applyReconciledRows(rows, corrected) {
  for (const bar of corrected) {
    const index = indexAtOrAfter(rows, bar.time);
    rows.splice(index, rows[index]?.time === bar.time ? 1 : 0, {
      ...bar,
      _reconciled: true,
    });
  }
  return rows.length > historyLimit
    ? rows.splice(0, rows.length - historyLimit)
    : [];
}

// An SSE update can carry corrected or newly inserted timestamps anywhere in
// the retained history. A removed interior candle requires a fresh frame.
export function barDelta(before, after, withIndicators) {
  let i = indexAtOrAfter(before, after[0]?.time ?? Infinity);
  let changed = withIndicators && i > 0 ? 0 : Infinity;
  const bars = [];
  for (let j = 0; j < after.length; j++) {
    const next = after[j];
    const prior = before[i];
    if (prior?.time < next.time) return null;
    if (prior?.time === next.time) i++;
    if (prior?.time !== next.time || !sameBar(prior, next)) {
      if (withIndicators) changed = Math.min(changed, j);
      else bars.push(next);
    }
  }
  if (i < before.length) return null;
  return withIndicators ? after.slice(changed) : bars;
}
