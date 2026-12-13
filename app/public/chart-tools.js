export const zones = {
  "Asia/Dubai": "Dubai",
  "Asia/Tokyo": "Tokyo",
  "Asia/Hong_Kong": "Hong Kong",
  "Asia/Singapore": "Singapore",
  "Asia/Kolkata": "Mumbai",
  "Europe/London": "London",
  "America/New_York": "New York",
  UTC: "UTC",
};
export const chartTypes = {
  candles: "Candles",
  hollow: "Hollow candles",
  heikin: "Heikin Ashi",
  bars: "OHLC bars",
  hlc: "High-low-close bars",
  line: "Line",
  area: "Area",
};
export const intervals = {
  1: "1min",
  5: "5min",
  15: "15min",
  30: "30min",
  45: "45min",
  60: "1h",
  120: "2h",
  240: "4h",
  480: "8h",
  1440: "1day",
  10080: "1week",
  43200: "1month",
};
export const intervalLabel = (minutes) =>
  ({ 1440: "1D", 10080: "1W", 43200: "1M" })[minutes] ||
  (minutes >= 60 ? minutes / 60 + "h" : minutes + "m");

// A daily candle's UTC label denotes its exchange trading date.
export const tradingDates = new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
});

const intradayRangeFormats = new Map();

export function chartViewRange({ from, to } = {}, interval, zone) {
  if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) return "";
  if (interval >= 1440) return tradingDates.formatRange(from * 1000, to * 1000);
  const timeZone = Object.hasOwn(zones, zone) ? zone : "Asia/Dubai";
  if (!intradayRangeFormats.has(timeZone)) {
    intradayRangeFormats.set(timeZone, new Intl.DateTimeFormat("en-GB", {
      timeZone, day: "numeric", month: "short",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }));
  }
  return intradayRangeFormats.get(timeZone).formatRange(from * 1000, to * 1000) + " · " + zones[timeZone];
}

export const feedLabels = new Map([
  ["Streaming", "Live"],
  ["Live price stale", "Waiting for a fresh price"],
  ["Connecting", "Connecting…"],
  ["Subscribed · awaiting tick", "Waiting for the first price…"],
  ["Reported history", "Historical prices"],
  ["Historical prices · streaming unavailable", "Historical prices only"],
  ["Reconnecting…", "Reconnecting…"],
  ["Connection error", "Live updates interrupted"],
  ["Disconnected", "Live updates paused"],
]);

export function heikinAshi(rows) {
  let previous;
  return rows.map((bar) => {
    const close = (bar.open + bar.high + bar.low + bar.close) / 4;
    const open = previous
      ? (previous.open + previous.close) / 2
      : (bar.open + bar.close) / 2;
    previous = {
      time: bar.time,
      open,
      close,
      high: Math.max(bar.high, open, close),
      low: Math.min(bar.low, open, close),
    };
    return previous;
  });
}

export function formation(candles) {
  // A two-bar confirmation delay on both sides excludes unconfirmed swings.
  const rows = candles.filter((b) => b.complete);
  const result = {
    basis: "completed market candles",
    count: rows.length,
    from: rows[0]?.time ?? null,
    to: rows.at(-1)?.time ?? null,
    name: null,
    boundaries: null,
    reason: "At least 16 completed candles are needed.",
  };
  if (rows.length < 16) return result;
  const range =
    Math.max(...rows.map((b) => b.high)) - Math.min(...rows.map((b) => b.low));
  const noise = rows.reduce((sum, b) => sum + b.high - b.low, 0) / rows.length;
  function boundary(field, direction) {
    const swings = [];
    for (let i = 2; i < rows.length - 2; i++) {
      const price = rows[i][field];
      if (
        [-2, -1, 1, 2].every(
          (d) => (price - rows[i + d][field]) * direction >= 0,
        ) &&
        (price - rows[i - 1][field]) * direction > 0
      )
        swings.push({ index: i, time: rows[i].time, price });
    }
    if (swings.length < 3) return null;
    const mx = swings.reduce((s, p) => s + p.index, 0) / swings.length;
    const my = swings.reduce((s, p) => s + p.price, 0) / swings.length;
    const slope =
      swings.reduce((s, p) => s + (p.index - mx) * (p.price - my), 0) /
      swings.reduce((s, p) => s + (p.index - mx) ** 2, 0);
    const start = my - mx * slope,
      end = start + slope * (rows.length - 1);
    const tolerance = Math.max(noise * 0.65, range * 0.035);
    const touches = swings.filter(
      (p) => Math.abs(p.price - start - slope * p.index) <= tolerance,
    );
    const breaks = rows.filter(
      (b, i) => (b.close - start - slope * i) * direction > tolerance,
    );
    if (
      touches.length < 3 ||
      touches.length < swings.length * 0.7 ||
      breaks.length > rows.length * 0.1 ||
      touches.at(-1).index - touches[0].index < rows.length * 0.45
    )
      return null;
    return { start, end, slopePerBar: slope, touches };
  }
  const upper = boundary("high", 1),
    lower = boundary("low", -1);
  result.reason =
    "The swings do not support two consistent boundaries across this window.";
  if (!upper || !lower || range <= 0) return result;
  const width = upper.start - lower.start,
    final = upper.end - lower.end;
  if (width <= 0 || final <= 0) return result;
  const upMove = upper.end - upper.start,
    lowMove = lower.end - lower.start;
  if (final < width * 0.78 && upMove <= noise && lowMove >= -noise)
    result.name =
      Math.abs(upMove) < noise
        ? "Ascending triangle"
        : Math.abs(lowMove) < noise
          ? "Descending triangle"
          : "Symmetrical triangle";
  else if (Math.abs(final - width) <= width * 0.2)
    result.name =
      Math.abs(upMove + lowMove) < noise * 2
        ? "Horizontal channel"
        : upMove + lowMove > 0
          ? "Rising parallel channel"
          : "Falling parallel channel";
  const close = rows.at(-1).close;
  if (close > upper.end + noise * 0.65 || close < lower.end - noise * 0.65)
    result.name = null;
  if (result.name) {
    result.boundaries = { upper, lower };
    result.reason =
      "Candidate based on confirmed swing highs and lows. A close beyond a boundary can invalidate the fit.";
  }
  return result;
}

// The desk uses a fixed Tokyo daytime window as an Asian-session reference.
// This describes the selected instrument during those hours, including weekend crypto.
export function tokyoWindow(rows, interval = 1) {
  const last = rows.at(-1);
  if (!last) return null;
  const day = 86400;
  let start = Math.floor(last.time / day) * day;
  const selected = rows.filter(
    (b) => b.time >= start && b.time + interval * 60 <= start + 9 * 3600,
  );
  if (!selected.length) return { start, count: 0 };
  return {
    start,
    count: selected.length,
    from: selected[0].time,
    to: selected.at(-1).time,
    high: Math.max(...selected.map((b) => b.high)),
    low: Math.min(...selected.map((b) => b.low)),
    changePercent: 100 * (selected.at(-1).close / selected[0].open - 1),
  };
}
