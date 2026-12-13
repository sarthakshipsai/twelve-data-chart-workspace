import { recordedNumber } from "./public/analyst-annotations.js";

const percent = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: "exceptZero",
});
const indicatorValue = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

function reportDate(time, interval, zone) {
  const intraday = interval < 1440;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: intraday ? zone : "UTC",
    day: "numeric", month: "short", year: "numeric",
    ...(intraday ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "shortOffset" } : {}),
  }).format(time * 1000);
}

function requestedRow(run, question) {
  const valid = run.rows.filter((row) => !row.error && row.series?.length);
  const mentioned = run.rows.filter(({ symbol }) => question.toUpperCase().includes(symbol.toUpperCase()));
  if (mentioned.length) return mentioned.length === 1 && valid.includes(mentioned[0]) ? mentioned[0] : null;
  return valid.length === 1 ? valid[0] : null;
}

function triggerDescription(candle, date) {
  const proof = candle?.signalEvidence;
  const rsi = /^rsi(\d+)$/.exec(proof?.indicator || "");
  if (rsi) {
    const value = (raw) => (
      Number(indicatorValue.format(raw)) === proof.threshold && raw !== proof.threshold
        ? recordedNumber(raw)
        : indicatorValue.format(raw)
    );
    return "On " + date + ", RSI(" + rsi[1] + ") moved from " + value(proof.previousValue) + " to " +
      value(proof.value) + ", crossing " + (candle.signal === "entry" ? "above " : "below ") + proof.threshold + ".";
  }
  if (proof?.indicator === "donchian") {
    return "On " + date + ", the close of " + recordedNumber(candle.close) +
      (candle.signal === "entry" ? " exceeded the prior " : " fell below the prior ") +
      proof.lookback + "-candle " + (candle.signal === "entry" ? "high" : "low") +
      " of " + recordedNumber(proof.level) + ".";
  }
  if (proof?.indicator === "smaCross") {
    return "On " + date + ", SMA(" + proof.fastPeriod + ") moved from " + recordedNumber(proof.previousFast) +
      " to " + recordedNumber(proof.fast) + ", crossing " + (candle.signal === "entry" ? "above " : "below ") +
      "SMA(" + proof.slowPeriod + ") at " + recordedNumber(proof.slow) + ".";
  }
  return "";
}

export function measuredStrategyAnswer(question, run, zone) {
  if (run?.plan?.mode !== "backtest") return null;
  if (/\b(?:hypothetical|optimi[sz]e|predict|forecast|recommend|next trade|what if|should i|how (?:can|should|could) i)\b/i.test(question))
    return null;
  const row = requestedRow(run, question);
  if (!row) return null;
  const date = (time) => reportDate(time, run.plan.interval, zone);
  const at = (time) => row.series.find((point) => point.time === time);
  const focus = (time) => ({ symbol: row.symbol, time });
  const asksEntry = /\b(?:entry|enter(?:ed)?|buy|bought|first fill|opening fill|did it open|got in)\b/i.test(question);
  const asksExit = /\b(?:exit|exited|sell|sold|trade to close)\b/i.test(question);
  const asksOpen = /\b(?:still open|open (?:position|trade)|unrealized)\b/i.test(question);
  const asksNoTrades = /\b(?:zero|0|no|without(?: any)?)\s+(?:closed\s+|completed\s+)?trades?\b/i.test(question);
  const asksReturn = /\b(?:returns?|profits?|loss(?:es)?|gains?|pnl|unrealized|marked return)\b|p\s*&\s*l/i.test(question) ||
    (asksNoTrades && /\d\s*%/.test(question));
  const position = row.openPosition;
  const mark = row.openPositionMark;
  const entryCandle = position && at(position.time);
  const markedCandle = mark && at(mark.time);
  const validMark = position && mark && entryCandle?.fill === "entry" &&
    (entryCandle.fillPrice ?? entryCandle.open) === position.price && mark.time === row.to &&
    markedCandle?.close === mark.close && Number.isFinite(mark.returnPct) &&
    Number.isFinite(mark.entryFeeBps);
  if (validMark && asksReturn && (!asksExit || /\bexit fees?\b/i.test(question)) &&
      ((row.trades.length === 0 && (asksNoTrades || asksEntry || asksOpen || /^\s*return\??\s*$/i.test(question))) ||
        (asksOpen && !asksNoTrades))) {
    const markedReturn = percent.format(mark.returnPct) + "%";
    const text = row.symbol + " entered at " + recordedNumber(position.price) + " on " + date(position.time) + ". " +
      "The " + date(mark.time) + " close of " + recordedNumber(mark.close) + " marked the open position at " +
      markedReturn + " after the " + recordedNumber(mark.entryFeeBps) + " bps entry fee" +
      (row.trades.length === 0 ? ", with zero closed trades." : ".");
    const signal = at(position.signalTime);
    const total = row.trades.length === 0 && Math.abs(row.returnPct - mark.returnPct) > 1e-9
      ? " The whole-run return was " + percent.format(row.returnPct) + "%."
      : /\b(?:rsi|signal|trigger)\b/i.test(question) && signal?.signal === "entry"
        ? " " + triggerDescription(signal, date(signal.time))
        : "";
    return { text: (text + total).trim(), focus: focus(/\b(?:latest|final) close\b/i.test(question) ? mark.time : position.time) };
  }

  if (asksEntry === asksExit || asksReturn ||
      !/\b(?:what|when|where|why|show|which|did|was|actual|price|signal|rsi|trigger)\b/i.test(question)) return null;
  const trades = row.trades || [];
  const trade = asksOpen && asksEntry || (trades.length === 0 && asksEntry)
    ? position && { entryTime: position.time, entryPrice: position.price, entrySignal: position.signalTime }
    : /\bfirst\b/i.test(question) ? trades[0]
      : /\b(?:last|latest|most recent)\b/i.test(question) ? trades.at(-1)
        : trades.length === 1 && (!position || asksExit) ? trades[0] : null;
  const side = asksEntry ? "entry" : "exit";
  const time = trade?.[side + "Time"], signalTime = trade?.[side + "Signal"];
  const fill = at(time), signal = at(signalTime);
  const price = fill?.fillPrice ?? fill?.open;
  if (!fill || fill.fill !== side || !Number.isFinite(price)) return null;
  const wantsTrigger = /\b(?:why|signal|trigger(?:ed|s)?|rsi|sma|donchian|crossed|cross)\b/i.test(question);
  const trigger = wantsTrigger && signal?.signal === side ? triggerDescription(signal, date(signalTime)) : "";
  const text = row.symbol + (asksEntry ? " entered at " : " exited at ") + recordedNumber(price) +
    " on " + date(time) + ".";
  return { text: trigger ? trigger + " " + text : text, focus: focus(trigger ? signalTime : time) };
}
