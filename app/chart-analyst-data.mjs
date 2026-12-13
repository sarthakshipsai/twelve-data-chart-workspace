import { catalog, eligible, fault, prepare } from "./provider.mjs";
import { instrumentParams, exchangeDay } from "./instruments.mjs";
import { closedBy, comparisonCutoff } from "./comparison.mjs";
import { intervals } from "./public/chart-tools.js";
import { providerNumber, providerRows } from "./feed-bars.mjs";

const endpointSections = new Set([
  "Technical indicators", "Analysis", "Fundamentals", "Regulatory", "ETFs", "Money market funds", "Mutual funds",
]);
const marketEndpoints = new Set(["/price", "/quote", "/eod", "/time_series", "/exchange_rate", "/earliest_timestamp"]);
const boundFields = new Set([
  "symbol", "symbol2", "exchange", "mic_code", "isin", "figi", "cusip", "country", "type", "apikey", "api_key", "url",
  "timezone", "order", "format", "delimiter", "date", "end_date", "previous_close", "prepost", "adjust", "centered",
  "include_ahead_span_period", "cik",
]);
const publicSpecs = catalog.filter((spec) => spec.method === "GET" && spec.cost > 0 &&
  !spec.route.includes("{") && spec.params.some((field) => field.name === "symbol") &&
  (marketEndpoints.has(spec.route) || endpointSections.has(spec.section)));
const calendarDate = (time) => new Date(time * 1000).toISOString().slice(0, 10);
const utcDatetime = (time) => new Date(time * 1000).toISOString().slice(0, 19);
const isSeries = (spec) => spec.route === "/time_series" || spec.section === "Technical indicators";

function listingFor(chart) {
  const listing = instrumentParams(chart.symbol);
  if (listing.mic_code || listing.exchange) return listing;
  const instrument = chart.instrument;
  if (/^[A-Z0-9]{4}$/.test(instrument?.mic_code || "")) listing.mic_code = instrument.mic_code;
  else if (!listing.symbol.includes("/") && /^[\p{L}\p{N} ._&()-]{1,60}$/u.test(instrument?.exchange || ""))
    listing.exchange = instrument.exchange;
  return listing;
}

function boundedValue(value, depth = 0, remaining = { nodes: 700 }) {
  if (remaining.nodes-- <= 0) return undefined;
  if (value == null || typeof value === "boolean" || Number.isFinite(value)) return value;
  if (typeof value === "string") return value.slice(0, 280);
  if (depth >= 5) return undefined;
  if (Array.isArray(value)) return value.slice(0, 40).map((item) => boundedValue(item, depth + 1, remaining));
  if (typeof value !== "object") return undefined;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !/^(?:api[_-]?)?key$|token|authorization|secret/i.test(key))
    .slice(0, 32).map(([key, item]) => [key, boundedValue(item, depth + 1, remaining)]));
}

function seriesTimestamp(value, period) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d:\d\d)?$/.test(value)) return null;
  const day = value.slice(0, 10);
  if (period < 1440 && value.length !== 19) return null;
  const time = Date.parse((period >= 1440 ? day + "T00:00:00" : value.replace(" ", "T")) + "Z") / 1000;
  return Number.isFinite(time) && calendarDate(time) === day ? time : null;
}

function indicatorValues(raw, interval) {
  const byTime = new Map();
  for (const row of Array.isArray(raw?.values) ? raw.values : []) {
    const time = seriesTimestamp(row?.datetime, interval);
    if (time == null) continue;
    const values = Object.fromEntries(Object.entries(row).slice(0, 25).flatMap(([key, raw]) => {
      const numeric = providerNumber(raw);
      return key === "time" || key === "complete" || /lagging|chikou/i.test(key) || !Number.isFinite(numeric) ? [] : [[key, numeric]];
    }));
    if (Object.keys(values).length) byTime.set(time, { ...values, time, complete: true });
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

export function createChartAnalystData(chart, anchor, { getKey, getPlan, query, reserve, scanPatterns, currentMarket = true, now = Date.now }) {
  const listing = listingFor(chart);
  const cutoff = comparisonCutoff(chart);
  const end = chart.candles.at(-1).time;
  const atStart = Math.floor(now() / 1000);
  const allowCurrent = currentMarket && anchor == null && chart.latestCandleTime === end &&
    Number.isFinite(chart.asOf) && Math.abs(atStart - chart.asOf) <= 120;
  const timezone = chart.instrument?.exchange_timezone || "UTC";
  let credentials;
  const requested = new Map();
  const canBind = (spec) => Object.keys(listing).every((name) => spec.params.some((field) => field.name === name));
  const available = (spec) => canBind(spec) && (allowCurrent || isSeries(spec));
  const scope = { listing: chart.symbol, cutoff, timezone, allowCurrent };

  function account() {
    credentials ??= (async () => {
      const key = await getKey();
      if (!key) throw fault(403, "The workspace does not have a configured Twelve Data key.");
      return { key, plan: (await getPlan(key)).plan };
    })();
    return credentials;
  }

  function discover(search) {
    const terms = String(search ?? "").toLowerCase().match(/[a-z0-9_/-]+/g)?.slice(0, 8) || [];
    return publicSpecs.filter(available).map((spec) => ({
      spec,
      score: terms.reduce((total, term) => total + (spec.route.includes(term) ? 8 : 0) +
        (spec.title?.toLowerCase().includes(term) ? 3 : 0) +
        (spec.group?.toLowerCase().includes(term) ? 1 : 0), 0),
    })).filter(({ score }) => !terms.length || score > 0).sort((a, b) => b.score - a.score).slice(0, 12)
      .map(({ spec }) => ({ route: spec.route, title: spec.title, plan: spec.plan, credits: spec.cost,
        description: spec.description?.replace(/<[^>]*>/g, " ").slice(0, 190),
        parameters: spec.params.filter(({ name }) => !boundFields.has(name)).slice(0, 18)
          .map(({ name, required, schema }) => ({ name, required, type: schema?.type, default: schema?.default,
            ...(Array.isArray(schema?.enum) ? { options: schema.enum.slice(0, 12) } : {}) })),
      }));
  }

  function fetchRoute(route, input = {}, signal) {
    const spec = publicSpecs.find((candidate) => candidate.route === route);
    if (!spec || !available(spec))
      throw fault(400, "That endpoint cannot verify this market at the selected cutoff. Discover an eligible historical time series or indicator instead.");
    if (!input || Array.isArray(input) || typeof input !== "object" || Object.keys(input).length > 12)
      throw fault(400, "Provide a small set of documented query parameters.");
    for (const [name, value] of Object.entries(input)) {
      if (boundFields.has(name) || /(?:symbol|ticker|exchange|figi|isin|cusip|mic_code|currency)/i.test(name) ||
          !spec.params.some((field) => field.name === name) || !["number", "boolean", "string"].includes(typeof value) ||
          String(value).length > 100) throw fault(400, "An unsupported query field was requested. The listing and cutoff come from the chart.");
    }
    const params = { ...input, ...listing };
    const supported = new Set(spec.params.map(({ name }) => name));
    const set = (name, value) => { if (supported.has(name)) params[name] = value; };
    const series = isSeries(spec);
    let interval, count;
    if (supported.has("interval")) {
      interval = Object.hasOwn(intervals, input.interval) ? Number(input.interval) :
        Number(Object.keys(intervals).find((n) => intervals[n] === input.interval));
      if (input.interval == null) interval = chart.intervalMinutes;
      if (!Object.hasOwn(intervals, interval)) throw fault(400, "Choose a supported chart interval.");
      set("interval", intervals[interval]);
    }
    if (series && !Number.isFinite(cutoff)) throw fault(409, "No bounded history is available for this chart.");
    set("timezone", "UTC");
    set("format", "JSON");
    set("order", "asc");
    if (supported.has("outputsize")) {
      count = input.outputsize == null ? (series ? 40 : 8) : Number(input.outputsize);
      if (!Number.isSafeInteger(count) || count < 1 || count > 260)
        throw fault(400, "Choose a sample between 1 and 260 observations.");
      set("outputsize", count + Number(series) * 2);
    }
    for (const [field, max] of [["page", 5], ["page_size", 40]]) {
      if (input[field] != null && (!Number.isSafeInteger(Number(input[field])) || Number(input[field]) < 1 || Number(input[field]) > max))
        throw fault(400, "Choose a smaller page for this data request.");
    }
    if (series) {
      set("adjust", "splits");
      set("centered", false);
      set("include_ahead_span_period", false);
      const until = interval < 1440 ? utcDatetime(cutoff) : calendarDate(exchangeDay(cutoff, timezone));
      if (input.start_date !== undefined && (typeof input.start_date !== "string" ||
          !/^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}:\d{2})?$/.test(input.start_date) ||
          input.start_date.replace(" ", "T") > until))
        throw fault(400, "Choose a start date at or before the chart cutoff.");
      set("end_date", until);
    }
    const id = JSON.stringify([route, Object.entries(params).sort()]);
    if (!requested.has(id)) {
      const request = (async () => {
        signal?.throwIfAborted();
        const { key, plan } = await account();
        signal?.throwIfAborted();
        if (!eligible(plan, spec.plan)) throw fault(403, "This data needs a different Twelve Data plan.");
        const valid = prepare(route, params, plan);
        const observedAt = Math.floor(now() / 1000);
        const raw = await query(key, valid.endpoint, valid.params, () => reserve(key, plan, valid.cost));
        signal?.throwIfAborted();
        const reported = raw?.meta ?? raw;
        if ((typeof reported?.symbol === "string" && reported.symbol.toUpperCase() !== listing.symbol.toUpperCase()) ||
            (listing.mic_code && typeof reported?.mic_code === "string" && reported.mic_code.toUpperCase() !== listing.mic_code.toUpperCase()) ||
            (listing.exchange && typeof reported?.exchange === "string" && reported.exchange.toUpperCase() !== listing.exchange.toUpperCase()))
          throw fault(502, "Twelve Data returned a different market listing.");
        if (series) {
          const rows = route === "/time_series"
            ? providerRows(raw, interval).map((bar) => ({ ...bar, complete: true })) : indicatorValues(raw, interval);
          const confirmed = closedBy(rows, interval, Math.min(cutoff, observedAt), timezone);
          const data = confirmed.slice(-(count || 40));
          return { source: "Twelve Data", symbol: chart.symbol, route, params: valid.params, cutoff, interval,
            received: rows.length, returned: data.length, data };
        }
        return { source: "Twelve Data", symbol: chart.symbol, route, retrievedAt: Math.floor(now() / 1000), data: boundedValue(raw) };
      })();
      requested.set(id, request);
    }
    return requested.get(id);
  }

  async function run(request, signal) {
    if (request.tool === "discover") return discover(request.search);
    if (request.tool === "fetch") return fetchRoute(request.route, request.params, signal);
    if (request.tool === "scan_patterns" && scanPatterns) {
      const selected = request.intervals;
      if (!Array.isArray(selected) || selected.length < 1 || selected.length > 4)
        throw fault(400, "Choose up to four supported intervals for this pattern lookup.");
      return scanPatterns(chart.symbol, selected, { cutoff, start: request.start, lookback: request.lookback, name: request.name, signal });
    }
    throw fault(400, "Choose a supported Twelve Data research tool.");
  }

  return { scope, run };
}
