import { smaCrossover, strategies } from "./strategy-catalog.js";
import { tradingDates } from "./chart-tools.js";

const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const between = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
const plain = x => x && typeof x === "object" && !Array.isArray(x);
const only = (x, names) => plain(x) && Object.keys(x).every(key => names.includes(key));
export const isEquityScreen = plan => plan?.strategy === "equityHighVolume";

function condition(value, side) {
  if (side === "exit" && only(value, ["kind","bars"]) && value.kind === "hold" && integer(value.bars,1,250))
    return {kind:"hold",bars:value.bars};
  if (value?.kind === "smaCross" && only(value, ["kind", "fast", "slow"]) &&
      integer(value.fast, 2, 199) && integer(value.slow, value.fast + 1, 200))
    return {kind:value.kind, fast:value.fast, slow:value.slow};
  if (!plain(value) || !integer(value.period,2,200)) throw Error("Choose a lookback between 2 and 200 candles.");
  if (value.kind === "donchian" && only(value,["kind","period"])) return {kind:value.kind,period:value.period};
  if (value.kind === "rsi" && only(value,["kind","period","threshold"]) && between(value.threshold,1,99))
    return {kind:value.kind,period:value.period,threshold:value.threshold};
  throw Error("Choose a previous-range break, an RSI crossing, an SMA crossover, or a fixed holding period.");
}

export function normalizeRules(rules) {
  if (!only(rules,["entry","exit","contractingRange"]) ||
      (rules.contractingRange !== undefined && typeof rules.contractingRange !== "boolean"))
    throw Error("Choose one entry, one exit and an optional narrower-range filter.");
  return {entry:condition(rules.entry,"entry"),exit:condition(rules.exit,"exit"),contractingRange:rules.contractingRange === true};
}

export function conditionsFor(plan) {
  if (plan.strategy === "custom") return normalizeRules(plan.rules);
  return plan.strategy === "rsi" ? {entry:{kind:"rsi",period:14,threshold:30},exit:{kind:"rsi",period:14,threshold:70}} :
    {entry:{kind:"donchian",period:20},exit:{kind:"donchian",period:10}};
}

export function strategyRule(plan) {
  if (isEquityScreen(plan)) return { name: "Near highs with volume" };
  if (plan.strategy !== "custom") return strategies[plan.strategy];
  const {entry,exit,contractingRange} = conditionsFor(plan);
  const rsi = entry.kind === "rsi";
  const sma = entry.kind === "smaCross";
  const name = rsi ? "RSI recovery" : sma ? smaCrossover.name : contractingRange ? "Quiet breakout" : "Channel breakout";
  const averageCross = (condition, direction) => "the " + condition.fast + "-bar SMA crosses " + direction +
    " the " + condition.slow + "-bar SMA";
  const opening = rsi ? "Enter after Wilder’s " + entry.period + "-bar RSI crosses up through " + entry.threshold :
    sma ? "Enter when " + averageCross(entry, "above") :
    "Enter after a close above the highest high of the preceding " + entry.period + " bars";
  const closing = exit.kind === "hold" ? "Hold for " + exit.bars + " completed bars including the entry bar. Exit at the following open." :
    exit.kind === "rsi" ? "Exit after Wilder’s " + exit.period + "-bar RSI crosses down through " + exit.threshold + "." :
    exit.kind === "smaCross" ? "Exit when " + averageCross(exit, "below") + "." :
    "Exit after a close below the lowest low of the preceding " + exit.period + " bars.";
  const warm = x => x.kind === "hold" ? 0 : x.kind === "smaCross" ? x.slow : x.period + (x.kind === "rsi" ? 1 : 0);
  return { ...(sma ? smaCrossover : strategies[rsi ? "rsi" : "channel"]), name, entry:opening +
    (contractingRange ? ", only if this bar’s high minus low is smaller than the previous bar’s." : "."),
    exit:closing, warmup:Math.max(warm(entry),warm(exit),2) };
}

export function normalizeWindow(dateRange) {
  const date = x => typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) &&
    Number.isFinite(Date.parse(x)) && new Date(x).toISOString().slice(0,10) === x;
  if (!only(dateRange,["from","to"]) || !date(dateRange.from) || !date(dateRange.to) || dateRange.from > dateRange.to)
    throw Error("Use a valid start and end trading date in YYYY-MM-DD format.");
  return {from:dateRange.from,to:dateRange.to};
}

export function normalizeSizing(value) {
  if (!only(value,["capital","units"]) || !between(value.capital,0.01,1e12) || !between(value.units,0.00000001,1e9))
    throw Error("Fixed sizing needs starting capital and positive units per trade.");
  return {capital:value.capital,units:value.units};
}

export const planWindowLabel = plan => plan.dateRange
  ? tradingDates.formatRange(Date.parse(plan.dateRange.from), Date.parse(plan.dateRange.to))
  : plan.bars + " completed bars";
export const positionUnitsLabel = units => units + (units === 1 ? " unit" : " units");

export function equityScreenConditions(plan) {
  return [
    ["Distance to high", "Price within " + plan.withinPct + "% of the " + plan.highWeeks + "-week high"],
    ["Volume", "At least " + plan.minVolumeMultiple + "× the average of the prior " + plan.volumePeriod + " completed sessions"],
  ];
}

export function equityScreenPrompt(plan) {
  return "Nifty 500 stocks with LTP within " + plan.withinPct + "% of their " + plan.highWeeks +
    "-week high and " + (plan.session === "latest" ? "volume in the latest completed NSE session" : "today’s volume") +
    " at least " + plan.minVolumeMultiple + " times the " + plan.volumePeriod + "-day average volume";
}
