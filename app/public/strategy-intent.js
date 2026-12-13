import { marketAliases as aliases } from "./analyst-market.js";
import { intervals } from "./chart-tools.js";
import { strategies, universes } from "./strategy-catalog.js";
import { normalizeRules, normalizeWindow } from "./strategy-rules.js";

const defaultPlan = { interval: 1440, bars: 250, feeBps: 0 };
const modes = ["screen", "backtest"];
const modePattern = /\b(back[ -]?tests?|screen(?:ings?|s)?|scan(?:s|ning)?)\b/gi;
const strategyPatterns = {
  channel: /\b(?:donchian(?:\s+(?:channels?|breakouts?)){0,2}|channel[ -]breakouts?|breakouts?)\b/gi,
  rsi: /\b(?:(?:wilder['’]s\s+)?rsi(?:[ -]+(?:recovery|rebound|momentum))?|relative strength index(?: recovery)?)\b/gi,
};
const namedSma = /\b(?:sma|simple moving average) crossover\b/gi;
const ranges = /^(?:enter|buy) after a close above the highest high of the (?:preceding|prior|previous) (\d+) (?:bars|candles)\. (?:exit|sell) after a close below the lowest low of the (?:preceding|prior|previous) (\d+) (?:bars|candles)[.!?]?$/i;
const average = "(?:the )?(?:(\\d+)[- ](?:bar|candle|period) SMA|SMA\\((\\d+)\\))";
const averages = new RegExp(`^(?:enter|buy) when ${average} crosses above ${average}\\. (?:exit|sell) when ${average} crosses below ${average}[.!?]?$`, "i");
const screenReport = /^(?:show|report) (?:the signal at the latest completed close and its date|which markets triggered on the latest completed close|the latest signal and (?:rsi readings|sma readings|prior channel levels|the dated signal history))[.!?]$/i;
const backtestReport = /^(?:fill at the next available open|compare return and maximum drawdown with buy and hold|(?:show|report) (?:net return and profit factor|the dated signals and next-open fills in the trade log|net return, maximum drawdown and the trade log|profit factor and the trade log))[.!?]$/i;
const numbers = { one: 1, two: 2, four: 4, five: 5, eight: 8, fifteen: 15, thirty: 30, "forty-five": 45 };
const periods = "minutes?|mins?|hours?|hrs?|days?|weeks?|months?|min|[mhdw]";
const timeframe = `daily|weekly|monthly|hourly|(?:\\d+|${Object.keys(numbers).join("|")})[ -]*(?:${periods})`;
const intervalPattern = new RegExp(`(?<![\\p{L}\\p{N}.@:/_-])(${timeframe})(?![\\p{L}\\p{N}@:/_-])`, "giu");
const barPattern = new RegExp(`\\b(\\d[\\d,]*(?:\\.\\d+)?)\\s+(?=(?:(?:closed|completed|historical)\\s+)?(?:(?:${timeframe})\\s+)?(?:bars|candles)\\b)`, "gi");
const feePattern = /(?:(?:fees?|commissions?|costs?)\s+(?:of\s+)?)?(-?\d+(?:\.\d+)?)\s*[- ]?\s*(bps?|basis[ -]points?)\b(?:\s+(?:in\s+)?(?:fees?|commissions?|costs?))?(?:\s+per[ -]side)?/gi;
const zeroFeePattern = /\b(?:zero|no) (?:fees?|commissions?)\b(?:\s+per[ -]side)?|\b(?:fee|commission)[ -]free\b/gi;
const historicalDates = /\b(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[\/-]\d{1,2}(?:[\/-]\d{2,4})?)\b|\b(?:since|until|between|as of|starting|ending|from\s+\d{4}|in\s+(?:19|20)\d{2}|year to date|ytd|year-to-date)\b|\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+\d/i;
const customRules = /\b(?:thresholds?|stop[ -]?loss(?:es)?|trailing[ -]?stop|take[ -]?profit|leverage|slippage|sizing|position size|shares per trade|risk per trade|short[ -]only|long[ -]short|short selling|short bias|buy when|sell when|enter at|exit at|entry fee|exit fee|round[ -]trip|dividends?|spread)\b|[<>]|\b(?:rsi|donchian)\s*(?:above|below|under|at\s+\d|of\s+\d)/i;
const followUpPattern = /\b(?:instead|same|again|rerun|repeat|switch|try|keep|change|make it|turn it into|what about|also|add|include|use)\b/i;
const additivePattern = /\b(?:add|include|alongside|as well|also include|also add)\b/i;
const nifty500 = /\bnifty[\s–—‑-]*500\b/i;
const screenScope = /\b(?:\d+[\s–—‑-]*(?:weeks?|wks?)|weekly highs?|all[ -]time highs?|near[- ]highs?|ltp|volume|rvol)\b/i;
const researchFeedback = /\b(?:schema|error message|got an error|returned an error|i (?:asked|tried|entered|typed))\b|^\s*(?:(?:can|could) you explain )?(?:why (?:did|does|is|was)|how (?:do i|does|can i)|what (?:does|is))\b/i;
const withinHigh = /\b(?:within|up to|at most|no more than)\s+(\d+(?:\.\d+)?)\s*(?:%|per ?cent\b)\s+(?:of|below|from)\s+(?:(?:their|its|the)\s+)*(\d+)[ -]*(?:weeks?|wks?)[ -]+(?:highs?|peaks?)\b/i;
const volumeMinimum = /(?:\b(?:at least|no less than|a minimum of|greater than or equal to)\s*|[≥]\s*|>=\s*)(\d+(?:\.\d+)?)\s*(?:times\b|x\b|×)\s*(?:of\s+)?/i;
const averageVolume = /^(?:(?:its|their|the|prior|last|previous|preceding)\s+)*(?:(\d+)[ -]*(?:trading[ -]+)?(?:days?|sessions?)(?:['’])?\s+(?:average|mean|avg\.?)\s+volume|(?:average|mean|avg\.?)\s+volume\s+(?:over|of|for)\s+(?:(?:the|prior|last|previous|preceding)\s+)*(\d+)\s*(?:trading\s+)?(?:days?|sessions?))\b/i;
const latestNseSession = /\b(?:last|latest|most recent)\s+(?:completed|closed)\s+(?:nse\s+)?(?:session|trading day|daily close)\b/i;
const screenPhrasing = new Set(("a across all also and are as at avg by can close closing code compare completed constituents " +
  "current daily date day days end exact filter find for from give high highs i in include india indian is its last latest list ltp " +
  "me mean members most names near nse now of on only please prepare price prices report request recent relative return rvol run scan screen " +
  "session sessions shares show stock stocks symbol symbols that the their these ticker tickers times to today trading traded trades " +
  "trade volume want were what where which whose will with would you percents percentage distance ranking rank ranked closest below " +
  "this next use per check average look using just matching matches qualifying result results display sort sorted order ordered multiple").split(" "));

export function isNiftyScreenFeedback(question) {
  return typeof question === "string" && nifty500.test(question) && researchFeedback.test(question);
}

export function isNiftyHighVolumeRequest(question) {
  return typeof question === "string" && nifty500.test(question) &&
    (screenScope.test(question) || /\b(?:screen|find|filter|list|scan)\b/i.test(question)) &&
    !isNiftyScreenFeedback(question);
}

export function planNiftyHighVolume(question) {
  if (!isNiftyHighVolumeRequest(question)) return null;
  const text = question.replace(/[–—‑]/g, "-").replace(/[‘’]/g, "'").replace(/\s+/g, " ");
  if (/\b(?:back[ -]?test|simulate|entry|exit|hold for|take[ -]?profit|stop[ -]?loss)\b/i.test(text))
    return { error: "These are screen filters for today’s NSE session. For a backtest, specify a tradable entry, exit, and historical test period." };
  if (/\b(?:excluding|except|rsi|macd|ema|sma|market cap|dividend|yesterday|ytd|intraday|live only|real[ -]time only)\b|\b\d{4}-\d{2}-\d{2}\b/i.test(text))
    return { error: "Use the two Nifty 500 filters together for today or the latest completed NSE session: distance from the high and volume relative to its prior average." };
  if (/\b(?:rank|sort|order)(?:ed)?\s+by\s+(?!(?:relative volume|rvol|volume multiple)\b)/i.test(text))
    return { error: "This screen ranks by relative volume, then by distance to the high." };
  const high = withinHigh.exec(text);
  const volume = /\b(?:volumes?|rvol)\b/i.test(text);
  const minimum = volumeMinimum.exec(text);
  const average = minimum && averageVolume.exec(text.slice(minimum.index + minimum[0].length));
  if (!high || !volume || !average)
    return { error: "Specify a distance from the high and an inclusive volume minimum, such as within 5% of the 52-week high and at least 1.5 times the 20-day average volume.",
      rewrite: !/\b(?:strictly|more than|greater than|higher than|above|under|less than|lower than|fewer than|at most)\b|[<>](?!=)/i.test(text.replace(high?.[0] ?? "", "")) };
  const remainder = text.replace(high[0], "").replace(minimum[0] + average[0], "");
  if (/\bor\b|\b(?:within|above|higher than|lower than|greater than|less than|at least|no more than|min(?:imum)?|max(?:imum)?)\b|[<>≥≤]/i.test(remainder))
    return { error: "Use an inclusive price distance and volume minimum as the two required filters in this screen." };
  const withinPct = Number(high[1]), highWeeks = Number(high[2]);
  const volumePeriod = Number(average[1] ?? average[2]), minVolumeMultiple = Number(minimum[1]);
  if (!(withinPct >= 0 && withinPct < 100) || highWeeks < 1 || highWeeks > 52 || !Number.isInteger(volumePeriod) ||
      volumePeriod < 2 || volumePeriod > 200 || !(minVolumeMultiple > 0 && minVolumeMultiple <= 100))
    return { error: "Use a high from 1 to 52 weeks, distance under 100%, average over 2 to 200 sessions, and a positive volume multiple up to 100." };
  const latest = latestNseSession.test(text);
  if (latest && /\btoday(?:'s)?\b/i.test(text))
    return { error: "Choose today’s NSE session or the latest completed NSE session." };
  const extra = remainder.replace(nifty500, "").replace(latestNseSession, "").toLowerCase().replace(/\b(today|session|stock)'s\b/g, "$1")
    .match(/[a-z0-9]+/g)?.find(word => !screenPhrasing.has(word));
  if (extra) return { error: "I couldn't apply “" + extra + "” to the Nifty 500 screen. It supports distance from the high and relative volume." };
  return { plan: { mode:"screen", strategy:"equityHighVolume", universe:"NIFTY500",
    highWeeks, withinPct, volumePeriod, minVolumeMultiple, session:latest ? "latest" : "today" } };
}

const baskets = {
  ...universes, cryptos: universes.crypto, fx: universes.forex, equities: universes.stocks,
};
const currencies = new Set("USD EUR JPY GBP CHF CAD AUD NZD CNY CNH SEK NOK DKK SGD HKD MXN ZAR PLN TRY IDR INR AED SAR THB KRW BRL MYR CLP PHP".split(" "));
const knownVenues = "NASDAQ|NYSE|AMEX|ARCA|BATS|TSX|XNAS|XNYS|XASE|ARCX|XLON|XTSE|XETR|XHKG|XASX|XTKS|NSE|BSE|LSE|ASX|TSE|SIX";
const mic = /^(?:X[A-Z0-9]{3}|ARCX)$/;
const singleSymbol = /^[A-Z0-9.^=_!+&*#$-]{1,64}$/;
const pair = /^[A-Z0-9.^=+&-]{1,24}\/[A-Z0-9.^=+&-]{1,24}$/i;
const venue = /^[\p{L}\p{N} ._&()-]{1,60}$/u;
const wording = new Set(("a an the please can could would you me my for on over across with using use in last past recent latest " +
  "bar bars candle candles timeframe timeframes interval intervals closed completed historical per side each " +
  "and at to symbol symbols ticker tickers try instead same again rerun repeat switch keep change " +
  "make it turn into what about also add include alongside as well run test then only this those them but").split(" "));

function minutes(text) {
  const match = new RegExp(`^(\\d+|${Object.keys(numbers).join("|")})[ -]*(${periods})$`, "i").exec(text);
  if (!match) return { daily: 1440, weekly: 10080, monthly: 43200, hourly: 60 }[text.toLowerCase()];
  const [, amount, rawUnit] = match;
  const unit = rawUnit.toLowerCase();
  const multiplier = rawUnit === "M" || unit.startsWith("month") ? 43200
    : unit[0] === "w" ? 10080 : unit[0] === "d" ? 1440 : unit[0] === "h" ? 60 : 1;
  return (numbers[amount.toLowerCase()] ?? Number(amount)) * multiplier;
}

function symbolList(text) {
  const venueAfter = new RegExp(`([A-Z0-9.^_=/-]+)\\s+on\\s+(${knownVenues})\\b`, "gi");
  text = text.replace(venueAfter, (_, symbol, exchange) => symbol + ":" + exchange);
  text = text.replace(/([:@])"([^"\n]+)"/g, (_, separator, exchange) => separator + exchange.replaceAll(" ", "\u00a0"));
  const tokens = text.replace(/[,;]/g, " and ").split(/[ \t\r\n\[\]`]+/u);
  const symbols = [];
  let explicitSymbolList = false;
  let expectSymbol = false;
  for (const word of tokens) {
    const token = word.replace(/^["'(]+|["'.!?):]+$/g, "");
    const lower = token.toLowerCase();
    if (!token) continue;
    if (wording.has(lower)) {
      if (["on", "symbol", "symbols", "ticker", "tickers"].includes(lower)) {
        explicitSymbolList = true;
        expectSymbol = true;
      }
      if (lower === "and") expectSymbol = explicitSymbolList;
      if (["for", "with", "using", "over"].includes(lower)) {
        explicitSymbolList = false;
        expectSymbol = false;
      }
      continue;
    }
    if (Object.hasOwn(baskets, lower)) symbols.push(...baskets[lower]);
    else if (Object.hasOwn(aliases, lower)) symbols.push(aliases[lower]);
    else {
      const upper = token.toUpperCase();
      const qualified = /^([^@:]+)([@:])([^@:]+)$/.exec(token);
      if (qualified && (singleSymbol.test(qualified[1].toUpperCase()) || pair.test(qualified[1])) && venue.test(qualified[3].replaceAll("\u00a0", " "))) {
        const [, ticker, separator, exchange] = qualified;
        const normalized = ticker.toUpperCase();
        const listing = exchange.replaceAll("\u00a0", " ");
        if (separator === ":" && new RegExp(`^(?:${knownVenues})$`, "i").test(ticker) && singleSymbol.test(listing.toUpperCase()))
          symbols.push(listing.toUpperCase() + (mic.test(normalized) ? "@" : ":") + normalized);
        else symbols.push(normalized + separator + (separator === "@" ? listing.toUpperCase() : listing));
      } else if (pair.test(token)) symbols.push(upper);
      else if (upper.length === 6 && currencies.has(upper.slice(0, 3)) && currencies.has(upper.slice(3)))
        symbols.push(upper.slice(0, 3) + "/" + upper.slice(3));
      else if ((/^\d{4,6}$/.test(token) && expectSymbol) || (singleSymbol.test(upper) && /[A-Z]/.test(upper) &&
        (token === upper || (expectSymbol && /^[a-z]{1,5}$/.test(token))))) symbols.push(upper);
      else return { error: `I couldn't use “${token}” as a research setting. Use one of the listed rules, ticker symbols, a candle interval, and a fee in basis points per side.` };
    }
    expectSymbol = false;
  }
  return { symbols };
}

export function refersToPreviousPlan(question) {
  return followUpPattern.test(question);
}

export function planFromPrompt(question, mode, previousPlan) {
  if (typeof question !== "string" || !question.trim() || question.length > 2000)
    return { error: "Enter a strategy request of up to 2,000 characters." };
  const screen = planNiftyHighVolume(question);
  if (screen) return screen.plan ? { plan: screen.plan } : { error: screen.error };
  let text = question.trim().replace(/[–—]/g, "-").replace(/\s+/g, " ");
  const statements = text.split(/(?<=[.!?]) /);
  const reportModes = new Set();
  while (statements.length > 1) {
    const tail = statements.at(-1);
    const reportMode = screenReport.test(tail) ? "screen" : backtestReport.test(tail) ? "backtest" : "";
    if (!reportMode) break;
    reportModes.add(reportMode);
    statements.pop();
  }
  text = statements.join(" ");
  let describedStrategy, rules;
  const split = /[.!?] (?=(?:enter|buy)\b)/i.exec(text);
  if (split) {
    const description = text.slice(split.index + split[0].length);
    const range = ranges.exec(description), sma = averages.exec(description);
    const fold = value => value.toLowerCase().replaceAll("’", "'");
    const rsi = strategies.rsi;
    if (range) {
      const entry = Number(range[1]), exit = Number(range[2]);
      describedStrategy = "channel";
      if (entry !== 20 || exit !== 10) rules = { entry:{kind:"donchian", period:entry}, exit:{kind:"donchian", period:exit} };
    } else if (sma) {
      const condition = offset => ({kind:"smaCross", fast:Number(sma[offset] ?? sma[offset + 1]), slow:Number(sma[offset + 2] ?? sma[offset + 3])});
      describedStrategy = "custom";
      rules = { entry:condition(1), exit:condition(5) };
    } else if (fold(description) === fold(`${rsi.entry} ${rsi.exit}`)) describedStrategy = "rsi";
    if (describedStrategy) text = text.slice(0, split.index + 1);
  }
  if (rules) {
    try { rules = normalizeRules(rules); }
    catch (error) { return { error: error.message }; }
  }
  let dateRange;
  const window = /\b(?:from|between)\s+(\d{4}-\d{2}-\d{2})\s+(?:through|to|and)\s+(\d{4}-\d{2}-\d{2})\b/i.exec(text);
  if (window) {
    try { dateRange = normalizeWindow({ from: window[1], to: window[2] }); }
    catch (error) { return { error: error.message }; }
    text = text.replace(window[0], " ");
  }
  if (historicalDates.test(text) || /\b(?:last|past|over)\s+(?:\d+|one|two|three|four|five)\s+(?:days?|weeks?|months?|years?)\b(?!\s+(?:bars|candles))/i.test(text))
    return { error: "Use a candle count, or specify daily trading dates as “from YYYY-MM-DD to YYYY-MM-DD”." };
  if (customRules.test(text))
    return { error: "The listed strategies use fixed entry, exit and sizing rules. Choose Donchian breakout or RSI recovery and give fees in basis points per side." };
  if (/\bor\b/.test(text)) return { error: "Choose one rule and interval, and list every symbol you want to include." };
  if (/\b(?:watchlist|portfolio|my list|all stocks|all crypto|all forex)\b/i.test(text))
    return { error: "Name up to six symbols or use one of the example baskets." };

  const followUp = previousPlan && refersToPreviousPlan(text);
  const additive = followUp && additivePattern.test(text);
  const prior = followUp ? previousPlan : {};
  const take = (pattern, value) => {
    const values = new Set();
    text = text.replace(pattern, (...args) => { values.add(value(...args)); return " "; });
    return [...values];
  };
  const requestedModes = take(modePattern, (match) => /^back/i.test(match) ? "backtest" : "screen");
  if (requestedModes.length > 1) return { error: "Choose either a screen or a backtest for this run." };
  const chosenMode = requestedModes[0] ?? prior.mode ?? mode;
  if (!modes.includes(chosenMode)) return { error: "Choose Screen or Backtest." };
  if ([...reportModes].some(reportMode => reportMode !== chosenMode))
    return { error: "Match the requested report metrics to the screen or backtest." };

  const requestedStrategies = Object.keys(strategies).filter((name) => take(strategyPatterns[name], () => name).length);
  if (take(namedSma, () => true).length) requestedStrategies.push("custom");
  if (requestedStrategies.length > 1) return { error: "Choose one strategy per run." };
  if (describedStrategy && requestedStrategies.length && requestedStrategies[0] !== describedStrategy)
    return { error: "The named strategy and the entry and exit rules disagree." };
  const strategy = rules ? "custom" : describedStrategy ?? requestedStrategies[0] ?? prior.strategy;
  if (!Object.hasOwn(strategies, strategy) && !rules)
    return { error: "Choose Donchian breakout, RSI recovery, or give the SMA periods and entry and exit crossings." };

  const bars = take(barPattern, (_, count) => /^\d+$|^\d{1,3}(?:,\d{3})+$/.test(count) ? Number(count.replaceAll(",", "")) : NaN);
  if (bars.length > 1 || bars.some((count) => !Number.isInteger(count) || count < 2 || count > 1000))
    return { error: "Choose one candle count from 2 to 1,000." };
  const requestedIntervals = take(intervalPattern, minutes);
  if (requestedIntervals.length > 1 || requestedIntervals.some((interval) => !Object.hasOwn(intervals, interval)))
    return { error: "Choose one supported interval, such as 15 minutes, 1h, 4h, daily, weekly, or monthly." };

  const interval = requestedIntervals[0] ?? prior.interval ?? defaultPlan.interval;
  if (dateRange && (bars.length || interval !== 1440))
    return { error: "A dated research window uses daily candles. Give dates or a candle count for the window." };

  const fees = take(feePattern, (_, amount) => Number(amount));
  if (take(zeroFeePattern, () => 0).length && !fees.includes(0)) fees.push(0);
  if (fees.length > 1 || fees.some((fee) => !Number.isFinite(fee) || fee < 0 || fee > 100))
    return { error: "Choose one fee from 0 to 100 basis points per side." };

  const target = symbolList(text);
  if (target.error) return target;
  const symbols = [...new Set(additive ? [...(prior.symbols ?? []), ...target.symbols]
    : target.symbols.length ? target.symbols : (prior.symbols ?? []))];
  if (!symbols.length || symbols.length > 6) return { error: "Choose one to six market symbols." };
  return { plan: {
    mode: chosenMode, strategy, symbols,
    interval,
    ...(dateRange && {dateRange}),
    bars: bars[0] ?? prior.bars ?? defaultPlan.bars,
    feeBps: fees[0] ?? prior.feeBps ?? defaultPlan.feeBps,
    ...(rules && {rules}),
  } };
}
