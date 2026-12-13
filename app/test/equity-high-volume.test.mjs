import { test } from "node:test";
import assert from "node:assert/strict";
import { runEquityHighVolume, validateEquityScreen } from "../equity-high-volume.mjs";
import { nifty500Universe } from "../nifty500-universe.mjs";

const standard = { mode: "screen", strategy: "equityHighVolume", universe: "NIFTY500",
  highWeeks: 52, withinPct: 5, volumePeriod: 20, minVolumeMultiple: 1.5 };
const latest = { ...standard, session: "latest" };
const weekend = Date.parse("2026-12-13T18:00:00+05:30");
const monday = Date.parse("2026-12-14T11:02:30+05:30");
const lastDate = "2026-12-11";
const fridayClose = Date.parse("2026-12-11T15:30:00+05:30") / 1000;
const venue = { exchange: "NSE", mic_code: "XNSE", currency: "INR" };

function quote(symbol, fields = {}) {
  return {
    symbol, ...venue, datetime: lastDate, close: "95", high: "96", volume: "150",
    fifty_two_week: { high: "100" }, average_volume: "1000000", ...fields,
  };
}

function weekdayBars(end = lastDate, sessionVolume = 150) {
  const bars = [];
  for (let day = new Date(end); bars.length < 35; day.setUTCDate(day.getUTCDate() - 1)) {
    const datetime = day.toISOString().slice(0, 10);
    if (day.getUTCDay() === 0 || day.getUTCDay() === 6 || datetime === "2026-11-24" || datetime === "2026-11-10") continue;
    bars.push({ datetime, close: "95", high: "100", volume: String(!bars.length ? sessionVolume : 100) });
  }
  return bars;
}

function daily(symbol, values = weekdayBars(), fields = {}) {
  return { status: "ok", meta: { symbol, interval: "1day", ...venue, ...fields }, values };
}

function setup({ symbols = ["RELIANCE"], response = {}, limit = 610, plan = "pro" } = {}) {
  const members = symbols.map(symbol => ({ symbol, name: symbol + " Limited", listing: symbol + "@XNSE", series: "EQ" }));
  const reads = [], charged = [];
  const fixture = {
    getKey: async () => "synthetic-read-only-key",
    getPlan: async () => ({ plan, minuteLimit: limit }),
    reserve(key, tier, credits) { charged.push({ key, tier, credits }); },
    async query(_key, endpoint, params, charge, _format, options) {
      assert.deepEqual([params.exchange, params.mic_code, params.interval], ["NSE", "XNSE", "1day"]);
      assert.equal(options.cache, false);
      charge();
      const requested = params.symbol.split(",");
      reads.push({ endpoint, requested, params });
      const result = requested.map(symbol => response[endpoint]?.(symbol, params) ??
        (endpoint === "quote" ? quote(symbol) : daily(symbol)));
      if (result.length === 1) return result[0];
      return Object.fromEntries(requested.map((symbol, index) => [symbol + ":NSE", result[index]]));
    },
    universe: { members, source: { publisher: "NSE Indices Limited", membershipDate: null } },
  };
  return { fixture, reads, charged };
}

test("validates exact Nifty 500 screen plans and defaults to today's session", () => {
  assert.deepEqual(validateEquityScreen(standard), { ...standard, session: "today" });
  assert.equal(validateEquityScreen({ ...standard, highWeeks: 1, withinPct: 0, volumePeriod: 200 }).volumePeriod, 200);
  for (const change of [{ mode: "backtest" }, { universe: "NIFTY50" }, { session: "yesterday" },
    { highWeeks: 53 }, { withinPct: 100 }, { volumePeriod: 20.5 }, { minVolumeMultiple: 0 }, { unknown: true }]) {
    assert.throws(() => validateEquityScreen({ ...standard, ...change }), { status: 400 });
  }
});

test("a weekend and an official holiday have no session and perform no provider work", async () => {
  const { fixture, reads } = setup();
  fixture.getKey = async () => assert.fail("No account lookup for a closed date");
  for (const timestamp of [weekend, Date.parse("2026-11-24T12:00:00+05:30"), Date.parse("2026-01-15T12:00:00+05:30")]) {
    const result = await runEquityHighVolume(standard, fixture, timestamp);
    assert.equal(result.status, "no-session");
    assert.equal(result.sessionStatus, "no-session");
    assert.equal(result.coverage.missing, 1);
    assert.equal(result.coverage.reasons[0].code, "no-session");
    assert.equal(result.priceKind, null);
  }
  assert.deepEqual(reads, []);
});

test("before regular open and while closing trades settle, today's screen avoids provider work", async () => {
  const { fixture, reads } = setup();
  for (const [time, code] of [["08:45", "pre-open"], ["15:59", "awaiting-close"]]) {
    const result = await runEquityHighVolume(standard, fixture, Date.parse("2026-12-14T" + time + ":00+05:30"));
    assert.equal(result.coverage.reasons[0].code, code);
    assert.equal(result.sessionDate, "2026-12-14");
  }
  assert.deepEqual(reads, []);
});

test("latest explicitly evaluates Friday close with the 20 prior NSE sessions only", async () => {
  const { fixture, reads } = setup({ response: { time_series: symbol => daily(symbol, [
    { datetime: "2026-12-14", high: "900", close: "900", volume: "1000000" },
    ...weekdayBars(lastDate, 150), { datetime: "2026-11-24", high: "900", volume: "1000000" },
  ]) } });
  const result = await runEquityHighVolume(latest, fixture, weekend);
  assert.deepEqual([result.status, result.sessionStatus, result.sessionDate], ["complete", "closed", lastDate]);
  assert.equal(result.asOf, weekend / 1000);
  assert.equal(result.volumeStatus, "complete-session");
  assert.equal(result.highWindow.from, "2025-12-12");
  assert.equal(result.universeSource.publisher, "NSE Indices Limited");
  assert.deepEqual(result.matches.map(({ price, high, distancePct, volume, averageVolume, volumeMultiple, priceAsOf, priceKind }) =>
    [price, high, distancePct, volume, averageVolume, volumeMultiple, priceAsOf, priceKind]),
  [[95, 100, 5, 150, 100, 1.5, fridayClose, "session-close"]]);
  assert.equal(reads[0].params.eod, "true");
  assert.equal(reads[1].params.end_date, "2026-12-12T00:00:00");
  assert.equal(reads[1].params.adjust, "splits");
});

test("today's after-close screen requires the same session and labels a published close", async () => {
  const { fixture } = setup();
  const result = await runEquityHighVolume(standard, fixture, Date.parse("2026-12-11T18:00:00+05:30"));
  assert.equal(result.sessionDate, lastDate);
  assert.equal(result.status, "complete");
  assert.equal(result.matches[0].priceKind, "session-close");
});

test("EOD access during the day requires current-session pricing and volume before scanning", async () => {
  const { fixture, reads } = setup({ symbols: ["RELIANCE", "INFY", "TCS"] });
  const result = await runEquityHighVolume(standard, fixture, monday);
  assert.deepEqual([result.status, result.sessionStatus, result.sessionDate], ["unavailable", "open", "2026-12-14"]);
  assert.equal(result.coverage.missing, 3);
  assert.equal(result.coverage.reasons[0].code, "intraday-unavailable");
  assert.equal(result.matches.length, 0);
  assert.deepEqual(reads.map(row => [row.endpoint, row.requested]), [["quote", ["RELIANCE"]]]);
});

test("intraday uses a timestamped observation, today's cumulative volume and only earlier completed bars", async () => {
  const timestamp = Date.parse("2026-12-14T11:01:00+05:30") / 1000;
  const { fixture, reads } = setup({ symbols: ["RELIANCE", "OTHER", "FUTURE"], response: {
    quote: symbol => quote(symbol, { datetime: "2026-12-14", volume: "225",
      timestamp: Date.parse("2026-12-14T00:00:00+05:30") / 1000,
      last_quote_at: symbol === "OTHER" ? timestamp - 3600 : symbol === "FUTURE" ? timestamp + 180 : timestamp }),
    time_series: symbol => daily(symbol, [
      { datetime: "2026-12-14", close: "900", high: "900", volume: "10000000" },
      ...weekdayBars(lastDate, 100),
    ]),
  } });
  const result = await runEquityHighVolume(standard, fixture, monday);
  assert.equal(result.status, "partial");
  assert.equal(result.coverage.reasons[0].code, "intraday-unavailable");
  assert.equal(result.coverage.missing, 2);
  assert.deepEqual(result.matches.map(row => [row.price, row.volume, row.averageVolume, row.volumeMultiple, row.priceAsOf]),
    [[95, 225, 100, 2.25, timestamp]]);
  assert.equal(result.priceKind, "last-trade");
  assert.equal(result.volumeStatus, "session-to-date");
  assert.equal(reads[0].params.eod, "false");
  assert.equal(reads.at(-1).params.end_date, "2026-12-14T00:00:00");
});

test("shorter calendar windows use daily highs inside the range and require uninterrupted evidence", async () => {
  const { fixture, reads } = setup({ symbols: ["RELIANCE", "GAP"], response: { time_series: symbol => {
    const rows = weekdayBars().map(bar => ({ ...bar, high: bar.datetime === "2026-12-04" ? "100" : "98" }));
    rows.push({ datetime: "2026-12-03", close: "900", high: "900", volume: "500000" });
    return daily(symbol, symbol === "GAP" ? rows.filter(bar => bar.datetime !== "2026-12-08") : rows);
  } } });
  const result = await runEquityHighVolume({ ...latest, highWeeks: 1, volumePeriod: 2 }, fixture, weekend);
  assert.equal(result.status, "partial");
  assert.equal(result.matches[0].high, 100);
  assert.equal(result.matches[0].highSource, "daily-highs");
  assert.equal(result.coverage.unavailable[0].code, "high-unavailable");
  assert.deepEqual(reads.map(row => row.endpoint), ["time_series"]);
});

test("partial coverage counts conclusive misses and preserves wrong-listing and missing-volume reasons", async () => {
  const { fixture, reads } = setup({ symbols: ["RELIANCE", "FAR", "BADMIC", "MISSING", "SMALL"], response: {
    quote: symbol => quote(symbol, { ...(symbol === "FAR" ? { close: "80" } : {}),
      ...(symbol === "BADMIC" ? { mic_code: "XBOM" } : {}), ...(symbol === "SMALL" ? { volume: "149" } : {}) }),
    time_series: symbol => daily(symbol, symbol === "MISSING" ? weekdayBars().filter(({ datetime }) => datetime !== "2026-11-25") :
      weekdayBars(), symbol === "BADMIC" ? { mic_code: "XBOM" } : {}),
  } });
  const result = await runEquityHighVolume(latest, fixture, weekend);
  assert.equal(result.status, "partial");
  assert.deepEqual(result.matches.map(row => row.symbol), ["RELIANCE"]);
  assert.equal(result.coverage.evaluated, 3);
  assert.equal(result.coverage.missing, 2);
  assert.deepEqual(result.coverage.unavailable.map(({ symbol, code }) => [symbol, code]),
    [["BADMIC", "listing-unverified"], ["MISSING", "prior-volumes-unavailable"]]);
  assert.equal(reads.filter(row => row.endpoint === "time_series").flatMap(row => row.requested).includes("FAR"), false);
});

test("batch credits are attributed per listing, and a new threshold reuses the same NSE evidence", async () => {
  const symbols = nifty500Universe.members.map(member => member.symbol);
  const originalCandidates = new Set(["RELIANCE", "INFY"]), added = new Set(["TCS", "SBIN"]);
  const { fixture, reads, charged } = setup({ symbols, response: { quote: symbol =>
    quote(symbol, { close: originalCandidates.has(symbol) ? "95" : added.has(symbol) ? "93" : "80" }) } });
  const result = await runEquityHighVolume(latest, fixture, weekend);
  assert.equal(result.coverage.total, 500);
  assert.equal(result.coverage.evaluated, 500);
  assert.equal(result.status, "complete");
  assert.deepEqual(result.matches.map(row => row.symbol), ["INFY", "RELIANCE"]);
  assert.equal(charged.reduce((sum, entry) => sum + entry.credits, 0), 502);
  assert.ok(reads.every(row => row.requested.length <= 20));
  const priorReads = reads.length;
  const revised = await runEquityHighVolume({ ...latest, withinPct: 8 }, fixture, weekend);
  assert.equal(revised.coverage.evaluated, 500);
  assert.deepEqual(reads.slice(priorReads).map(row => [row.endpoint, [...row.requested].sort()]), [["time_series", ["SBIN", "TCS"]]]);
});

test("simultaneous screens share pending quote and history even with different thresholds", async () => {
  const { fixture, reads } = setup({ symbols: ["RELIANCE", "INFY"] });
  const outcomes = await Promise.all([
    runEquityHighVolume(latest, fixture, weekend),
    runEquityHighVolume({ ...latest, withinPct: 6 }, fixture, weekend),
  ]);
  assert.deepEqual(outcomes.map(run => run.status), ["complete", "complete"]);
  assert.deepEqual(reads.map(row => [row.endpoint, row.requested]), [
    ["quote", ["RELIANCE"]], ["quote", ["INFY"]], ["time_series", ["RELIANCE", "INFY"]],
  ]);
});

test("per-listing quota errors preserve partial evidence and stop further upstream reads", async () => {
  const symbols = ["RELIANCE", ...Array.from({ length: 41 }, (_, i) => "ITEM" + i)];
  const { fixture, reads } = setup({ symbols, response: { quote: symbol => symbol === "ITEM1" ?
    { status: "error", code: 429 } : quote(symbol, { close: "80" }) } });
  const result = await runEquityHighVolume(latest, fixture, weekend);
  assert.equal(result.status, "partial");
  assert.equal(result.coverage.evaluated, 20);
  assert.equal(result.coverage.missing, 22);
  assert.equal(result.coverage.reasons[0].code, "credit-limit");
  assert.deepEqual(reads.map(row => row.requested.length), [1, 20]);
  const retry = await runEquityHighVolume(latest, fixture, weekend);
  assert.equal(retry.coverage.missing, 22);
  assert.equal(reads.length, 2);
});

test("capacity preflight uses available credits without querying the full NSE roster on Basic", async () => {
  const constrained = setup({ symbols: ["A", "B", "C", "D", "E", "F"], limit: 4,
    response: { quote: symbol => quote(symbol, { close: "80" }) } });
  const result = await runEquityHighVolume(latest, constrained.fixture, weekend);
  assert.equal(result.coverage.evaluated, 4);
  assert.equal(result.coverage.reasons[0].count, 2);
  assert.deepEqual(constrained.reads.map(row => row.requested.length), [1, 3]);
  const basic = setup({ plan: "basic" });
  const denied = await runEquityHighVolume(latest, basic.fixture, weekend);
  assert.equal(denied.coverage.reasons[0].code, "provider-access");
  assert.deepEqual(basic.reads, []);
});

test("NSE special weekend sessions are present and unknown calendars remain unknown", async () => {
  const { fixture } = setup();
  const special = await runEquityHighVolume(standard, fixture, Date.parse("2026-11-08T14:22:00+05:30"));
  assert.equal(special.sessionStatus, "open");
  const unknown = await runEquityHighVolume(standard, fixture, Date.parse("2027-01-05T11:00:00+05:30"));
  assert.equal(unknown.sessionStatus, "unknown");
  assert.equal(unknown.coverage.reasons[0].code, "calendar-unavailable");
});


test("retry after quota resets requests only the unassessed listings", async context => {
  let now = Date.now(), exhausted = true;
  context.mock.method(Date, "now", () => now);
  const { fixture, reads } = setup({ symbols: ["RELIANCE", "OTHER", "LIMITED"], response: {
    quote: symbol => symbol === "LIMITED" && exhausted ? { status: "error", code: 429 } : quote(symbol, { close: "80" }),
  } });
  const partial = await runEquityHighVolume(latest, fixture, weekend);
  assert.equal(partial.coverage.evaluated, 2);
  assert.equal(partial.coverage.missing, 1);
  now += 61_000;
  exhausted = false;
  const resumed = await runEquityHighVolume(latest, fixture, weekend);
  assert.equal(resumed.status, "complete");
  assert.deepEqual(reads.map(row => row.requested), [["RELIANCE"], ["OTHER", "LIMITED"], ["LIMITED"]]);
});

test("a provider outage doesn't trigger a full pass over the universe", async () => {
  const { fixture } = setup({ symbols: nifty500Universe.members.map(member => member.symbol) });
  let attempted = 0;
  fixture.query = async () => {
    attempted++;
    throw Object.assign(new Error("synthetic outage"), { status: 502 });
  };
  const result = await runEquityHighVolume(latest, fixture, weekend);
  assert.equal(attempted, 1);
  assert.equal(result.priceKind, null);
  assert.equal(result.coverage.reasons[0].code, "provider-unavailable");
  assert.equal(result.coverage.reasons[0].count, 500);
});
