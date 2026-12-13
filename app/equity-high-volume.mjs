import { nifty500Universe } from "./nifty500-universe.mjs";
import { fault } from "./provider.mjs";

const dayMs = 86_400_000;
const offsetMinutes = 330;
const timeZone = "Asia/Kolkata";
const batchSize = 20;
const historySize = 270;
const historyDays = 399;
const maxKeyStates = 2;
const maxSessionStates = 2;
const sessions = new WeakMap();
const regularHours = { opens: 9 * 60 + 15, closes: 15 * 60 + 30, dailyComplete: 16 * 60 + 15 };
const calendarSources = [
  "https://nsearchives.nseindia.com/content/circulars/CMTR65587.pdf",
  "https://nsearchives.nseindia.com/content/circulars/CMTR71775.pdf",
  "https://nsearchives.nseindia.com/content/circulars/CMTR72260.pdf",
  "https://nsearchives.nseindia.com/content/circulars/CMTR65729.pdf",
  "https://nsearchives.nseindia.com/content/circulars/CMTR70319.pdf",
  "https://nsearchives.nseindia.com/content/circulars/CMTR72349.pdf",
  "https://archives.nseindia.com/content/circulars/CMTR76941.pdf",
];
const marketSources = {
  quote: "https://twelvedata.com/docs/market-data/quote",
  daily: "https://twelvedata.com/docs/market-data/time-series",
  venue: "https://twelvedata.com/exchanges/xnse?group=reference",
};
// NSE Capital Market circulars. Days with official special trading are listed separately.
const holidays = new Map([
  ["2025", new Set("02-26 03-14 03-31 04-10 04-14 04-18 05-01 08-15 08-27 10-02 10-22 11-05 12-25".split(" "))],
  ["2026", new Set("01-15 01-26 03-03 03-26 03-31 04-03 04-14 05-01 05-28 06-26 09-14 10-02 10-20 11-10 11-24 12-25".split(" "))],
]);
const specialSessions = new Map([
  ["2025-02-01", regularHours],
  ["2025-10-21", { opens: 13 * 60 + 45, closes: 14 * 60 + 45, dailyComplete: 15 * 60 + 15 }],
  ["2026-02-01", regularHours],
  ["2026-11-08", { opens: 14 * 60 + 20, closes: 15 * 60 + 35, dailyComplete: 16 * 60 + 15 }],
]);
const reasons = {
  "no-session": "The NSE equity market has no session on this date.",
  "pre-open": "Today's NSE equity session has yet to open.",
  "calendar-unavailable": "The NSE equity session calendar is unavailable for this date.",
  "awaiting-close": "The NSE is still processing the day's closing trades.",
  "connection-unavailable": "A Twelve Data connection with NSE access is required.",
  "provider-access": "The provider account cannot supply NSE equity data.",
  "provider-unavailable": "Twelve Data could not complete the request.",
  "credit-limit": "The available provider credit budget was reached.",
  "quote-unavailable": "The provider did not return a usable quote.",
  "session-unavailable": "The provider has yet to publish an observation for the requested NSE session.",
  "intraday-unavailable": "The provider did not supply a current-session intraday price with share volume.",
  "listing-unverified": "The provider response could not be verified as the requested NSE listing.",
  "volume-unavailable": "The provider did not return share volume for the requested NSE session.",
  "history-unavailable": "The provider did not return usable daily history.",
  "prior-volumes-unavailable": "One or more of the required prior NSE sessions lack usable share volume.",
  "high-unavailable": "The requested calendar-week high could not be verified.",
};

export function validateEquityScreen(input) {
  const { mode, strategy, universe, highWeeks, withinPct, volumePeriod, minVolumeMultiple, session = "today" } = input || {};
  const fields = ["mode", "strategy", "universe", "highWeeks", "withinPct", "volumePeriod", "minVolumeMultiple", "session"];
  if (mode !== "screen" || strategy !== "equityHighVolume" || universe !== "NIFTY500" || Object.keys(input).some(key => !fields.includes(key)))
    throw fault(400, "Choose the Nifty 500 high and volume screen.");
  if (!Number.isInteger(highWeeks) || highWeeks < 1 || highWeeks > 52)
    throw fault(400, "Choose a high lookback from 1 to 52 calendar weeks.");
  if (!Number.isFinite(withinPct) || withinPct < 0 || withinPct >= 100)
    throw fault(400, "Choose a distance from the high of at least 0% and below 100%.");
  if (!Number.isInteger(volumePeriod) || volumePeriod < 2 || volumePeriod > 200)
    throw fault(400, "Choose 2 to 200 completed sessions for average volume.");
  if (!Number.isFinite(minVolumeMultiple) || minVolumeMultiple <= 0 || minVolumeMultiple > 100)
    throw fault(400, "Choose a minimum volume multiple above 0 and at most 100.");
  if (!["today", "latest"].includes(session))
    throw fault(400, "Choose today's NSE session or the latest completed session.");
  return { mode, strategy, universe, highWeeks, withinPct, volumePeriod, minVolumeMultiple, session };
}

const dateString = day => new Date(day * dayMs).toISOString().slice(0, 10);
const sessionTime = (day, minute) => day * 86_400 + (minute - offsetMinutes) * 60;
const exchangeDay = seconds => Math.floor((seconds + offsetMinutes * 60) / 86_400);

function dateDay(value) {
  const date = typeof value === "string" && /^\d{4}-\d{2}-\d{2}(?:$|[T ])/.test(value) ? value.slice(0, 10) : "";
  const day = Date.parse(date) / dayMs;
  return Number.isInteger(day) && dateString(day) === date ? day : NaN;
}

function marketHours(day) {
  const date = dateString(day);
  const special = specialSessions.get(date);
  if (special) return special;
  const listedHolidays = holidays.get(date.slice(0, 4));
  if (!listedHolidays) return undefined;
  const weekday = new Date(day * dayMs).getUTCDay();
  return weekday === 0 || weekday === 6 || listedHolidays.has(date.slice(5)) ? null : regularHours;
}

function selectedSession(asOf, session) {
  const today = exchangeDay(asOf);
  const todayHours = marketHours(today);
  if (todayHours === undefined) return { day: today, sessionStatus: "unknown", code: "calendar-unavailable" };
  if (session === "latest") {
    for (let day = today; day >= today - 7; day--) {
      const hours = marketHours(day);
      if (hours === undefined) return { day, sessionStatus: "unknown", code: "calendar-unavailable" };
      if (!hours || asOf < sessionTime(day, hours.closes)) continue;
      const code = asOf < sessionTime(day, hours.dailyComplete) ? "awaiting-close" : null;
      return { day, hours, sessionStatus: "closed", code };
    }
    return { day: today, sessionStatus: "unknown", code: "calendar-unavailable" };
  }
  if (!todayHours) return { day: today, sessionStatus: "no-session", code: "no-session" };
  if (asOf < sessionTime(today, todayHours.opens)) return { day: today, sessionStatus: "pre-open", code: "pre-open" };
  if (asOf < sessionTime(today, todayHours.closes)) return { day: today, hours: todayHours, sessionStatus: "open" };
  const code = asOf < sessionTime(today, todayHours.dailyComplete) ? "awaiting-close" : null;
  return { day: today, hours: todayHours, sessionStatus: "closed", code };
}

function numeric(value) {
  return typeof value === "number" || (typeof value === "string" && value.trim()) ? Number(value) : NaN;
}

function priceOf(value) {
  const price = numeric(value);
  return Number.isFinite(price) && price > 0 ? price : NaN;
}

function sharesOf(value) {
  const shares = numeric(value);
  return Number.isSafeInteger(shares) && shares >= 0 ? shares : NaN;
}

function venueMatches(value, member) {
  const symbol = value?.symbol?.toUpperCase?.().replace(/(?::NSE|@XNSE)$/, "");
  const mic = value?.mic_code?.toUpperCase?.();
  const market = value?.exchange?.trim?.().toUpperCase?.();
  const currency = value?.currency?.toUpperCase?.();
  const isNse = ["NSE", "XNSE", "NATIONAL STOCK EXCHANGE OF INDIA", "NATIONAL STOCK EXCHANGE OF INDIA LIMITED"].includes(market);
  return symbol === member.symbol && (!mic || mic === "XNSE") && (!market || isNse) &&
    (mic === "XNSE" || isNse) && currency === "INR";
}

function readQuote(raw, member, selection, asOf) {
  if (!venueMatches(raw, member)) return { code: "listing-unverified" };
  if (dateDay(raw.datetime) !== selection.day) return { code: "session-unavailable" };
  const price = priceOf(raw.close), high = priceOf(raw.high), volume = sharesOf(raw.volume);
  let priceAsOf = sessionTime(selection.day, selection.hours.closes);
  if (selection.sessionStatus === "open") {
    priceAsOf = numeric(raw.last_quote_at);
    if (!Number.isSafeInteger(priceAsOf) || priceAsOf < sessionTime(selection.day, selection.hours.opens) ||
        priceAsOf > asOf || asOf - priceAsOf > 20 * 60 || !price || !(volume > 0))
      return { code: "intraday-unavailable" };
  }
  if (!price) return { code: "quote-unavailable" };
  const high52 = priceOf(raw.fifty_two_week?.high);
  return { price, high, volume, priceAsOf, high52: high52 ? Math.max(price, high || 0, high52) : NaN };
}

function readHistory(raw, member, end) {
  if (!venueMatches(raw.meta, member) || raw.meta.interval !== "1day") return { code: "listing-unverified" };
  if (!Array.isArray(raw.values)) return { code: "history-unavailable" };
  const highs = new Float64Array(historyDays), volumes = new Float64Array(historyDays);
  const seen = new Set();
  highs.fill(NaN);
  volumes.fill(NaN);
  let close = NaN;
  for (const bar of raw.values) {
    const day = dateDay(bar?.datetime);
    const offset = end - day;
    if (!Number.isInteger(offset) || offset < 0 || offset >= historyDays || !marketHours(day)) continue;
    if (seen.has(offset)) {
      highs[offset] = volumes[offset] = NaN;
      if (offset === 0) close = NaN;
      continue;
    }
    seen.add(offset);
    highs[offset] = priceOf(bar.high);
    volumes[offset] = sharesOf(bar.volume);
    if (offset === 0) close = priceOf(bar.close);
  }
  return seen.size ? { highs, volumes, close } : { code: "history-unavailable" };
}

function calendarWindow(selection, plan) {
  const priorVolumes = [], priorHighs = [];
  const firstHighDay = selection.day - 7 * plan.highWeeks;
  for (let day = selection.day - 1; day >= selection.day - historyDays + 1; day--) {
    if (day < firstHighDay && priorVolumes.length === plan.volumePeriod) break;
    const hours = marketHours(day);
    if (hours === undefined) break;
    if (!hours) continue;
    const offset = selection.day - day;
    if (priorVolumes.length < plan.volumePeriod) priorVolumes.push(offset);
    if (day >= firstHighDay) priorHighs.push(offset);
  }
  return {
    priorVolumes: priorVolumes.length === plan.volumePeriod ? priorVolumes : null,
    priorHighs: marketHours(firstHighDay) === undefined ? null : priorHighs,
    highFrom: dateString(firstHighDay),
  };
}

function restoreKeyState(query, key, sessionDate) {
  let keys = sessions.get(query);
  if (!keys) sessions.set(query, keys = new Map());
  const state = keys.get(key) ?? { days: new Map(), debits: [], block: null };
  keys.delete(key);
  keys.set(key, state);
  if (keys.size > maxKeyStates) keys.delete(keys.keys().next().value);
  const evidence = state.days.get(sessionDate) ?? { intraday: new Map(), eod: new Map(), history: new Map(), prior: new Map() };
  state.days.delete(sessionDate);
  state.days.set(sessionDate, evidence);
  if (state.days.size > maxSessionStates) state.days.delete(state.days.keys().next().value);
  return { state, evidence };
}

const failure = (code, terminal = false) => ({ code, terminal });

function providerFailure(raw, fallback) {
  const status = Number(raw?.statusCode ?? raw?.code ?? raw?.status);
  if (status === 429) return failure("credit-limit", true);
  if (status === 401 || status === 403) return failure("provider-access", status === 401 || raw instanceof Error);
  if (status >= 500 || raw instanceof Error) return failure("provider-unavailable", true);
  return failure(fallback);
}

function batchPayload(raw, member, count) {
  if (raw?.status === "error") return raw;
  if (count === 1 && (raw?.symbol || raw?.meta)) return raw;
  for (const label of [member.symbol, member.symbol + ":NSE", member.listing]) {
    if (Object.hasOwn(raw ?? {}, label)) return raw[label];
  }
}

function createReader({ query, reserve }, key, account, state, evidence, selection, asOf) {
  const cap = Math.min(1000, numeric(account.minuteLimit), numeric(account.dailyLimit) > 0 ? numeric(account.dailyLimit) : Infinity);
  const budget = Number.isFinite(cap) ? Math.max(0, Math.floor(cap) - Math.min(30, Math.floor(cap / 10))) : 0;
  const intraday = selection.sessionStatus === "open";

  return async function readBatch(kind, members) {
    const map = evidence[kind], now = Date.now();
    const misses = members.filter(member => !(map.get(member.symbol)?.expires > now));
    const limited = new Map();
    if (misses.length) {
      state.debits = state.debits.filter(item => now - item.time < 60_000);
      const remaining = Math.max(0, budget - state.debits.reduce((sum, item) => sum + item.credits, 0));
      const block = state.block?.until > now ? state.block : null;
      const acquired = block ? [] : misses.slice(0, remaining);
      for (const member of misses.slice(acquired.length)) limited.set(member.symbol, failure(block?.code ?? "credit-limit", true));
      if (acquired.length) {
        state.debits.push({ time: now, credits: acquired.length });
        const isHistory = kind === "history" || kind === "prior";
        const endpoint = isHistory ? "time_series" : "quote";
        // Bound EOD requests to the selected session. The following midnight includes that day's bar.
        const params = { symbol: acquired.map(member => member.symbol).join(","), exchange: "NSE", mic_code: "XNSE",
          interval: "1day", ...(isHistory ? {
            outputsize: String(historySize), end_date: dateString(selection.day + (intraday ? 0 : 1)) + "T00:00:00", adjust: "splits",
          } : { eod: String(!intraday) }) };
        const fallback = isHistory ? "history-unavailable" : "quote-unavailable";
        const work = Promise.resolve().then(() => query(key, endpoint, params, () => reserve?.(key, account.plan, acquired.length),
          undefined, { cache: false })).catch(error => error);
        for (const member of acquired) {
          const entry = { expires: Infinity };
          entry.task = work.then(raw => {
            const data = batchPayload(raw, member, acquired.length);
            const result = data && data.status !== "error"
              ? (isHistory ? readHistory(data, member, selection.day) : data)
              : providerFailure(data ?? raw, fallback);
            if (result.terminal && !(state.block?.until > now)) state.block = { code: result.code, until: now + 60_000 };
            // An unpublished day or a transient provider error is eligible for another attempt.
            const current = isHistory ? (intraday || Number.isFinite(result.close)) : dateDay(result.datetime) === selection.day;
            entry.expires = Date.now() + (result.code || !current ? 15_000 : intraday && !isHistory ? 25_000 : 30 * 60_000);
            return result;
          });
          map.set(member.symbol, entry);
        }
      }
    }
    return Promise.all(members.map(async member => {
      const result = limited.get(member.symbol) ?? await map.get(member.symbol).task;
      const isQuote = kind === "intraday" || kind === "eod";
      return [member, isQuote && !result.code ? readQuote(result, member, selection, asOf) : result];
    }));
  };
}

const distance = (price, high) => (high - price) / high * 100;
const outsideBand = (distancePct, withinPct) => distancePct - withinPct > Number.EPSILON * 100;

export async function runEquityHighVolume(input, deps, timestamp = Date.now()) {
  const plan = validateEquityScreen(input);
  const asOf = Math.floor(timestamp / 1000);
  if (!Number.isFinite(new Date(timestamp).getTime())) throw fault(400, "The screen needs a valid observation time.");
  const selection = selectedSession(asOf, plan.session);
  const sessionDate = dateString(selection.day);
  const { signal, getKey, getPlan, query, universe = nifty500Universe } = deps;
  const window = calendarWindow(selection, plan);
  const matches = [], unavailable = [], counts = new Map();
  let evaluated = 0;
  const miss = (member, code) => {
    counts.set(code, (counts.get(code) ?? 0) + 1);
    unavailable.push({ symbol: member.symbol, code, reason: reasons[code] });
  };
  const finish = (note, noSession = false) => ({
    kind: "equityHighVolume", plan, asOf, sessionDate, sessionStatus: selection.sessionStatus, timeZone,
    status: noSession ? "no-session" : !evaluated ? "unavailable" : unavailable.length ? "partial" : "complete",
    priceKind: evaluated ? (selection.sessionStatus === "open" ? "last-trade" : "session-close") : null,
    volumeStatus: evaluated ? (selection.sessionStatus === "open" ? "session-to-date" : "complete-session") : null,
    highWindow: { from: window.highFrom, through: sessionDate, weeks: plan.highWeeks },
    dataSource: "Twelve Data", marketSources, calendarSources, universeSource: universe.source,
    matches: matches.sort((a, b) => b.volumeMultiple - a.volumeMultiple || a.distancePct - b.distancePct || a.symbol.localeCompare(b.symbol)),
    coverage: { total: universe.members.length, evaluated, missing: unavailable.length,
      reasons: [...counts].map(([code, count]) => ({ code, reason: reasons[code], count })), unavailable },
    note,
  });
  const failAll = (code, noSession = false) => {
    for (const member of universe.members) miss(member, code);
    const retry = noSession ? " You can explicitly screen the latest completed session." : "";
    return finish(reasons[code] + retry, noSession);
  };
  signal?.throwIfAborted();
  if (selection.code) return failAll(selection.code, ["no-session", "pre-open"].includes(selection.code));
  const key = await getKey();
  signal?.throwIfAborted();
  if (!key) return failAll("connection-unavailable");
  let account;
  try {
    account = await getPlan(key);
  } catch {
    signal?.throwIfAborted();
    return failAll("provider-access");
  }
  signal?.throwIfAborted();
  if (!account?.plan || ["basic", "unconfigured", "unverified"].includes(account.plan)) return failAll("provider-access");
  const { state, evidence } = restoreKeyState(query, key, sessionDate);
  const readBatch = createReader(deps, key, account, state, evidence, selection, asOf);
  const intraday = selection.sessionStatus === "open";
  const useQuote = intraday || plan.highWeeks === 52;
  const pending = [];
  const quotes = new Map();
  const verifyQuote = (member, result) => {
    if (result.code) {
      if (intraday || result.terminal || result.code === "provider-access") miss(member, result.code);
      else pending.push(member);
      return;
    }
    const high = plan.highWeeks === 52 ? result.high52 : NaN;
    // A verified miss on either rule is sufficient to exclude the listing.
    if (high && outsideBand(distance(result.price, high), plan.withinPct)) {
      evaluated++;
      return;
    }
    quotes.set(member.symbol, result);
    pending.push(member);
  };
  const listingMembers = universe.members.filter(member => {
    if (!member.ambiguousSymbol) return true;
    miss(member, "listing-unverified");
    return false;
  });
  if (useQuote && listingMembers.length) {
    const probe = listingMembers.find(member => member.symbol === "RELIANCE") ?? listingMembers[0];
    const quoteKind = intraday ? "intraday" : "eod";
    const [[, sample]] = await readBatch(quoteKind, [probe]);
    signal?.throwIfAborted();
    // NSE's advertised EOD feed generally has no intraday observations. Verify before requesting the universe.
    if (intraday && sample.code && !sample.terminal && sample.code !== "provider-access") {
      for (const member of listingMembers) miss(member, "intraday-unavailable");
      return finish("Twelve Data lists NSE as end of day and the preflight returned no current-session intraday observation. Use the latest completed session for a dated close and volume.");
    }
    verifyQuote(probe, sample);
    const remaining = listingMembers.filter(member => member !== probe);
    for (let index = 0; index < remaining.length; index += batchSize) {
      signal?.throwIfAborted();
      for (const [member, quote] of await readBatch(quoteKind, remaining.slice(index, index + batchSize))) verifyQuote(member, quote);
    }
  } else {
    pending.push(...listingMembers);
  }

  const check = (member, history) => {
    if (history.code) return miss(member, history.code);
    const quote = quotes.get(member.symbol);
    const price = quote?.price ?? history.close;
    const volume = Number.isFinite(quote?.volume) ? quote.volume : history.volumes[0];
    if (!price) return miss(member, "session-unavailable");
    if (!Number.isFinite(volume)) return miss(member, "volume-unavailable");
    let high = plan.highWeeks === 52 ? quote?.high52 : NaN;
    const highSource = high ? "quote-52-week" : "daily-highs";
    if (!high) {
      const sessionHigh = quote?.high || history.highs[0];
      if (!sessionHigh || !window.priorHighs || window.priorHighs.some(offset => !history.highs[offset]))
        return miss(member, "high-unavailable");
      high = Math.max(price, sessionHigh, ...window.priorHighs.map(offset => history.highs[offset]));
    }
    const distancePct = distance(price, high);
    if (outsideBand(distancePct, plan.withinPct)) {
      evaluated++;
      return;
    }
    if (!window.priorVolumes || window.priorVolumes.some(offset => !Number.isFinite(history.volumes[offset])))
      return miss(member, "prior-volumes-unavailable");
    const averageVolume = window.priorVolumes.reduce((sum, offset) => sum + history.volumes[offset], 0) / plan.volumePeriod;
    if (!(averageVolume > 0)) return miss(member, "prior-volumes-unavailable");
    const volumeMultiple = volume / averageVolume;
    evaluated++;
    if (volumeMultiple >= plan.minVolumeMultiple) matches.push({
      symbol: member.symbol, listing: member.listing, name: member.name, series: member.series, price, high, distancePct,
      volume, averageVolume, volumeMultiple, priceAsOf: quote?.priceAsOf ?? sessionTime(selection.day, selection.hours.closes),
      priceKind: intraday ? "last-trade" : "session-close", highSource,
    });
  };
  for (let index = 0; index < pending.length; index += batchSize) {
    signal?.throwIfAborted();
    for (const [member, history] of await readBatch(intraday ? "prior" : "history", pending.slice(index, index + batchSize))) check(member, history);
  }
  signal?.throwIfAborted();
  const basis = intraday ? "Timestamped NSE quote and session-to-date share volume" : "Published NSE session close and total share volume";
  const highBasis = plan.highWeeks === 52 ? " The screen uses the provider's dated 52-week high when reported." : "";
  const coverage = unavailable.length ? " Coverage is incomplete. Missing listings are excluded from the result." : "";
  return finish(basis + " for " + sessionDate + ". Average volume uses the " + plan.volumePeriod +
    " prior completed NSE sessions and excludes the selected session." + highBasis + coverage);
}
