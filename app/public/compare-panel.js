import { esc, marketDataMessage } from "./shared.js";
import { intervals, intervalLabel, tradingDates, zones } from "./chart-tools.js";

const format = (n) =>
  Number.isFinite(n)
    ? n.toLocaleString("en-US", {
        maximumFractionDigits: Math.abs(n) < 10 ? 6 : 2,
      })
    : "—";

function candlePlot(rows, label) {
  const low = Math.min(...rows.map((r) => r.low)),
    high = Math.max(...rows.map((r) => r.high));
  const y = (value) => 36 - (32 * (value - low)) / (high - low || 1);
  const step = 220 / rows.length,
    width = Math.min(7, step * 0.58);
  const bars = rows
    .map((b, i) => {
      const x = step * (i + 0.5);
      return (
        '<g class="' +
        (b.close >= b.open ? "rising" : "falling") +
        '"><line x1="' +
        x +
        '" x2="' +
        x +
        '" y1="' +
        y(b.high) +
        '" y2="' +
        y(b.low) +
        '"/><rect x="' +
        (x - width / 2) +
        '" y="' +
        Math.min(y(b.close), y(b.open)) +
        '" width="' +
        width +
        '" height="' +
        Math.max(1, Math.abs(y(b.close) - y(b.open))) +
        '"/></g>'
      );
    })
    .join("");
  return (
    '<svg viewBox="0 0 220 40" preserveAspectRatio="none" role="img" aria-label="' +
    esc(label) +
    ' completed candles">' +
    bars +
    "</svg>"
  );
}
function percent(n) {
  if (n !== 0 && Math.abs(n) < 0.01) return n < 0 ? "down <0.01%" : "up <0.01%";
  return (n > 0 ? "+" : "") + n.toFixed(2) + "%";
}
export function comparisonSummary(report) {
  if (!report)
    return "Choose two timeframes to compare.";
  const available = report.readings.filter((r) =>
    Number.isFinite(r.changePercent),
  );
  if (!available.length)
    return "There are no completed candles in the comparison.";
  const directions = new Set(available.map((r) => Math.sign(r.changePercent)));
  const headline =
    available.length === 1
      ? "One interval has data."
      : directions.size > 1
        ? "The intervals show different directions."
        : "The available intervals moved " +
          (available[0].changePercent === 0
            ? "sideways."
            : available[0].changePercent > 0
              ? "higher."
              : "lower.");
  return (
    headline +
    " " +
    available
      .map(
        (r) =>
          intervalLabel(r.intervalMinutes) +
          " " +
          percent(r.changePercent) +
          " across " +
          r.candles.length +
          " closed bars",
      )
      .join(" · ") +
    "."
  );
}
export function comparisonCards(report, timezone) {
  const instant = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return (
    '<p class="compareAsOf">Through ' +
    esc(instant.format(report.cutoff * 1000)) +
    " · " +
    esc(zones[timezone] || timezone) +
    "</p>" +
    report.readings
      .map((r) => {
        const label = intervalLabel(r.intervalMinutes);
        if (!r.candles.length)
          return (
            '<div class="intervalCard"><b>' +
            label +
            "</b><p>" +
            esc(
              marketDataMessage(r.error, "No completed candles for this period."),
            ) +
            "</p></div>"
          );
        const dates = r.intervalMinutes >= 1440 ? tradingDates : instant;
        return (
          '<div class="intervalCard"><div><strong>' +
          label +
          '</strong><b class="' +
          (r.changePercent < 0 ? "neg" : "pos") +
          '">' +
          esc(percent(r.changePercent)) +
          "</b></div>" +
          candlePlot(r.candles, label) +
          '<div class="readingFacts"><span>Low <b>' +
          format(r.low) +
          "</b></span><span>High <b>" +
          format(r.high) +
          "</b></span></div><small>" +
          r.candles.length +
          " bars · " +
          esc(dates.formatRange(r.from * 1000, r.to * 1000)) +
          "</small></div>"
        );
      })
      .join("")
  );
}
export function intervalOptions(current, daily) {
  return Object.keys(intervals)
    .map(Number)
    .filter((n) => n !== current && (!daily || n >= 1440))
    .map((n) => '<option value="' + n + '">' + intervalLabel(n) + "</option>")
    .join("");
}
