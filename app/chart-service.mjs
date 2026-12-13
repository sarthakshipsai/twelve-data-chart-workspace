import {
  instrumentParams,
  exchangeDay,
  calendarStart,
} from "./instruments.mjs";
import {
  sessionClock,
  sessionStats,
  quoteDetails,
} from "./public/market-sessions.js";
import {
  measureMove,
  intervalReading,
  comparisonBars,
} from "./public/chart-evidence.js";
import { comparisonCutoff, closedBy } from "./comparison.mjs";
import { patternContext, scanClosedPatterns, scanPatternName } from "./pattern-scan.mjs";
import {
  acceptTick,
  applyReconciledRows,
  barDelta,
  historyLimit as cap,
  indexAtOrAfter,
  minuteOf,
  providerNumber,
  providerRows,
} from "./feed-bars.mjs";
import { randomUUID } from "node:crypto";
import { fault } from "./provider.mjs";

import { parseStudies, parseStudy, withStudies } from "./public/studies.js";

import {
  intervals,
  chartTypes,
  zones,
  formation,
  heikinAshi,
  tokyoWindow,
} from "./public/chart-tools.js";

const instruments = {
  "BTC/USD": "Bitcoin",
  "ETH/USD": "Ethereum",
  AAPL: "Apple Inc.",
};
export function addTick(rows, time, price) {
  return acceptTick({ rows }, time, price, 0);
}
const nyHour = new Intl.DateTimeFormat("en-GB", {
  timeZone: "America/New_York",
  hour: "2-digit",
  hourCycle: "h23",
});
const zoneOffsets = new Map();
const stalePriceSeconds = 120;

function offsetSeconds(time, zone) {
  let formatter = zoneOffsets.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      timeZoneName: "longOffset",
    });
    zoneOffsets.set(zone, formatter);
  }
  const offset = formatter
    .formatToParts(time * 1000)
    .find((part) => part.type === "timeZoneName").value;
  const parts = /^GMT([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(offset);
  return parts
    ? (parts[1] === "+" ? 1 : -1) *
        (+parts[2] * 3600 + +parts[3] * 60 + Number(parts[4] || 0))
    : 0;
}

function alwaysOpenCrypto(symbol, meta) {
  return (
    /crypto|digital currency/i.test(meta.type || "") ||
    /^(BTC|ETH)\//i.test(symbol)
  );
}

function streamingState(s, now) {
  return now - s.quoteTime >= stalePriceSeconds &&
    alwaysOpenCrypto(s.symbol, s.meta)
    ? "Live price stale"
    : "Streaming";
}

// Use the phase of the last provider bar as the reference for venue-based
// intervals. Carry that phase in local wall time across clock changes.
// No exchange holidays, special opens or auctions are inferred here.
export function updateNative(rows, symbol, interval, minute, meta = {}, minutePeriod) {
  const last = rows.at(-1),
    width = interval * 60;
  if (!last || (interval < 1440 && minute.time < last.time)) return;
  let origin = last.time;
  if (
    interval < 1440 &&
    Math.floor(last.time / 86400) !== Math.floor(minute.time / 86400)
  ) {
    const zone = meta.exchange_timezone;
    const type = meta.type || "";
    if (
      symbol === "AAPL" ||
      (zone === "America/New_York" && /stock|etf/i.test(type))
    ) {
      const date = new Date(minute.time * 1000);
      const minutes = Number(nyHour.format(date)) * 60 + date.getUTCMinutes();
      origin = minute.time - (minutes - 570) * 60;
    } else if (
      zone &&
      zone !== "UTC" &&
      /stock|share|equity|etf|exchange.traded|receipt|reit|closed.end fund/i.test(
        type,
      )
    ) {
      origin +=
        offsetSeconds(last.time, zone) - offsetSeconds(minute.time, zone);
    }
  }
  let time = origin + Math.floor((minute.time - origin) / width) * width;
  if (interval >= 1440) {
    const period = minutePeriod ?? calendarStart(
      exchangeDay(minute.time, meta.exchange_timezone || "UTC"),
      interval,
    );
    const current = calendarStart(last.time, interval);
    if (period < current) return;
    time = period === current ? last.time : period;
  }
  if (time > last.time) {
    const { open, high, low, close } = minute;
    rows.push({ time, open, high, low, close });
    if (rows.length > cap) rows.shift();
  } else if (time === last.time) {
    last.high = Math.max(last.high, minute.high);
    last.low = Math.min(last.low, minute.low);
    last.close = minute.close;
    delete last.volume;
  }
}
export function aggregate(rows, interval, asOf) {
  const width = interval * 60,
    out = [];
  let volume = null;
  let nextMinute;
  function finish(bar) {
    if (!bar) return;
    bar.complete = bar.time + width <= asOf;
    if (nextMinute === bar.time + width && Number.isFinite(volume))
      bar.volume = volume;
  }
  for (const b of rows) {
    const time = Math.floor(b.time / width) * width;
    const last = out.at(-1);
    if (last?.time === time) {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
    } else {
      finish(last);
      volume = 0;
      nextMinute = time;
      out.push({
        time,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      });
    }
    // Keep price observations across gaps, but do not infer unreported volume.
    if (volume != null && b.time === nextMinute && Number.isFinite(b.volume) && b.volume >= 0)
      volume += b.volume;
    else volume = null;
    nextMinute = b.time + 60;
  }
  finish(out.at(-1));
  // The leading bucket may predate the start of loaded history.
  if (interval > 1 && out[0]?.time < rows[0]?.time) out.shift();
  return out;
}

function nativeHistory(rows, interval, startedAt, zone) {
  const sourceLast = rows.at(-1).time;
  const sourcePeriod = interval >= 1440 ? calendarStart(sourceLast, interval) : null;
  const sourceComplete = sourcePeriod == null
    ? sourceLast + interval * 60 <= startedAt
    : sourcePeriod < calendarStart(exchangeDay(startedAt, zone), interval);
  return { rows, sourceLast, sourcePeriod, sourceComplete };
}

export function chartService({
  getKey,
  getPlan,
  limit,
  query,
  archive,
  publicMode = false,
  snapshotLimit = 128,
  studyLimit = 256,
  retainedHistory = cap,
  openSocket = (url) => new WebSocket(url),
}) {
  const clients = new Set(),
    snapshots = new Map(),
    studyResults = new Map(),
    streamId = randomUUID();
  const patternHistoryQueue = [];
  let patternHistoryActive = 0;
  let live = null,
    opening = null,
    socket = null,
    beat = null,
    offTimer = null,
    pausedForIdle = null,
    retryTimer = null,
    handshakeTimer = null,
    liveRun = 0,
    connectionGeneration = 0,
    revision = 0,
    closed = false;
  function series(symbol, source) {
    instrumentParams(symbol);
    if (source !== "provider") throw fault(400, "Unknown chart source.");
    if (live?.symbol === symbol) return live;
    throw fault(409, "This provider feed has not been connected.");
  }
  function frame(s, interval) {
    const cached = s.frames.get(interval);
    if (cached?.revision === s.revision) return cached;
    const f = {
      schema: "market-chart.v1",
      symbol: s.symbol,
      name: s.meta.name || instruments[s.symbol] || s.meta.symbol || s.symbol,
      instrument: s.meta,
      source: s.source,
      intervalMinutes: interval,
      timezone: "UTC",
      priceCurrency:
        s.meta.currency ||
        instrumentParams(s.symbol).symbol.split("/")[1] ||
        s.meta.currency_quote ||
        null,
      asOf: s.asOf,
      quoteTime: s.quoteTime,
      quoteKind: s.quoteKind,
      quotePrice: s.quotePrice,
      streamId,
      revision: s.revision,
      state: s.state,
      recovery: s.recovery,
      candles:
        interval === 1 || (interval < 60 && !s.history.has(interval))
          ? aggregate(s.rows, interval, s.asOf)
          : nativeCandles(s, interval),
    };
    s.recent ??= new Map();
    const history = s.recent.get(interval) || [];
    if (cached) history.push(cached);
    if (history.length > 4) history.shift();
    s.recent.set(interval, history);
    s.frames.set(interval, f);
    return f;
  }
  function change(s) {
    s.revision = ++revision;
    s.dirty = true;
  }
  function status(s, value) {
    if (s.state === value) return;
    s.state = value;
    change(s);
  }
  function disconnect() {
    pausedForIdle = null;
    liveRun++;
    clearTimeout(retryTimer);
    retryTimer = null;
    clearInterval(beat);
    clearTimeout(offTimer);
    clearTimeout(handshakeTimer);
    const old = socket;
    socket = null;
    if (old && old.readyState < 2) old.close();
    if (live) {
      if (live.recovery?.state === "checking") {
        live.recovery = { ...live.recovery, state: "unavailable" };
        change(live);
      }
      status(live, "Disconnected");
    }
  }
  function hasTransport() {
    return retryTimer !== null || (socket !== null && socket.readyState < 2);
  }
  function idleTimeout() {
    clearTimeout(offTimer);
    if (
      !closed &&
      !publicMode &&
      live &&
      hasTransport() &&
      !Array.from(clients).some((c) => c.source === "provider")
    ) {
      const s = live;
      offTimer = setTimeout(() => {
        if (live !== s || !hasTransport()) return;
        disconnect();
        pausedForIdle = s;
      }, 60000);
    }
  }
  function resumeProvider(s) {
    pausedForIdle = null;
    s.resumeAfter ??= s.quoteTime;
    status(s, "Connecting");
    subscribePrices(s, 0);
  }
  function checkConnection(generation) {
    if (closed) throw fault(503, "The chart service is closed.");
    if (generation !== connectionGeneration) throw fault(409, "The connection was cancelled.");
  }
  async function connect(symbol, dailyOnly = false, initialInterval, generation = connectionGeneration) {
    checkConnection(generation);
    const baseInterval = dailyOnly ? 1440 : 1;
    instrumentParams(symbol);
    if (initialInterval !== undefined) {
      if (!Number.isInteger(initialInterval) || !Object.hasOwn(intervals, initialInterval))
        throw fault(400, "Unsupported interval.");
      if (initialInterval < baseInterval)
        throw fault(400, "This listing provides daily or longer history.");
      if (initialInterval === baseInterval) initialInterval = undefined;
    }
    if (opening) {
      if (!opening.cancelled && opening.symbol === symbol && opening.baseInterval === baseInterval)
        return opening.task;
      await opening.task.catch(() => {});
      return connect(symbol, dailyOnly, initialInterval, generation);
    }
    const current = live;
    if (current?.symbol === symbol && current.baseInterval === baseInterval) {
      const key = await getKey();
      checkConnection(generation);
      if (opening || current !== live) return connect(symbol, dailyOnly, initialInterval, generation);
      if (current.key === key) {
        if (hasTransport()) return;
        if (
          (dailyOnly || current.streamDenied) &&
          Date.now() - current.loadedAt < 15 * 60000
        )
          return;
        if (!dailyOnly && !current.streamDenied) {
          resumeProvider(current);
          return;
        }
      }
    }
    const request = { symbol, baseInterval, initialInterval, generation };
    request.task = openProvider(request);
    opening = request;
    try {
      return await request.task;
    } finally {
      opening = null;
    }
  }
  async function historyCredentials(keyOverride) {
    const key = keyOverride ?? (await getKey());
    if (!key) throw fault(403, "Configure a Twelve Data key in Feed settings.");
    return { key, plan: (await getPlan(key)).plan };
  }
  async function history(symbol, interval, range, keyOverride) {
    const credentials = await historyCredentials(keyOverride);
    return requestHistory(symbol, interval, range, credentials);
  }
  async function requestHistory(symbol, interval, range, { key, plan }) {
    const startedAt = Math.floor(Date.now() / 1000);
    const raw = await query(
      key,
      "time_series",
      {
        ...instrumentParams(symbol),
        interval: intervals[interval],
        timezone: "UTC",
        outputsize: String(range?.count ?? retainedHistory),
        order: "asc",
        ...(range?.start && { start_date: range.start }),
        ...(range?.end && { end_date: range.end }),
      },
      () => limit(key, plan, 1),
    );
    const all = providerRows(raw, interval);
    const rows = range ? all : all.slice(-retainedHistory);
    if (!rows.length && !range)
      throw fault(502, "Provider returned no chart history.");
    return { rows, key, meta: raw.meta || {}, startedAt };
  }
  async function ensureInterval(symbol, interval) {
    if (!Object.hasOwn(intervals, interval))
      throw fault(400, "Unsupported interval.");
    const s = series(symbol, "provider");
    if (interval === 1) {
      if (s.baseInterval !== 1)
        throw fault(400, "This listing provides daily or longer history.");
      return;
    }
    if (s.baseInterval >= 1440 && interval < 1440)
      throw fault(400, "This listing provides daily or longer history.");
    if (s.history.has(interval)) return;
    if (s.pending.has(interval)) return s.pending.get(interval);
    const task = history(symbol, interval, undefined, s.key)
      .then(({ rows, startedAt }) => {
        if (closed || live !== s)
          throw fault(409, "The connected instrument changed.");
        s.history.set(interval, nativeHistory(
          rows,
          interval,
          startedAt,
          s.meta.exchange_timezone || "UTC",
        ));
        change(s);
      })
      .finally(() => s.pending.delete(interval));
    s.pending.set(interval, task);
    return task;
  }
  function extendNative(s, interval, rows, minute, provider) {
    let period;
    if (provider.sourcePeriod != null) {
      let day = s.minuteDays.get(minute);
      if (day == null) {
        const zone = s.meta.exchange_timezone || "UTC";
        day = zone === "UTC"
          ? Math.floor(minute.time / 86400) * 86400
          : exchangeDay(minute.time, zone);
        s.minuteDays.set(minute, day);
      }
      period = calendarStart(day, interval);
    }
    const beyondHistory = period == null
      ? minute.time >= provider.sourceLast + interval * 60
      : period > provider.sourcePeriod;
    // Native historical bars contain definitive OHLCV. Late price-only ticks
    // may still correct the minute series without replacing the native bar.
    if (
      beyondHistory ||
      (!provider.sourceComplete && (minute._latest != null || minute._reconciled))
    )
      updateNative(rows, s.symbol, interval, minute, s.meta, period);
  }
  function nativeCandles(s, interval) {
    const provider = s.history.get(interval);
    if (!provider) throw fault(409, "Load this chart interval first.");
    const history = provider.rows.slice();
    const anchor = history.at(-1).time;
    history[history.length - 1] = { ...history.at(-1) };
    const zone = s.meta.exchange_timezone || "UTC";
    const calendar = interval >= 1440;
    const period = calendar ? calendarStart(anchor, interval) : null;
    const begin = indexAtOrAfter(s.rows, calendar ? period - 86400 : anchor);
    for (let i = begin; i < s.rows.length; i++)
      extendNative(s, interval, history, s.rows[i], provider);
    const currentPeriod =
      interval >= 1440
        ? calendarStart(
            exchangeDay(s.asOf, s.meta.exchange_timezone || "UTC"),
            interval,
          )
        : null;
    return history.map((bar) => ({
      ...bar,
      complete:
        interval >= 1440
          ? calendarStart(bar.time, interval) < currentPeriod
          : bar.time + interval * 60 <= s.asOf,
    }));
  }
  async function openProvider(request) {
    const { symbol, baseInterval, initialInterval } = request;
    function checkOpening() {
      checkConnection(request.generation);
    }
    const credentials = await historyCredentials();
    checkOpening();
    const reads = [requestHistory(symbol, baseInterval, undefined, credentials)];
    if (initialInterval !== undefined)
      reads.push(requestHistory(symbol, initialInterval, undefined, credentials));
    // Keep the opening shared until both requested reads settle, including on failure.
    const [base, initial] = await Promise.allSettled(reads);
    checkOpening();
    if (base.status === "rejected") throw base.reason;
    const { rows, key, meta, startedAt } = base.value;
    const zone = meta.exchange_timezone || "UTC";
    const seedHistory = nativeHistory(rows, baseInterval, startedAt, zone);
    const initialHistory = new Map();
    if (baseInterval !== 1)
      initialHistory.set(baseInterval, seedHistory);
    if (initial?.status === "fulfilled") {
      const { rows, startedAt } = initial.value;
      initialHistory.set(initialInterval, nativeHistory(rows, initialInterval, startedAt, zone));
    }
    disconnect();
    for (const c of clients) {
      if (c.source === "provider") {
        removeClient(c);
      }
    }
    live = {
      symbol,
      source: "provider",
      meta,
      key,
      loadedAt: Date.now(),
      baseInterval,
      rows: baseInterval === 1 ? rows : [],
      minuteHistory: baseInterval === 1 ? seedHistory : null,
      history: initialHistory,
      minuteDays: new WeakMap(),
      pending: new Map(),
      tickPrices: new Map(),
      resumeAfter: null,
      recovery: null,
      lastRecovery: -Infinity,
      commitMinute(minute) {
        for (const [interval, history] of this.history)
          extendNative(
            this,
            interval,
            history.rows,
            minute,
            history,
          );
      },
      asOf: Math.floor(Date.now() / 1000),
      quoteTime: rows.at(-1).time,
      quoteKind: "bar",
      quotePrice: rows.at(-1).close,
      revision: ++revision,
      state: "Connecting",
      dirty: true,
      frames: new Map(),
    };
    if (baseInterval !== 1) live.state = "Reported history";
    else {
      subscribePrices(live, 0);
      idleTimeout();
    }
    if (initial?.status === "rejected")
      return { interval: initialInterval, error: initial.reason };
  }
  async function reconcileHistory(s, time, run) {
    const previous = s.resumeAfter;
    if (previous == null || time <= previous) return;
    const from = minuteOf(previous),
      to = minuteOf(time) - 60;
    if (from > to) return; // A completed REST bar is needed to check the gap.
    s.resumeAfter = null;
    const checkedFrom = Math.max(from, to - 179 * 60);
    function report(state, rows) {
      return { state, from, to, checkedFrom, rows };
    }
    if (Date.now() - s.lastRecovery < 60000) {
      s.recovery = report("deferred", 0);
      change(s);
      return;
    }
    s.lastRecovery = Date.now();
    const recovery = report("checking", 0);
    s.recovery = recovery;
    change(s);
    const format = (t) => new Date(t * 1000).toISOString().slice(0, 19);
    const active = () => !closed && live === s && liveRun === run;
    try {
      const { rows } = await history(
        s.symbol,
        1,
        {
          start: format(checkedFrom),
          end: format(to),
          count: (to - checkedFrom) / 60 + 1,
        },
        s.key,
      );
      if (!active()) return;
      const matched = rows.filter(
        (bar) =>
          bar.time >= checkedFrom &&
          bar.time <= to &&
          (bar.time >= s.rows[0]?.time || s.rows.length < cap),
      );
      for (const minute of applyReconciledRows(s.rows, matched))
        s.commitMinute(minute);
      if (s.recovery === recovery)
        s.recovery = report("checked", matched.length);
    } catch {
      if (!active() || s.recovery !== recovery) return;
      s.recovery = report("unavailable", 0);
    }
    change(s);
  }
  function subscribePrices(instance, attempt) {
    const { symbol, key } = instance;
    const listing = instrumentParams(symbol);
    const venue =
      listing.exchange || (listing.mic_code && instance.meta.exchange);
    const matches = (event) =>
      event?.symbol === listing.symbol &&
      (!listing.mic_code ||
        !event.mic_code ||
        listing.mic_code === event.mic_code) &&
      (!venue ||
        !event.exchange ||
        String(venue).toLowerCase() === String(event.exchange).toLowerCase());
    const run = liveRun,
      url = new URL("wss://ws.twelvedata.com/v1/quotes/price");
    url.searchParams.set("apikey", key);
    const ws = openSocket(url);
    socket = ws;
    let streamingSince;
    handshakeTimer = setTimeout(() => {
      if (socket === ws && ws.readyState < 2) ws.close();
    }, 15000);
    ws.onopen = () => {
      if (liveRun !== run || socket !== ws) return;
      ws.send(
        JSON.stringify({
          action: "subscribe",
          params: {
            symbols: symbol === listing.symbol ? symbol : [listing],
          },
        }),
      );
      beat = setInterval(() => {
        if (ws.readyState === 1) ws.send('{"action":"heartbeat"}');
      }, 10000);
      beat.unref?.();
    };
    ws.onmessage = (e) => {
      if (liveRun !== run || socket !== ws) return;
      let d;
      try {
        d = JSON.parse(e.data);
      } catch {
        return;
      }
      if (!d || typeof d !== "object") return;
      if (d.event === "subscribe-status") {
        clearTimeout(handshakeTimer);
        if (
          (Array.isArray(d.success) && d.success.some(matches)) ||
          (d.status === "ok" && !d.success?.length && !d.fails?.length)
        ) {
          if (!streamingSince) status(instance, "Subscribed · awaiting tick");
        } else {
          disconnect();
          instance.streamDenied = true;
          status(instance, "Historical prices · streaming unavailable");
        }
        return;
      }
      const time = providerNumber(d.timestamp),
        price = providerNumber(d.price);
      if (
        d.event === "price" &&
        matches(d) &&
        time <= Date.now() / 1000 + 120 &&
        acceptTick(instance, time, price, 2)
      ) {
        clearTimeout(handshakeTimer);
        streamingSince ??= Date.now();
        if (time >= instance.quoteTime) {
          instance.details = quoteDetails({
            timestamp: time,
            bid: providerNumber(d.bid),
            ask: providerNumber(d.ask),
            day_volume: providerNumber(d.day_volume),
          });
          instance.quotePrice = price;
          instance.quoteKind = "tick";
          instance.quoteTime = time;
        }
        instance.asOf = Math.max(instance.asOf, time);
        instance.state = streamingState(instance, Date.now() / 1000);
        change(instance);
        void reconcileHistory(instance, time, run);
      }
    };
    ws.onerror = () => {
      if (liveRun === run && socket === ws)
        status(instance, "Connection error");
    };
    ws.onclose = (event) => {
      if (liveRun !== run || socket !== ws) return;
      clearInterval(beat);
      clearTimeout(handshakeTimer);
      socket = null;
      instance.resumeAfter ??= instance.quoteTime;
      status(instance, "Disconnected");
      // A denied subscription is final. Only retry transport failures while the feed is in use.
      const hasViewer = () =>
        publicMode || [...clients].some((c) => c.symbol === symbol);
      const retry =
        streamingSince && Date.now() - streamingSince >= 30000 ? 0 : attempt;
      if (
        retry >= 3 ||
        !hasViewer() ||
        [1008, 4001, 4003, 4029, 4401, 4403, 4429].includes(event?.code)
      )
        return;
      status(instance, "Reconnecting…");
      retryTimer = setTimeout(
        () => {
          retryTimer = null;
          if (liveRun !== run || !hasViewer()) {
            if (liveRun === run) status(instance, "Disconnected");
            return;
          }
          subscribePrices(instance, retry + 1);
        },
        3000 * 2 ** retry,
      );
    };
  }
  function removeClient(client) {
    if (!clients.delete(client)) return;
    clearInterval(client.keepalive);
    client.res.end();
    idleTimeout();
  }
  const event = (name, data) =>
    "event: " + name + "\ndata: " + JSON.stringify(data) + "\n\n";
  // Subscribers joining the same symbol, interval and revision share the serialized
  // history. Retain at most four small encodings, independently of reader count.
  const encodedHistory = new Map();
  function wireFrame(f, indicators) {
    const key = f.intervalMinutes + "|" + indicators.join(",");
    const hit = encodedHistory.get(key);
    if (hit?.frame === f) return hit.message;
    const message = event("frame", {
      ...f,
      indicators,
      candles: indicators.length ? withStudies(f.candles, indicators) : f.candles,
    });
    encodedHistory.delete(key);
    if (Buffer.byteLength(message) <= 1024 * 1024) {
      if (encodedHistory.size >= 4) encodedHistory.delete(encodedHistory.keys().next().value);
      encodedHistory.set(key, { frame: f, message });
    }
    return message;
  }
  function wireUpdate(before, after, indicators) {
    const bars = barDelta(
      before.candles,
      after.candles,
      Boolean(indicators.length),
    );
    if (!bars) return wireFrame(after, indicators);
    if (indicators.length && bars.length) {
      const start = indexAtOrAfter(after.candles, bars[0].time);
      bars.splice(
        0,
        bars.length,
        ...withStudies(after.candles, indicators).slice(start),
      );
    }
    const {
      asOf,
      quoteTime,
      quoteKind,
      quotePrice,
      revision,
      state,
      recovery,
      candles,
    } = after;
    return event("update", {
      asOf,
      quoteTime,
      quoteKind,
      quotePrice,
      streamId,
      baseRevision: before.revision,
      revision,
      state,
      recovery,
      bar:
        bars.at(-1)?.time === candles.at(-1)?.time
          ? bars.at(-1)
          : candles.at(-1),
      bars,
      firstTime: candles[0]?.time,
    });
  }
  const timer = setInterval(() => {
    const s = live;
    if (!s) return;
    const now = Math.floor(Date.now() / 1000);
    if (s.state === "Streaming") status(s, streamingState(s, now));
    if (!clients.size) return;
    if (minuteOf(now) > minuteOf(s.asOf)) {
      s.asOf = now;
      change(s);
    }
    if (!s.dirty) return;
    s.dirty = false;
    const encoded = new Map();
    for (const c of clients) {
      if (c.previous.revision === s.revision) continue;
      if (c.res.writableLength > 100000) {
        removeClient(c);
        continue;
      }
      const f = frame(s, c.interval);
      const key =
        c.interval + "|" + c.previous.revision + "|" + c.indicators.join(",");
      if (!encoded.has(key))
        encoded.set(key, wireUpdate(c.previous, f, c.indicators));
      c.previous = f;
      c.res.write(encoded.get(key));
    }
  }, 50);
  timer.unref();
  function requestSpec(url) {
    const interval = Number(url.searchParams.get("interval") || 1);
    if (!Object.hasOwn(intervals, interval))
      throw fault(400, "Choose a documented chart interval.");
    const symbol = url.searchParams.get("symbol") || "BTC/USD",
      source = url.searchParams.get("source") || "provider";
    return { interval, symbol, source, s: series(symbol, source) };
  }
  function withVisibleEvidence(f, candles) {
    const first = candles[0],
      last = candles.at(-1);
    const summary = first
      ? {
          open: first.open,
          close: last.close,
          high: Math.max(...candles.map((b) => b.high)),
          low: Math.min(...candles.map((b) => b.low)),
          changePercent: (last.close / first.open - 1) * 100,
          candleCount: candles.length,
          lastComplete: candles.findLast((b) => b.complete)?.time ?? null,
        }
      : null;
    return {
      ...f,
      visibleRange: { from: first?.time ?? null, to: last?.time ?? null },
      summary,
      candles,
      formation: formation(candles),
      tokyoWindow: tokyoWindow(candles, f.intervalMinutes),
    };
  }
  function lastFrame(url) {
    const { s, interval } = requestSpec(url);
    return frame(s, interval);
  }
  function chartRange(url) {
    const from = url.searchParams.has("from")
        ? Number(url.searchParams.get("from"))
        : -Infinity,
      to = url.searchParams.has("to")
        ? Number(url.searchParams.get("to"))
        : Infinity;
    if (Number.isNaN(from) || Number.isNaN(to) || from > to)
      throw fault(400, "Invalid UTC range.");
    return { from, to };
  }
  function sliceQuery(url, f) {
    const { from, to } = chartRange(url);
    const inRange = (bar) => bar.time >= from && bar.time <= to;
    const indicators = requestedStudies(url);
    const candles = withStudies(f.candles, indicators).filter(inRange);
    const view = withVisibleEvidence({ ...f, indicators }, candles);
    const displayZone = url.searchParams.get("zone") || "Asia/Dubai";
    const chartType = url.searchParams.get("type") || "candles";
    const timeMode = url.searchParams.get("timeMode") ?? "ordinal";
    if (
      !Object.hasOwn(zones, displayZone) ||
      !Object.hasOwn(chartTypes, chartType)
    )
      throw fault(400, "Unsupported chart type or timezone.");
    if (timeMode !== "ordinal" && timeMode !== "elapsed")
      throw fault(400, "Unsupported time scale.");
    const ids = (url.searchParams.get("studies") || "")
      .split(",")
      .filter(Boolean);
    const providerStudies = ids.map((id) => {
      const study = studyResults.get(id);
      if (
        !study ||
        study.symbol !== f.symbol ||
        study.interval !== intervals[f.intervalMinutes]
      )
        throw fault(
          409,
          "This study has expired or belongs to a different chart.",
        );
      return {
        ...study,
        values: study.values.filter(inRange),
      };
    });
    let measurement = null;
    if (url.searchParams.has("measure")) {
      const anchors = url.searchParams.get("measure").split(",");
      if (anchors.length !== 2 || anchors.some((a) => !/^\d+$/.test(a)))
        throw fault(400, "Choose two candle timestamps.");
      measurement = measureMove(view.candles, ...anchors.map(Number));
    }
    return {
      ...view,
      latestCandleTime: f.candles.at(-1)?.time ?? null,
      measurement,
      displayZone,
      chartType,
      timeMode,
      providerStudies,
      displayCandles:
        chartType === "heikin"
          ? heikinAshi(f.candles).filter(inRange)
          : undefined,
    };
  }
  function readSavedView(url) {
    const original = snapshots.get(url.searchParams.get("snapshot"));
    if (!original) throw fault(404, "Snapshot expired or unknown.");
    const { from, to } = chartRange(url);
    const displayZone = url.searchParams.get("zone") || original.displayZone;
    if (!Object.hasOwn(zones, displayZone))
      throw fault(400, "Unsupported timezone.");
    const inRange = (bar) => bar.time >= from && bar.time <= to;
    const candles = original.candles.filter(inRange);
    if (candles.length === original.candles.length) {
      return original.displayZone === displayZone
        ? original
        : { ...original, displayZone };
    }
    if (!candles.length)
      throw fault(400, "Choose candles inside the saved chart.");

    const view = withVisibleEvidence({ ...original, displayZone }, candles);
    view.displayCandles = original.displayCandles?.filter(inRange);
    view.providerStudies = original.providerStudies.map((study) => ({
      ...study,
      values: study.values.filter(inRange),
    }));
    view.measurement = original.measurement
      ? measureMove(candles, original.measurement.from, original.measurement.to)
      : null;
    if (original.comparison) {
      const cutoff = Math.min(
        original.comparison.cutoff,
        comparisonCutoff(view),
      );
      const exchangeZone = view.instrument?.exchange_timezone || "UTC";
      // Every candle in a saved comparison reading was already confirmed.
      // Clip only that retained evidence, without fetching or filling missing bars.
      const readings = original.comparison.readings.map((reading) => {
        if (reading.error) return reading;
        const interval = reading.intervalMinutes;
        if (interval === view.intervalMinutes)
          return intervalReading(
            interval,
            closedBy(candles, interval, cutoff, exchangeZone),
          );
        if (cutoff === original.comparison.cutoff) return reading;
        const confirmed = reading.candles.map((bar) => ({
          ...bar,
          complete: true,
        }));
        return intervalReading(
          interval,
          closedBy(confirmed, interval, cutoff, exchangeZone),
        );
      });
      const study = cutoff === original.comparison.cutoff ? original.comparison.study : undefined;
      view.comparison = { ...original.comparison, cutoff, readings, ...(original.comparison.study && { study }) };
    }
    return view;
  }
  function requestedStudies(url) {
    try {
      return parseStudies(url.searchParams.get("indicators") ?? undefined);
    } catch (e) {
      throw fault(400, e.message);
    }
  }
  function storeSnapshot(chart) {
    const id = randomUUID();
    if (snapshots.size >= snapshotLimit) snapshots.delete(snapshots.keys().next().value);
    snapshots.set(id, chart);
    return { id, url: "/api/v1/snapshots/" + id, chart };
  }

  async function withPatternHistory(work) {
    if (patternHistoryActive >= 2)
      await new Promise((resolve) => patternHistoryQueue.push(resolve));
    else patternHistoryActive++;
    try {
      return await work();
    } finally {
      const next = patternHistoryQueue.shift();
      if (next) next();
      else patternHistoryActive--;
    }
  }

  async function patternScan(symbol, selected, { lookback = 80, name, start, cutoff: requestedCutoff, snapshot, signal } = {}) {
    instrumentParams(symbol);
    if (!selected.length || selected.length > Object.keys(intervals).length ||
        new Set(selected).size !== selected.length ||
        selected.some((interval) => !Number.isInteger(interval) || !Object.hasOwn(intervals, interval)))
      throw fault(400, "Choose distinct supported chart intervals.");
    if (!Number.isInteger(lookback) || lookback < 1 || lookback > 500)
      throw fault(400, "Choose a lookback from 1 to 500 completed candles.");
    const requestedPattern = scanPatternName(name);
    const view = snapshot == null ? null : snapshots.get(snapshot);
    if (snapshot != null && !view) throw fault(404, "This saved chart has expired.");
    if (view && (view.symbol !== symbol || view.source !== "provider"))
      throw fault(400, "The instrument must match the saved chart.");
    const feed = live?.symbol === symbol ? live : null;
    const now = Math.floor(Date.now() / 1000);
    const availableCutoff = view ? comparisonCutoff(view) : now;
    if (availableCutoff == null) throw fault(409, "Load candles before scanning this saved chart.");
    if (requestedCutoff != null && (!Number.isSafeInteger(requestedCutoff) || requestedCutoff <= 0 || requestedCutoff > availableCutoff))
      throw fault(400, "Choose a cutoff within the displayed market history.");
    const cutoff = requestedCutoff ?? availableCutoff;
    if (start != null && (!Number.isSafeInteger(start) || start <= 0 || start > cutoff))
      throw fault(400, "Choose a starting time at or before the scan cutoff.");
    const canReadArchive = archive && start != null && requestedCutoff != null && cutoff < now;
    if (!feed && !view && !canReadArchive) throw fault(409, "Connect the selected instrument first.");
    const historical = Boolean(view || (requestedCutoff != null && requestedCutoff < now));
    const context = patternContext(requestedPattern);
    const needed = lookback + context;
    const results = new Array(selected.length);
    let stopped = false, cursor = 0, credentials;

    function checkScan() {
      signal?.throwIfAborted();
      if (closed) throw fault(503, "The chart service is closed.");
      if (!view && feed && feed !== live) throw fault(409, "The connected instrument changed.");
    }
    function completed(rows, interval, instrument, through = cutoff) {
      return closedBy(rows, interval, through, instrument.exchange_timezone || "UTC");
    }
    function withSavedRows(rows, interval, instrument) {
      if (view?.intervalMinutes !== interval) return rows;
      const merged = new Map(rows.map((row) => [row.time, row]));
      for (const row of completed(view.candles, interval, instrument)) merged.set(row.time, row);
      return [...merged.values()].sort((a, b) => a.time - b.time);
    }
    function retained(interval) {
      if (!feed || feed !== live) return [];
      const source = interval === 1 ? feed.minuteHistory : feed.history.get(interval);
      if (!source) return [];
      // A price tick can extend the chart without confirming an interval's
      // full OHLC. The scan uses provider-native or reconciled closed bars.
      const last = source.sourceLast;
      const actual = source.rows.filter((row) =>
        (interval === 1 && row._reconciled) ||
        (row._latest == null && (row.time < last || (row.time === last && source.sourceComplete))));
      return completed(actual.map((row) => ({ ...row, complete: true })), interval, feed.meta);
    }

    async function readInterval(interval) {
      const instrument = view?.instrument || feed?.meta || {};
      if (feed?.baseInterval === 1440 && interval < 1440)
        throw fault(400, "This listing provides daily or longer history.");
      const ready = feed && feed === live && (feed.baseInterval === interval || feed.history.has(interval));
      const cached = withSavedRows(retained(interval), interval, instrument);
      const scan = (rows, meta) => scanClosedPatterns(rows.slice(-needed), interval, meta, lookback, requestedPattern, start);
      if (canReadArchive && interval === 1440) {
        const zone = instrument.exchange_timezone || "UTC";
        const dayLabel = (value) => new Date(value * 1000).toISOString().slice(0, 10);
        const fromDay = exchangeDay(start, zone);
        const toDay = exchangeDay(cutoff, zone) - 86400;
        if (fromDay <= toDay) {
          const saved = await archive(symbol, interval, { from: dayLabel(fromDay), to: dayLabel(toDay) }, context);
          checkScan();
          if (saved) {
            const market = { ...instrument, ...saved.raw.meta };
            const bars = providerRows(saved.raw, interval).map((bar) => ({ ...bar, complete: true }));
            return { ...scan(withSavedRows(completed(bars, interval, market), interval, instrument), market), historySource: saved.historySource };
          }
        }
      }
      if (!feed && !view) throw fault(409, "No archived history covers this interval and date window. Connect the instrument to load provider history.");
      if (cached.length >= needed || (!historical && ready)) return scan(cached, instrument);
      return withPatternHistory(async () => {
        checkScan();
        if (stopped) return null;
        if (!historical && feed === live) {
          await ensureInterval(symbol, interval);
          checkScan();
          return scan(retained(interval), instrument);
        }
        credentials ??= historyCredentials(feed?.key);
        const authorization = await credentials;
        checkScan();
        if (stopped) return null;
        const zone = instrument.exchange_timezone || "UTC";
        const end = interval >= 1440
          ? new Date(exchangeDay(cutoff, zone) * 1000).toISOString().slice(0, 10)
          : new Date(cutoff * 1000).toISOString().slice(0, 19);
        const { rows, meta, startedAt } = await requestHistory(symbol, interval, { end, count: needed + 2 }, authorization);
        checkScan();
        const market = { ...instrument, ...meta };
        const confirmed = completed(rows.map((bar) => ({ ...bar, complete: true })), interval, market, Math.min(cutoff, startedAt));
        return scan(withSavedRows(confirmed, interval, instrument), market);
      });
    }

    async function worker() {
      while (cursor < selected.length) {
        checkScan();
        const index = cursor++;
        const interval = selected[index];
        try {
          const found = await readInterval(interval);
          results[index] = found
            ? { interval, status: "ok", ...found }
            : { interval, status: "skipped", examined: 0, message: "Skipped after a provider credit or sign-in limit." };
        } catch (error) {
          checkScan();
          if (error.status === 429 || error.status === 401) stopped = true;
          results[index] = { interval, status: "unavailable", examined: 0, message: error.status ? error.message : "History unavailable." };
        }
      }
    }

    await Promise.all([worker(), worker()]);
    checkScan();
    return {
      symbol, cutoff, ...(start != null ? { start } : {}), lookback, requestedPattern, results,
      scope: historical
        ? "Completed candles through the historical cutoff, using provider history available at scan time. Triangle and channel fits are candidates."
        : "Latest available completed candles through the common cutoff. Triangle and channel fits are candidates based on closed candles.",
    };
  }

  return {
    ensureInterval,
    patternScan,
    async compare(id, extra, { before, indicator } = {}) {
      const view = snapshots.get(id);
      if (!view) throw fault(404, "This saved chart has expired.");
      if (
        extra.length < 1 ||
        extra.length > 2 ||
        new Set(extra).size !== extra.length ||
        extra.some(
          (n) => !Object.hasOwn(intervals, n) || n === view.intervalMinutes,
        )
      )
        throw fault(400, "Choose one or two different comparison intervals.");
      const feed = series(view.symbol, view.source);
      if (feed.baseInterval >= 1440 && extra.some((n) => n < 1440))
        throw fault(400, "This listing provides daily or longer history.");
      let studyPeriod;
      if (indicator != null) {
        try {
          const spec = parseStudy(indicator);
          if (spec.kind !== "ema" || extra.length !== 1 || extra[0] >= 1440) throw new Error();
          studyPeriod = spec.period;
        } catch {
          throw fault(400, "Choose an EMA period from 2 to 200 candles on one intraday comparison interval.");
        }
      }
      const currentCutoff = comparisonCutoff(view);
      if (before != null && (!Number.isSafeInteger(before) || before <= 0 || before > currentCutoff))
        throw fault(400, "Choose a comparison cutoff within the saved chart.");
      const cutoff = before ?? currentCutoff;
      if (cutoff == null)
        throw fault(409, "Load candles before comparing intervals.");
      const zone = view.instrument?.exchange_timezone || "UTC";
      const readings = [
        intervalReading(
          view.intervalMinutes,
          closedBy(view.candles, view.intervalMinutes, cutoff, zone),
        ),
      ];
      let study = indicator && { id: indicator, intervalMinutes: extra[0], cutoff };
      for (const minutes of extra) {
        if (feed !== live)
          throw fault(409, "The connected instrument changed.");
        try {
          await ensureInterval(view.symbol, minutes);
          if (feed !== live)
            throw fault(409, "The connected instrument changed.");
          const completed = closedBy(frame(feed, minutes).candles, minutes, cutoff, zone);
          readings.push(intervalReading(minutes, completed));
          if (study) {
            const latest = completed.at(-1);
            study.sampleCount = completed.length;
            if (completed.length < studyPeriod) {
              study.error = "Only " + completed.length + " of " + studyPeriod + " required closed candles are available at the cutoff";
            } else {
              const value = withStudies(completed, [indicator]).at(-1)[indicator];
              study = { ...study, value, close: latest.close, closedAt: latest.time + minutes * 60 };
            }
          }
        } catch (error) {
          if (feed !== live) throw error;
          if (study) study.error = error.status ? error.message : "History unavailable.";
          readings.push({
            intervalMinutes: minutes,
            candles: [],
            changePercent: null,
            error: error.status ? error.message : "History unavailable.",
          });
        }
      }
      return storeSnapshot({
        ...view,
        comparison: { cutoff, maxBars: comparisonBars, readings, ...(study && { study }) },
      });
    },
    sessions(symbol) {
      const s = series(symbol, "provider"),
        now = Math.floor(Date.now() / 1000);
      return {
        symbol,
        now,
        quoteTime: s.quoteTime,
        state: s.state,
        details: s.details ?? null,
        centres: sessionClock(now).map((c) => ({
          ...c,
          stats: sessionStats(s.rows, c.window, now),
        })),
      };
    },
    storeStudy(study) {
      if (closed) throw fault(503, "The chart service is closed.");
      if (studyResults.size >= studyLimit)
        studyResults.delete(studyResults.keys().next().value);
      studyResults.set(study.id, study);
      return study;
    },
    connect,
    disconnect() {
      connectionGeneration++;
      if (opening) opening.cancelled = true;
      disconnect();
    },
    current: () => live ? {
      symbol: live.symbol,
      state: live.state,
      readyIntervals: [...new Set([live.baseInterval, ...live.history.keys()])],
    } : null,
    read: (url) => sliceQuery(url, lastFrame(url)),
    subscribe(url, res) {
      const { s, symbol, source, interval } = requestSpec(url);
      const indicators = requestedStudies(url);
      // A browser can recreate its SSE connection after leaving the page idle.
      if (pausedForIdle === s) {
        try {
          resumeProvider(s);
        } catch {
          status(s, "Disconnected");
        }
      }
      const initial = frame(s, interval);
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
        Connection: "keep-alive",
      });
      res.write(wireFrame(initial, indicators));
      const c = {
        symbol,
        source,
        interval,
        res,
        indicators,
        previous: initial,
      };
      clients.add(c);
      if (source === "provider") clearTimeout(offTimer);
      c.keepalive = setInterval(() => {
        if (res.writableLength > 100000) removeClient(c);
        else res.write(": ping\n\n");
      }, 15000);
      c.keepalive.unref?.();
      res.on("close", () => {
        clearInterval(c.keepalive);
        if (clients.delete(c)) idleTimeout();
      });
    },
    readSavedView,
    snapshot(url) {
      if (url.searchParams.has("snapshot")) {
        const id = url.searchParams.get("snapshot");
        const view = readSavedView(url);
        return view === snapshots.get(id)
          ? { id, url: "/api/v1/snapshots/" + id, chart: view }
          : storeSnapshot(view);
      }
      if (
        url.searchParams.has("streamId") &&
        url.searchParams.get("streamId") !== streamId
      )
        throw fault(
          409,
          "The feed restarted. Capture the current frame again.",
        );
      const { s, interval } = requestSpec(url),
        latest = frame(s, interval),
        wanted = Number(url.searchParams.get("revision"));
      const f =
        latest.revision === wanted
          ? latest
          : s.recent?.get(interval)?.find((old) => old.revision === wanted);
      if (!f)
        throw fault(409, "Chart advanced. Capture the current frame again.");
      return storeSnapshot(sliceQuery(url, f));
    },
    getStudy: (id) => studyResults.get(id),
    getSnapshot: (id) => snapshots.get(id),
    close() {
      closed = true;
      clearInterval(timer);
      disconnect();
      for (const c of clients) removeClient(c);
      live = null;
      snapshots.clear();
      studyResults.clear();
    },
  };
}
