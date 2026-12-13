export const breakoutLookback = 20;

export function scanRangeBreak(rows, { scan, lookback, follow }) {
  const closed = rows.filter((row) => row.complete === true);
  const available = Math.min(scan, Math.max(0, closed.length - lookback));
  const findRange = (end) => {
    const prior = closed.slice(end - lookback, end);
    return {
      prior,
      high: prior.reduce((best, bar) => bar.high > best.high ? bar : best),
      low: prior.reduce((best, bar) => bar.low < best.low ? bar : best),
    };
  };
  for (let i = closed.length - 1; i >= closed.length - available; i--) {
    const bar = closed[i];
    const range = findRange(i);
    const sides = [];
    if (bar.high > range.high.high)
      sides.push({ field: "high", level: range.high.high, extreme: bar.high, direction: 1 });
    if (bar.low < range.low.low)
      sides.push({ field: "low", level: range.low.low, extreme: bar.low, direction: -1 });
    if (!sides.length) continue;
    const beyond = sides.find(({ direction, level }) => (bar.close - level) * direction > 0);
    return {
      available, total: closed.length, range, bar, sides, beyond,
      after: closed.slice(i + 1, i + 1 + follow),
    };
  }
  return {
    available, total: closed.length,
    range: closed.length >= lookback ? findRange(closed.length) : null,
    bar: null, after: [], last: closed.at(-1),
  };
}
export const returnWindow = 3;
export const highVolumeRatio = 1.5;

function reportedVolume(row) {
  return Number.isFinite(row?.volume) && row.volume >= 0 ? row.volume : null;
}

function volumeAgainst(row, preceding) {
  const volume = reportedVolume(row);
  const sample = preceding.slice(-breakoutLookback).map(reportedVolume);
  const comparable = sample.length === breakoutLookback && sample.every((value) => value != null);
  const average = comparable ? sample.reduce((total, value) => total + value, 0) / sample.length : null;
  return {
    volume,
    average,
    ratio: row.complete && volume != null && average > 0 ? volume / average : null,
    sampleCount: sample.filter((value) => value != null).length,
  };
}

export function volumeReading(rows, kind, onDate = () => true) {
  const last = rows.at(-1);
  const bar = kind === "volume-peak"
    ? rows.reduce((peak, row) =>
      row.complete && onDate(row.time) && reportedVolume(row) != null && (!peak || row.volume > peak.volume) ? row : peak,
    null)
    : last;
  if (!bar) return null;
  const preceding = rows.filter((row) => row.time < bar.time && row.complete);
  return { bar, ...volumeAgainst(bar, preceding), prior: preceding.slice(-breakoutLookback) };
}

export function breakoutReading(rows, kind, onDate = () => true) {
  const closed = rows.filter((row) => row.complete);
  const failed = kind.includes("failed");
  const volumeRequired = kind.startsWith("volume-");
  let result = null;

  for (let i = closed.length - 1; i >= breakoutLookback; i--) {
    const bar = closed[i];
    const latest = Math.min(closed.length - 1, i + (failed ? returnWindow : 0));
    // An earlier break cannot beat a newer break confirmed on the same candle.
    if (result && closed[latest].time <= result.confirmation.time) break;
    if (!failed && !onDate(bar.time)) continue;

    const start = i - breakoutLookback;
    let peak = closed[start];
    let trough = peak;
    for (let j = start + 1; j < i; j++) {
      const prior = closed[j];
      if (prior.high > peak.high) peak = prior;
      if (prior.low < trough.low) trough = prior;
    }
    const inside = (row) => row.close >= trough.low && row.close <= peak.high;
    const highOutside = bar.close > peak.high;
    const lowOutside = bar.close < trough.low;
    const highCrossed = bar.high > peak.high;
    const lowCrossed = bar.low < trough.low;
    const insideOnBreak = inside(bar);
    const sweep = failed && insideOnBreak && highCrossed && lowCrossed;
    const upside = failed && insideOnBreak ? highCrossed : highOutside;
    const downside = failed && insideOnBreak ? lowCrossed : lowOutside;
    if (!upside && !downside) continue;
    let confirmation = bar;
    if (failed && !insideOnBreak) {
      confirmation = undefined;
      for (let j = i + 1; j <= latest; j++) {
        if (inside(closed[j])) {
          confirmation = closed[j];
          break;
        }
      }
    }
    if (!confirmation || (failed && !onDate(confirmation.time))) continue;
    if (result && confirmation.time <= result.confirmation.time) continue;

    const prior = closed.slice(start, i);
    const volume = volumeAgainst(bar, prior);
    if (volumeRequired && !(volume.ratio >= highVolumeRatio)) continue;
    const upper = { pivot: peak, field: "high", level: peak.high, direction: 1, label: "Upside" };
    const lower = { pivot: trough, field: "low", level: trough.low, direction: -1, label: "Downside" };
    const bounds = sweep ? { bounds: [upper, lower] } : {
      ...(upside ? upper : lower),
      outside: highOutside || lowOutside,
    };
    result = { bar, prior, ...bounds, confirmation, ...volume };
    if (!failed) break;
  }
  return result;
}
