import { calendarStart, exchangeDay } from "./instruments.mjs";

const daySeconds = 86400;

function nextPeriodDate(time, interval) {
  const start = calendarStart(time, interval);
  if (interval !== 43200) return start + interval * 60;
  const date = new Date(start * 1000);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) / 1000;
}

// Daily and longer provider timestamps label exchange-local dates. Wait until the
// next local period begins so a historical comparison cannot leak its final close.
export function comparisonCutoff(view) {
  const bar = view.candles.at(-1);
  if (!bar || !Number.isFinite(view.asOf)) return null;
  const interval = view.intervalMinutes;
  if (interval < 1440) return Math.min(view.asOf, bar.time + interval * 60);
  const day = nextPeriodDate(bar.time, interval);
  const zone = view.instrument?.exchange_timezone || "UTC";
  // Local midnight is not a fixed UTC offset and can change between two candles.
  let left = day - daySeconds,
    right = day + daySeconds;
  while (left < right) {
    const mid = Math.floor((left + right) / 2);
    if (exchangeDay(mid, zone) >= day) right = mid;
    else left = mid + 1;
  }
  return Math.min(view.asOf, left);
}

export function closedBy(candles, interval, cutoff, zone = "UTC") {
  if (!Number.isFinite(cutoff)) return [];
  const date = interval >= 1440 ? exchangeDay(cutoff, zone) : null;
  return candles.filter(
    (bar) =>
      bar.complete === true &&
      (date === null
        ? bar.time + interval * 60 <= cutoff
        : nextPeriodDate(bar.time, interval) <= date),
  );
}
