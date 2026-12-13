import { lowerBound } from "./chart-engine/series.js";

export const comparisonBars = 20;

// Measurements always use raw market prices, including on a transformed chart.
export function measureMove(rows, a, b) {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return null;
  const from = Math.min(a, b),
    to = Math.max(a, b);
  const start = lowerBound(rows, from),
    end = lowerBound(rows, to);
  if (rows[start]?.time !== from || rows[end]?.time !== to) return null;
  let high = -Infinity,
    low = Infinity;
  for (let i = start; i <= end; i++) {
    high = Math.max(high, rows[i].high);
    low = Math.min(low, rows[i].low);
  }
  const startClose = rows[start].close,
    endClose = rows[end].close;
  return {
    from,
    to,
    startClose,
    endClose,
    high,
    low,
    bars: end - start + 1,
    elapsedSeconds: to - from,
    change: endClose - startClose,
    changePercent: 100 * (endClose / startClose - 1),
  };
}

export function intervalReading(intervalMinutes, completed) {
  const candles = completed
    .slice(-comparisonBars)
    .map(({ time, open, high, low, close }) => ({
      time,
      open,
      high,
      low,
      close,
    }));
  if (!candles.length) return { intervalMinutes, candles, changePercent: null };
  const first = candles[0],
    last = candles.at(-1);
  return {
    intervalMinutes,
    candles,
    from: first.time,
    to: last.time,
    high: Math.max(...candles.map((row) => row.high)),
    low: Math.min(...candles.map((row) => row.low)),
    close: last.close,
    changePercent: 100 * (last.close / first.open - 1),
  };
}
