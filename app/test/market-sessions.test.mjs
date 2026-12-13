import assert from "node:assert/strict";
import test from "node:test";
import {
  dubaiDateLabel,
  dubaiScheduleTime,
  dubaiSessionWindow,
  instrumentSession,
  regionalSessionSummary,
  sessionClock,
} from "../public/market-sessions.js";

const at = (iso) => Date.parse(iso) / 1000;
const newYork = (now) =>
  sessionClock(now).find(({ name }) => name === "New York");
const apple = {
  id: "AAPL",
  ticker: "AAPL",
  type: "Common Stock",
  exchange: "NASDAQ",
};
const euro = { id: "EUR/USD", type: "Forex" };

test("New York regional hours identify the Dubai day on both sides of midnight", () => {
  const londonNewYorkOverlap = at("2026-12-14T14:00:00Z");
  const regional = newYork(londonNewYorkOverlap);
  assert.equal(regional.active, true);
  assert.equal(
    dubaiSessionWindow(regional.window, londonNewYorkOverlap),
    "17:00–Tue 02:00",
  );

  const afterDubaiMidnight = at("2026-12-14T21:00:00Z");
  assert.equal(newYork(afterDubaiMidnight).active, true);
  assert.match(dubaiDateLabel(afterDubaiMidnight), /^Tue,? 15 Dec$/);
  assert.equal(
    dubaiSessionWindow(regional.window, afterDubaiMidnight),
    "Mon 17:00–Tue 02:00",
  );
  assert.equal(newYork(at("2026-12-14T22:00:00Z")).active, false);
});

test("a Dubai Sunday shows the next regional windows and no current overlap", () => {
  const now = at("2026-12-13T09:45:00Z");
  const sessions = sessionClock(now);
  assert.equal(
    sessions.some(({ active }) => active),
    false,
  );
  const { overlap, next } = regionalSessionSummary(sessions);
  assert.equal(overlap, null);
  assert.equal(next.name, "Sydney");
  assert.equal(dubaiScheduleTime(next.next.start, now), "Mon 00:00");
  assert.equal(
    dubaiSessionWindow(newYork(now).next, now),
    "Mon 17:00–Tue 02:00",
  );
});

test("the overlap ends at the first closing time while each market follows its own DST", () => {
  const usOnly = at("2026-03-16T12:00:00Z");
  const { overlap, next } = regionalSessionSummary(sessionClock(usOnly));
  assert.deepEqual(overlap, {
    names: ["London", "New York"],
    end: at("2026-03-16T16:00:00Z"),
  });
  assert.equal(next.name, "Sydney");
  assert.equal(dubaiScheduleTime(overlap.end, usOnly), "20:00");

  const ukAlso = at("2026-03-30T12:00:00Z");
  assert.equal(
    dubaiSessionWindow(newYork(ukAlso).window, ukAlso),
    "16:00–Tue 01:00",
  );
  assert.equal(
    dubaiScheduleTime(
      regionalSessionSummary(sessionClock(ukAlso)).overlap.end,
      ukAlso,
    ),
    "19:00",
  );
});

test("a listing's schedule is separate from the regional reference windows", () => {
  const sunday = at("2026-12-13T09:45:00Z");
  assert.deepEqual(
    instrumentSession(sunday, { id: "BTC/USD", type: "Crypto spot" }),
    {
      label: "Crypto spot",
      state: "continuous",
    },
  );
  const nasdaq = instrumentSession(sunday, apple);
  assert.equal(nasdaq.label, "Nasdaq regular session");
  assert.equal(nasdaq.state, "closed");
  assert.equal(dubaiScheduleTime(nasdaq.window.start, sunday), "Mon 18:30");

  assert.equal(
    instrumentSession(sunday, { id: "VOD@XLON", type: "Common Stock" }).state,
    "unavailable",
  );
  assert.equal(
    instrumentSession(sunday, { id: "XAU/USD", type: "Physical Currency" })
      .state,
    "unavailable",
  );
  assert.equal(
    instrumentSession(sunday, { id: "BTC/USD", type: "Crypto Futures" }).state,
    "unavailable",
  );

  const june = at("2026-06-01T13:30:00Z");
  const nyse = instrumentSession(june, { id: "SPY@ARCX", type: "ETF" });
  assert.equal(nyse.label, "NYSE Arca regular session");
  assert.equal(nyse.state, "open");
  assert.equal(dubaiSessionWindow(nyse.window, june), "17:30–Tue 00:00");
});

test("U.S. schedules observe holidays and early closes at their exact boundaries", () => {
  const holiday = at("2026-12-25T15:00:00Z");
  const christmas = instrumentSession(holiday, apple);
  assert.equal(christmas.state, "closed");
  assert.equal(christmas.holiday, true);
  assert.equal(dubaiScheduleTime(christmas.window.start, holiday), "Mon 18:30");

  const early = instrumentSession(at("2026-12-24T17:59:59Z"), apple);
  assert.equal(early.state, "open");
  assert.equal(early.window.end, at("2026-12-24T18:00:00Z"));
  const end = instrumentSession(early.window.end, apple);
  assert.equal(end.state, "closed");
  assert.equal(end.window.start, at("2026-12-28T14:30:00Z"));

  const nextYear = instrumentSession(at("2026-12-31T21:00:00Z"), apple);
  assert.equal(nextYear.window.start, at("2027-01-04T14:30:00Z"));
  assert.equal(
    instrumentSession(at("2028-01-03T15:00:00Z"), apple).state,
    "unavailable",
  );
});

test("the spot FX week rolls over at New York's Sunday and Friday 17:00", () => {
  const winter = at("2026-03-06T22:00:00Z");
  const closed = instrumentSession(winter, euro);
  assert.equal(closed.state, "closed");
  assert.equal(dubaiScheduleTime(closed.window.start, winter), "Mon 01:00");
  assert.equal(closed.window.start, at("2026-03-08T21:00:00Z"));
  assert.equal(
    instrumentSession(closed.window.start - 1, euro).state,
    "closed",
  );
  assert.equal(instrumentSession(closed.window.start, euro).state, "open");
  assert.equal(closed.window.end, at("2026-03-13T21:00:00Z"));
});
