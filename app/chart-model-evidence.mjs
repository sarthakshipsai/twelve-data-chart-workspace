import { chartAnnotation, priceExtremes } from "./public/analyst-annotations.js";
import { candleContextBars, candlePattern, candleSchedule, candleShape, candleStatus, isNamedCandleShape } from "./public/candle-shape.js";
import { fault } from "./provider.mjs";

const maxRawCandles = 240;
const testedRules = ["levels", "pattern", "breakout", "failed-breakout", "volume-breakout", "volume-failed-breakout"];

function eventEvidence(kind, rows) {
  const reading = chartAnnotation(kind, rows);
  const { title, levels, event, priceEvent, pattern } = reading;
  const detected = event ?? priceEvent;
  return {
    kind,
    ...(title ? { title } : {}),
    ...(levels?.length ? { levels: levels.map(({ time, price, label, touches }) =>
      ({ time, price, label, ...(touches ? { touches: touches.length } : {}) })) } : {}),
    ...(detected ? {
      break: {
        time: detected.bar.time, high: detected.bar.high, low: detected.bar.low, close: detected.bar.close,
        confirmationTime: detected.confirmation.time, confirmationClose: detected.confirmation.close,
        volume: detected.volume, priorAverageVolume: detected.average, volumeRatio: detected.ratio,
        priceOnly: !event,
      },
    } : {}),
    ...(pattern ? {
      formation: {
        name: pattern.name, reason: pattern.reason, from: pattern.from, to: pattern.to,
        ...(pattern.boundaries ? {
          upper: [pattern.boundaries.upper.start, pattern.boundaries.upper.end],
          lower: [pattern.boundaries.lower.start, pattern.boundaries.lower.end],
        } : {}),
      },
    } : {}),
  };
}

export function chartModelEvidence(chart, anchor = null) {
  const rows = chart?.candles;
  if (!rows?.length) throw fault(404, "This chart capture has expired. Start a new chat to capture the current view.");
  if (anchor != null && (!Number.isSafeInteger(anchor) || rows.at(-1).time !== anchor))
    throw fault(400, "The selected candle does not match this chart capture.");
  const first = rows[0], last = rows.at(-1);
  const { high, low } = priceExtremes(rows);
  const smoothed = chart.chartType === "heikin";
  const interval = chart.intervalMinutes;
  const schedule = interval === 1440 ? candleSchedule({ id: chart.symbol, ...chart.instrument }) : undefined;
  let sample = rows.slice(-candleContextBars - 1);
  if (smoothed) {
    const display = chart.displayCandles?.slice(-sample.length);
    sample = sample.map((bar, i) => display?.[i]?.time === bar.time
      ? { ...display[i], complete: bar.complete }
      : { complete: bar.complete });
  }
  const shape = candleShape(sample, sample.length - 1, false, interval, schedule);
  const pattern = candlePattern(rows, rows.length - 1, interval, schedule);
  return {
    symbol: chart.symbol,
    instrument: chart.name ?? chart.instrument?.name,
    currency: chart.priceCurrency,
    intervalMinutes: chart.intervalMinutes,
    displayZone: chart.displayZone || "UTC",
    selectedCandle: anchor,
    endCandle: {
      time: last.time, status: candleStatus(last), open: last.open, high: last.high, low: last.low,
      ...(last.complete === true ? { close: last.close } : { lastPrice: last.close }),
      ...(shape ? { shape: { name: shape.name, meaning: shape.meaning, named: isNamedCandleShape(shape), series: smoothed ? "Heikin Ashi" : "Market" } } : {}),
      ...(pattern ? { pattern: { ...pattern, series: "Market" } } : {}),
    },
    window: {
      from: first.time, to: last.time, candles: rows.length,
      firstOpen: first.open, lastPrice: last.close, lastComplete: last.complete === true,
      high: { time: high.time, price: high.high }, low: { time: low.time, price: low.low },
      changePercent: first.open > 0 ? 100 * (last.close / first.open - 1) : null,
    },
    deterministicChecks: testedRules.map((kind) => eventEvidence(kind, rows)),
    candleFields: ["time", "open", "high", "low", "close", "volume", "complete"],
    olderCandlesSummarized: Math.max(0, rows.length - maxRawCandles),
    candles: rows.slice(-maxRawCandles).map(({ time, open, high, low, close, volume, complete }) =>
      [time, open, high, low, close, volume ?? null, complete === true]),
  };
}
