import { fault } from "./provider.mjs";

// Keep the exchange qualification in chart URLs, indicator scopes and saved views.
export function instrumentParams(id) {
  if (typeof id !== "string") throw fault(400, "Choose a market symbol.");
  const match =
    /^([\p{L}\p{N}.^=_/!+&*#$-]{1,64})(?:([@:])([\p{L}\p{N} ._&()-]{1,60}))?$/u.exec(
      id,
    );
  if (!match) throw fault(400, "Choose one instrument and listing.");
  const [, symbol, separator, venue] = match;
  return venue
    ? { symbol, [separator === "@" ? "mic_code" : "exchange"]: venue }
    : { symbol };
}

const exchangeDates = new Map();
export function exchangeDay(time, zone = "UTC") {
  if (!exchangeDates.has(zone)) {
    exchangeDates.set(
      zone,
      new Intl.DateTimeFormat("sv-SE", {
        timeZone: zone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }),
    );
  }
  return (
    Date.parse(exchangeDates.get(zone).format(time * 1000) + "T00:00:00Z") /
    1000
  );
}
export function calendarStart(day, interval) {
  const date = new Date(day * 1000);
  if (interval === 43200)
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 1000;
  if (interval === 10080) return day - ((date.getUTCDay() + 6) % 7) * 86400;
  return day;
}
