import { runEquityHighVolume, validateEquityScreen } from "./equity-high-volume.mjs";
import { randomUUID } from "node:crypto";
import { conditionsFor, normalizeRules, normalizeSizing, normalizeWindow, strategyRule } from "./public/strategy-rules.js";
import { strategies } from "./public/strategy-catalog.js";
import { intervals } from "./public/chart-tools.js";
import { withStudies } from "./public/studies.js";
import { candleContextBars } from "./public/candle-shape.js";
import { providerRows } from "./feed-bars.mjs";
import { closedBy } from "./comparison.mjs";
import { instrumentParams } from "./instruments.mjs";
import { fault } from "./provider.mjs";
import { backtestMetrics, realizedPnl } from "./strategy-metrics.mjs";

export function createStrategyRunStore({ maxRuns = 128, maxCandles = 96_000, maxBytes = 16 * 1024 * 1024 } = {}) {
  const saved = new Map();
  let savedCandles = 0, savedBytes = 0, closed = false;
  return {
    get: (id) => saved.get(id)?.run ?? null,
    save(run) {
      if (closed) throw fault(409, "This research workspace has expired.");
      const candles = (run.rows ?? []).reduce((count, row) => count + (row.series?.length ?? 0), 0);
      const bytes = Buffer.byteLength(JSON.stringify(run));
      saved.set(run.id, { run, candles, bytes });
      savedCandles += candles;
      savedBytes += bytes;
      while (saved.size && (saved.size > maxRuns || savedCandles > maxCandles || savedBytes > maxBytes)) {
        const [id, oldest] = saved.entries().next().value;
        saved.delete(id);
        savedCandles -= oldest.candles;
        savedBytes -= oldest.bytes;
      }
    },
    close() {
      closed = true;
      saved.clear();
      savedCandles = savedBytes = 0;
    },
  };
}

const localRuns = createStrategyRunStore();
export const getStrategyRun = localRuns.get;

export function validatePlan(input = {}) {
  if (input?.strategy === "equityHighVolume") return validateEquityScreen(input);
  const { mode, strategy, symbols, interval, bars, feeBps } = input || {};
  if (!["screen", "backtest"].includes(mode) || typeof strategy !== "string" || (strategy !== "custom" && !Object.hasOwn(strategies, strategy)))
    throw fault(400, "Choose a screen or backtest and a listed strategy.");
  if (!Array.isArray(symbols) || !symbols.length || symbols.length > 6)
    throw fault(400, "Choose one to six market symbols.");
  for (const symbol of symbols) instrumentParams(symbol);
  if (!Number.isInteger(interval) || !Object.hasOwn(intervals, interval))
    throw fault(400, "Choose a supported candle interval.");
  if (!Number.isInteger(bars) || bars < 2 || bars > 1000)
    throw fault(400, "Choose 2 to 1,000 test bars.");
  if (typeof feeBps !== "number" || !Number.isFinite(feeBps) || feeBps < 0 || feeBps > 100)
    throw fault(400, "Enter a fee of 0 to 100 basis points per side.");
  const allowed = ["mode","strategy","symbols","interval","bars","feeBps","dateRange","rules","slippageBps","sizing"];
  if (Object.keys(input).some(key => !allowed.includes(key))) throw fault(400, "This plan includes a setting the backtester cannot apply.");
  const plan = { mode, strategy, symbols: [...new Set(symbols)], interval, bars, feeBps };
  try {
    if (strategy === "custom") plan.rules = normalizeRules(input.rules);
    else if (input.rules !== undefined) throw Error("Use a custom strategy when changing its rules.");
    if (input.dateRange !== undefined) {
      plan.dateRange = normalizeWindow(input.dateRange);
      if (interval !== 1440) throw Error("Date windows currently use daily bars. Choose a bar count for other intervals.");
    }
    if (input.sizing !== undefined) plan.sizing = normalizeSizing(input.sizing);
    if (input.slippageBps !== undefined) {
      if (!Number.isFinite(input.slippageBps) || input.slippageBps < 0 || input.slippageBps > 100)
        throw Error("Choose 0 to 100 basis points of slippage per side.");
      plan.slippageBps = input.slippageBps;
    }
  } catch (error) { throw fault(400,error.message); }
  return plan;
}

export function strategySignals(bars, strategy) {
  if (strategy === "rsi") {
    const calculated = withStudies(bars, ["rsi14"]);
    return calculated.map((bar,i) => {
      const before = calculated[i-1]?.rsi14, value = bar.rsi14;
      if (!Number.isFinite(before) || !Number.isFinite(value)) return null;
      return { enter: before <= 30 && value > 30, exit: before >= 70 && value < 70, value, before };
    });
  }
  return bars.map((bar, i) => {
    if (i < 20) return null;
    const prior = bars.slice(i - 20, i);
    const upper = Math.max(...prior.map(row => row.high));
    const lower = Math.min(...prior.slice(-10).map(row => row.low));
    return { enter: bar.close > upper, exit: bar.close < lower, upper, lower };
  });
}

function customSignals(bars, rule, warmup) {
  const keys = new Set([rule.entry, rule.exit].flatMap(c => {
    if (c.kind === "rsi") return ["rsi" + c.period];
    if (c.kind === "smaCross") return ["sma" + c.fast, "sma" + c.slow];
    return [];
  }));
  const readings = keys.size ? withStudies(bars, [...keys]) : null;
  function check(c, side, i) {
    if (c.kind === "hold") return { hit:false };
    if (c.kind === "rsi") {
      const key = "rsi"+c.period;
      const before = readings[i-1][key], value = readings[i][key];
      return {hit: side === "entry" ? before <= c.threshold && value > c.threshold : before >= c.threshold && value < c.threshold,
        evidence:{indicator:key,threshold:c.threshold,previousTime:bars[i-1].time,previousValue:before,value}};
    }
    if (c.kind === "smaCross") {
      const fastKey = "sma" + c.fast, slowKey = "sma" + c.slow;
      const previousFast = readings[i - 1][fastKey], previousSlow = readings[i - 1][slowKey];
      const fast = readings[i][fastKey], slow = readings[i][slowKey];
      return {
        hit: side === "entry" ? previousFast <= previousSlow && fast > slow : previousFast >= previousSlow && fast < slow,
        evidence:{indicator:"smaCross", fastPeriod:c.fast, slowPeriod:c.slow, previousFast, previousSlow, fast, slow},
      };
    }
    const prior = bars.slice(i-c.period,i);
    const level = side === "entry" ? Math.max(...prior.map(b=>b.high)) : Math.min(...prior.map(b=>b.low));
    return {hit: side === "entry" ? bars[i].close > level : bars[i].close < level, evidence:{indicator:"donchian",lookback:c.period,level}};
  }
  return bars.map((bar, i) => {
    if (i < warmup) return null;
    const entry = check(rule.entry,"entry",i), exit = check(rule.exit,"exit",i);
    const range = bar.high-bar.low, priorRange = bars[i-1].high-bars[i-1].low;
    if (rule.contractingRange) Object.assign(entry.evidence,{range,priorRange});
    return {enter:entry.hit && (!rule.contractingRange || range < priorRange),exit:exit.hit,
      entryEvidence:entry.evidence,exitEvidence:exit.evidence};
  });
}

function signalSide(signal) {
  return signal?.enter ? "entry" : signal?.exit ? "exit" : null;
}

// The simulation starts flat at the beginning of the evaluation window.
// An observation can only affect the next available open.
export function evaluateStrategy(candles, plan, exchangeZone = "UTC") {
  const windowStart = plan.dateRange ? Date.parse(plan.dateRange.from)/1000 : null;
  const end = plan.dateRange ? Date.parse(plan.dateRange.to)/1000 : Infinity;
  const history = candles.filter(bar => bar.complete === true && bar.time <= end);
  const rule = strategyRule(plan), conditions = conditionsFor(plan);
  if (history.length < rule.warmup + 1) throw fault(422, "Too few completed candles to evaluate this rule.");
  const first = windowStart === null ? Math.max(rule.warmup, history.length-plan.bars) : history.findIndex(b=>b.time>=windowStart);
  if (first < 0) throw fault(422,"No completed candles fell inside the requested dates.");
  if (first < rule.warmup || history.length-first > 1000)
    throw fault(422,"The requested dates exceed available warm-up history or the 1,000-bar test window. Choose a shorter window.");
  const signals = plan.strategy === "custom" ? customSignals(history,conditions,rule.warmup) : strategySignals(history,plan.strategy);
  const last = history.at(-1), boundary = signals.at(-1);
  const series = history.slice(first).map(({ time, open, high, low, close, volume }, index) => {
    const observation = signals[first + index];
    const signal = signalSide(observation);
    const signalEvidence = signal && (plan.strategy === "custom" ? observation[signal + "Evidence"] : plan.strategy === "rsi" ? {
      indicator: "rsi14", previousTime: history[first + index - 1].time,
      previousValue: observation.before, value: observation.value,
      threshold: signal === "entry" ? 30 : 70,
    } : {
      indicator: "donchian", lookback: signal === "entry" ? 20 : 10,
      level: signal === "entry" ? observation.upper : observation.lower,
    });
    return {
      time, open, high, low, close, complete: true,
      ...(Number.isFinite(volume) && volume >= 0 ? { volume } : {}),
      ...(signal ? { signal, signalEvidence } : {}),
    };
  });
  const candleContext = history.slice(Math.max(0, first - candleContextBars), first)
    .map(({ time, open, high, low, close }) => ({ time, open, high, low, close, complete: true }));
  const triggerIndex = plan.mode === "screen" ? series.findLastIndex(point => point.signal) : -1;
  const trigger = series[triggerIndex];
  const lastTrigger = trigger && { time:trigger.time, signal:trigger.signal, close:trigger.close,
    signalEvidence:trigger.signalEvidence, barsAgo:series.length - triggerIndex - 1 };
  const sample = { from: history[first].time, to: last.time, bars: history.length-first, warmupBars: first,
    close: last.close, signal: boundary.enter ? "Entry signal" : boundary.exit ? "Exit signal" : "No new signal",
    evidence: boundary, series, candleContext, ...(plan.mode === "screen" && {lastTrigger:lastTrigger || null}) };
  if (plan.mode === "screen") return sample;
  let cash = 1, units = 0, peak = 1, maxDrawdown = 0, entry = null;
  const trades = [], fee = plan.feeBps / 10000;
  const slip = (plan.slippageBps || 0) / 10000;
  const buyHoldCost = series[0].open * (1 + slip) * (1 + fee);
  const fixedUnits = plan.sizing ? plan.sizing.units / plan.sizing.capital : null;
  const benchmarkUnits = fixedUnits ?? 1 / buyHoldCost;
  const benchmarkCash = fixedUnits == null ? 0 : 1 - benchmarkUnits * buyHoldCost;
  if (benchmarkCash < -1e-12) throw fault(422,"Starting capital cannot fund the requested benchmark position.");
  let skippedEntries = 0, benchmarkPeak = 1, benchmarkDrawdown = 0;
  for (const [index, point] of series.entries()) {
    const previous = series[index - 1];
    const due = entry && conditions.exit.kind === "hold" && index - entry.index >= conditions.exit.bars;
    if (!entry && previous?.signal === "entry") {
      const price = point.open * (1 + slip);
      const target = fixedUnits ?? cash / (price * (1 + fee));
      const outlay = target * price * (1 + fee);
      if (outlay > cash + 1e-12) skippedEntries++;
      else {
        point.fill = "entry";
        point.fillPrice = price;
        entry = {signalTime:previous.time, time:point.time, price, equity:cash, outlay, index};
        units = target;
        cash = fixedUnits == null ? 0 : Math.max(0,cash-outlay);
      }
    } else if (entry && (due || previous?.signal === "exit")) {
      point.fill = "exit";
      const price = point.open * (1 - slip);
      point.fillPrice = price;
      cash += units * price * (1 - fee);
      const pnl = realizedPnl(cash, entry.equity);
      trades.push({ entryTime: entry.time, entryPrice: entry.price, entrySignal: entry.signalTime,
        exitTime: point.time, exitPrice: price, exitSignal: previous.time,
        returnPct: (pnl / entry.outlay) * 100, realizedPnlPct: pnl * 100 });
      entry = null;
      units = 0;
    }
    const equity = cash + units * point.close;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, 1 - equity / peak);
    // Unit capital at the first open represents the benchmark index of 100.
    // Both reported series mark the same observed close after any open fill.
    point.equityPct = (equity - 1) * 100;
    const benchmarkEquity = benchmarkCash + benchmarkUnits * point.close;
    point.buyHoldPct = (benchmarkEquity - 1) * 100;
    benchmarkPeak = Math.max(benchmarkPeak, benchmarkEquity);
    benchmarkDrawdown = Math.max(benchmarkDrawdown, 1 - benchmarkEquity / benchmarkPeak);
  }
  const final = series.at(-1);
  const openPositionMark = entry && {
    time: final.time, close: final.close, entryFeeBps: plan.feeBps,
    grossReturnPct: (final.close / entry.price - 1) * 100,
    returnPct: ((units * final.close) / entry.outlay - 1) * 100,
  };
  return { ...sample, returnPct: final.equityPct, buyHoldPct: final.buyHoldPct, buyHoldDrawdownPct: benchmarkDrawdown * 100,
    maxDrawdownPct: maxDrawdown * 100, trades, skippedEntries,
    openPosition: entry && { time: entry.time, price: entry.price, signalTime: entry.signalTime },
    openPositionMark,
    metrics: backtestMetrics(trades, plan.interval, exchangeZone),
  };
}

export async function runStrategy(input, dependencies, timestamp = Date.now()) {
  const { getKey, getPlan, query, reserve, archive, runStore = localRuns, signal } = dependencies;
  signal?.throwIfAborted();
  const plan = validatePlan(input);
  if (plan.strategy === "equityHighVolume") {
    const result = await runEquityHighVolume(plan, dependencies, timestamp);
    signal?.throwIfAborted();
    const run = { ...result, id: randomUUID(), plan };
    runStore.save(run);
    return run;
  }
  const rule = strategyRule(plan);
  const { entry, exit } = conditionsFor(plan);
  const rsiPeriod = Math.max(entry.kind === "rsi" ? entry.period : 0, exit.kind === "rsi" ? exit.period : 0);
  // Wilder's old averages decay by (1 - 1 / period) at each step. Request more
  // pre-window history for recursive rules while keeping the minimum seed and evaluation window.
  const extraWarmup = rsiPeriod ? Math.max(250, 17 * rsiPeriod) : 0;
  const outputsize = String((plan.dateRange ? 1000 : plan.bars) + rule.warmup + extraWarmup + 1);
  const asOf = Math.floor(timestamp / 1000);
  if (plan.dateRange && plan.dateRange.to > new Date(timestamp).toISOString().slice(0,10))
    throw fault(400,"The end date is in the future. Choose an available historical end date.");
  // A date-only provider end time can omit trading on that date. Fetch through
  // the next midnight and let the evaluation window enforce the inclusive end.
  const providerEnd = plan.dateRange
    ? new Date(Date.parse(plan.dateRange.to) + 86_400_000).toISOString().slice(0, 10)
    : null;
  const archived = new Map();
  if (archive && plan.dateRange) {
    for (const symbol of plan.symbols) {
      signal?.throwIfAborted();
      const entry = await archive(symbol, plan.interval, plan.dateRange, rule.warmup + extraWarmup);
      if (entry) archived.set(symbol, entry);
    }
  }
  let key, tier;
  if (archived.size < plan.symbols.length) {
    signal?.throwIfAborted();
    key = await getKey();
    signal?.throwIfAborted();
    if (key) tier = (await getPlan(key)).plan;
    else if (!archived.size) throw fault(409, "Connect a Twelve Data feed to run this research.");
  }
  const rows = [], queries = [];
  for (const symbol of plan.symbols) {
    signal?.throwIfAborted();
    try {
      const params = { ...instrumentParams(symbol), interval: intervals[plan.interval], timezone: "UTC",
        order: "asc", outputsize,
        ...(providerEnd ? { end_date: providerEnd } : {}), adjust:"splits" };
      const saved = archived.get(symbol);
      if (!saved && !key) throw fault(409, "This listing needs a Twelve Data connection.");
      if (!saved) queries.push({ symbol, method:"GET", endpoint:"/time_series", params });
      const raw = saved?.raw ?? await query(key, "time_series", params, () => reserve(key, tier, 1));
      signal?.throwIfAborted();
      const zone = raw.meta?.exchange_timezone || "UTC";
      const candidates = providerRows(raw, plan.interval).map(bar => ({ ...bar, complete: true }));
      const history = closedBy(candidates, plan.interval, asOf, zone);
      const label = (value) => typeof value === "string" ? value.slice(0, 128) : "";
      const type = label(raw.meta?.type), mic = label(raw.meta?.mic_code);
      rows.push({ symbol, ...(saved && { historySource: saved.historySource }), exchange: label(raw.meta?.exchange), currency: label(raw.meta?.currency),
        ...(type && {type}), ...(mic && {mic}), ...evaluateStrategy(history, plan, zone) });
    } catch (error) {
      signal?.throwIfAborted();
      const { status, message } = error || {};
      rows.push({ symbol, error: status && message ? message : "The provider could not supply usable candle history." });
      if (status === 429 || status === 401) {
        const reason = status === 429 ? "provider credit limit" : "provider sign-in error";
        for (const skipped of plan.symbols.slice(rows.length))
          rows.push({ symbol: skipped, error: "Skipped after the " + reason + "." });
        break;
      }
    }
  }
  signal?.throwIfAborted();
  const run = { id: randomUUID(), asOf, source: "Twelve Data", plan, rule: { name:rule.name, entry:rule.entry, exit:rule.exit, source:rule.source }, rows, queries };
  runStore.save(run);
  return run;
}
