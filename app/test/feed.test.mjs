import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { aggregate, chartService, updateNative } from "../chart-service.mjs";
import { barDelta, providerRows } from "../feed-bars.mjs";

const epoch = Date.parse("2026-11-12T12:00:00Z") / 1000;
const timestamp = (offset) =>
  new Date((epoch + offset) * 1000).toISOString().slice(0, 19);
const prices = (
  offset,
  close,
  {
    open = close,
    high = Math.max(open, close),
    low = Math.min(open, close),
    volume,
  } = {},
) => ({
  datetime: timestamp(offset),
  open,
  high,
  low,
  close,
  ...(volume == null ? {} : { volume }),
});
const url = (interval = 1, indicators = "") =>
  new URL(
    "http://local/?symbol=BTC%2FUSD&interval=" +
      interval +
      "&indicators=" +
      indicators,
  );

class Stream extends EventEmitter {
  events = [];
  writableLength = 0;
  ended = false;
  writeHead() {}
  write(packet) {
    if (packet.startsWith("event: ")) {
      const [event, data] = packet.split("\n");
      this.events.push({ type: event.slice(7), ...JSON.parse(data.slice(6)) });
    }
  }
  end() {
    this.ended = true;
    this.emit("close");
  }
}

function fixture(t, options = {}) {
  t.mock.timers.enable({
    apis: ["Date", "setInterval", "setTimeout"],
    now: (options.now ?? epoch) * 1000,
  });
  const sockets = [],
    requests = [];
  let credits = 0;
  const feed = chartService({
    getKey: options.getKey ?? (async () => "fixture"),
    getPlan: options.getPlan ?? (async () => ({ plan: "basic" })),
    limit: (key, plan, cost) => {
      credits += cost;
      options.reserve?.(key, plan, cost);
    },
    openSocket() {
      const socket = {
        readyState: 1,
        close() {
          this.readyState = 3;
        },
        fail(code = 1006) {
          this.close();
          this.onclose({ code });
        },
        tick(offset, price, extra = {}) {
          this.onmessage({
            data: JSON.stringify({
              event: "price",
              symbol: "BTC/USD",
              timestamp: epoch + offset,
              price,
              ...extra,
            }),
          });
        },
      };
      sockets.push(socket);
      return socket;
    },
    query: async (_key, _endpoint, params, charge) => {
      charge();
      requests.push(params);
      if (params.start_date)
        return { values: (await options.reconcile?.(params)) ?? [] };
      return {
        meta: options.meta,
        values: (await options.initial?.(params)) ?? [prices(0, 10)],
      };
    },
  });
  t.after(() => feed.close());
  return { feed, sockets, requests, credits: () => credits };
}

test("an explicit initial interval overlaps the seed using one key and budget with duplicate and warm connections", async (t) => {
  const seed = Promise.withResolvers(), initial = Promise.withResolvers();
  const reservations = [];
  let keyReads = 0, planReads = 0;
  const { feed, sockets, requests, credits } = fixture(t, {
    getKey: async () => { keyReads++; return "fixture"; },
    getPlan: async (key) => { assert.equal(key, "fixture"); planReads++; return { plan: "basic" }; },
    reserve: (...args) => reservations.push(args),
    initial: ({ interval }) => interval === "1min" ? seed.promise : initial.promise,
  });
  const open = feed.connect("BTC/USD", false, 15);
  const duplicate = feed.connect("BTC/USD", false, 15);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requests.map((params) => params.interval), ["1min", "15min"]);
  assert.deepEqual(reservations, [["fixture", "basic", 1], ["fixture", "basic", 1]]);
  assert.equal(keyReads, 1);
  assert.equal(planReads, 1);
  assert.equal(feed.current(), null);

  initial.resolve([prices(-900, 12, { volume: 20 }), prices(0, 13)]);
  seed.resolve([prices(0, 11)]);
  await Promise.all([open, duplicate]);
  assert.deepEqual(feed.current().readyIntervals, [1, 15]);
  assert.equal(sockets.length, 1);
  assert.deepEqual(feed.read(url(15)).candles.map(({ close, volume }) => [close, volume]), [[12, 20], [13, undefined]]);
  await feed.ensureInterval("BTC/USD", 15);
  await feed.connect("BTC/USD", false, 30);
  assert.deepEqual(feed.current().readyIntervals, [1, 15]);
  assert.equal(credits(), 2);
});

test("an initial interval failure preserves the seed and a later history retry is shared", async (t) => {
  const unavailable = Object.assign(new Error("Interval unavailable"), { status: 429 });
  let attempts = 0;
  const { feed, requests, credits } = fixture(t, {
    initial({ interval }) {
      if (interval === "1min") return [prices(0, 11)];
      if (++attempts === 1) throw unavailable;
      return [prices(0, 13)];
    },
  });
  assert.deepEqual(await feed.connect("BTC/USD", false, 15), { interval: 15, error: unavailable });
  assert.deepEqual(feed.current().readyIntervals, [1]);
  assert.equal(feed.read(url()).candles.at(-1).close, 11);
  await Promise.all([feed.ensureInterval("BTC/USD", 15), feed.ensureInterval("BTC/USD", 15)]);
  assert.equal(feed.read(url(15)).candles.at(-1).close, 13);
  assert.deepEqual(requests.map(({ interval }) => interval), ["1min", "15min", "15min"]);
  assert.equal(credits(), 3);
});

test("a failed seed or cancelled opening cannot replace the connected feed", async (t) => {
  const seed = Promise.withResolvers(), initial = Promise.withResolvers();
  const cancelled = Promise.withResolvers();
  const { feed, sockets, requests } = fixture(t, {
    initial({ symbol, interval }) {
      if (symbol === "ETH/USD") return interval === "1min" ? seed.promise : initial.promise;
      if (symbol === "AAPL") return cancelled.promise;
      return [prices(0, 10)];
    },
  });
  await feed.connect("BTC/USD");
  await assert.rejects(feed.connect("AAPL", true, 15), { status: 400 });
  assert.equal(requests.length, 1);
  const open = assert.rejects(feed.connect("ETH/USD", false, 15), /Seed unavailable/);
  seed.reject(new Error("Seed unavailable"));
  await new Promise((resolve) => setImmediate(resolve));
  const duplicate = assert.rejects(feed.connect("ETH/USD", false, 15), /Seed unavailable/);
  initial.resolve([prices(0, 13)]);
  await Promise.all([open, duplicate]);
  assert.equal(requests.length, 3);
  assert.equal(feed.current().symbol, "BTC/USD");
  assert.equal(sockets.length, 1);

  const pending = assert.rejects(feed.connect("AAPL", true, 10080), { status: 409 });
  await new Promise((resolve) => setImmediate(resolve));
  feed.disconnect();
  cancelled.resolve([prices(0, 100)]);
  await pending;
  assert.equal(feed.current().symbol, "BTC/USD");
  assert.equal(feed.current().state, "Disconnected");
  assert.equal(sockets.length, 1);
});

test("disconnect cancels queued listings and a cached reconnect awaiting credentials", async (t) => {
  const seed = Promise.withResolvers(), key = Promise.withResolvers();
  let pauseCredentials = false;
  const { feed, sockets, requests } = fixture(t, {
    getKey: () => pauseCredentials ? key.promise : "fixture",
    initial: ({ symbol }) => symbol === "ETH/USD" ? seed.promise : [prices(0, 12)],
  });
  await feed.connect("BTC/USD");
  const opening = assert.rejects(feed.connect("ETH/USD"), { status: 409 });
  const queued = assert.rejects(feed.connect("EUR/USD"), { status: 409 });
  await new Promise((resolve) => setImmediate(resolve));
  feed.disconnect();
  seed.resolve([prices(0, 10)]);
  await Promise.all([opening, queued]);
  assert.deepEqual(requests.map(({ symbol }) => symbol), ["BTC/USD", "ETH/USD"]);
  assert.equal(feed.current().state, "Disconnected");

  pauseCredentials = true;
  const cached = assert.rejects(feed.connect("BTC/USD"), { status: 409 });
  feed.disconnect();
  key.resolve("fixture");
  await cached;
  assert.equal(sockets.length, 1);
  await feed.connect("BTC/USD");
  assert.equal(sockets.length, 2, "A new command after disconnect is allowed");
});

test("a late tick corrects the previous minute for all SSE readers and a repeat does not advance the revision", async (t) => {
  const { feed, sockets } = fixture(t);
  await feed.connect("BTC/USD");
  const a = new Stream(),
    b = new Stream();
  feed.subscribe(url(), a);
  feed.subscribe(url(), b);
  sockets[0].tick(21, 11);
  sockets[0].tick(24, 12);
  t.mock.timers.tick(60_000);
  sockets[0].tick(62, 13);
  t.mock.timers.tick(50);
  const prior = a.events.at(-1);
  sockets[0].tick(35, 14);
  sockets[0].tick(21, 11);
  t.mock.timers.tick(50);
  const correction = a.events.at(-1);
  assert.ok(correction.revision > prior.revision);
  assert.equal(correction.streamId, a.events[0].streamId);
  assert.deepEqual(correction, b.events.at(-1));
  assert.deepEqual(correction.bars, [
    { time: epoch, open: 10, high: 14, low: 10, close: 14, complete: true },
  ]);
  assert.equal(correction.quotePrice, 13);
  assert.equal(correction.bar.time, epoch + 60);
  sockets[0].tick(35, 14);
  t.mock.timers.tick(50);
  assert.equal(a.events.at(-1).revision, correction.revision);
  a.writableLength = 110000;
  sockets[0].tick(66, 13.5);
  t.mock.timers.tick(50);
  assert.equal(a.ended, true);
  assert.equal(b.events.at(-1).bar.close, 13.5);
});

test("a resumed feed requests one guarded minute range and repairs present bars without inventing missing intervals", async (t) => {
  const { feed, sockets, requests, credits } = fixture(t, {
    initial: () => [prices(0, 10)],
    reconcile: () => [
      prices(60, 12, { open: 10, high: 12, low: 9, volume: "0" }),
      prices(120, 13, { open: 12, high: 14, low: 11 }),
      prices(240, 99), // Outside the requested range.
    ],
  });
  await feed.connect("BTC/USD");
  await feed.ensureInterval("BTC/USD", 5);
  const oneMinute = new Stream(),
    fiveMinute = new Stream();
  feed.subscribe(url(), oneMinute);
  feed.subscribe(url(5), fiveMinute);
  sockets[0].tick(65, 15);
  sockets[0].fail();
  t.mock.timers.tick(3000);
  assert.equal(
    requests.length,
    2,
    "opening a replacement socket costs no REST credits",
  );
  t.mock.timers.tick(237_000);
  sockets[1].tick(240, 17);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(50);
  assert.deepEqual(requests.at(-1), {
    symbol: "BTC/USD",
    interval: "1min",
    timezone: "UTC",
    outputsize: "3",
    order: "asc",
    start_date: timestamp(60),
    end_date: timestamp(180),
  });
  assert.equal(credits(), 3);
  const repaired = oneMinute.events.at(-1);
  assert.deepEqual(repaired.recovery, {
    state: "checked",
    from: epoch + 60,
    to: epoch + 180,
    checkedFrom: epoch + 60,
    rows: 2,
  });
  assert.deepEqual(
    repaired.bars.map((bar) => [bar.time - epoch, bar.close, bar.volume]),
    [
      [60, 12, 0],
      [120, 13, undefined],
      [240, 17, undefined],
    ],
  );
  assert.deepEqual(fiveMinute.events.at(-1).bars, [
    { time: epoch, open: 10, high: 17, low: 9, close: 17, complete: false },
  ]);
  sockets[1].tick(125, 90);
  t.mock.timers.tick(50);
  assert.equal(oneMinute.events.at(-1).revision, repaired.revision);
  assert.deepEqual(
    feed.read(url()).candles.map((bar) => bar.time - epoch),
    [0, 60, 120, 240],
  );
});

test("returning SSE readers wake one idle feed and reconcile only the missed range", async (t) => {
  const { feed, sockets, requests, credits } = fixture(t, {
    reconcile: () => [prices(60, 12, { volume: 9 })],
  });
  await feed.connect("BTC/USD");
  const original = new Stream();
  feed.subscribe(url(), original);
  sockets[0].tick(0, 11);
  original.end();

  t.mock.timers.tick(30_000);
  const earlyReturn = new Stream();
  feed.subscribe(url(), earlyReturn);
  assert.equal(sockets.length, 1, "a quick return keeps the existing transport");
  earlyReturn.end();
  t.mock.timers.tick(95_000);
  const idle = feed.read(url());
  assert.equal(sockets[0].readyState, 3);
  assert.equal(idle.state, "Disconnected");

  const a = new Stream(), b = new Stream();
  feed.subscribe(url(), a);
  feed.subscribe(url(), b);
  assert.equal(sockets.length, 2, "returning viewers share one replacement socket");
  assert.equal(credits(), 1, "resuming cached history does not spend another history credit");
  assert.equal(a.events[0].state, "Connecting");
  assert.equal(a.events[0].streamId, idle.streamId);
  assert.deepEqual(a.events[0].candles, idle.candles);
  assert.deepEqual(b.events[0], a.events[0]);

  sockets[1].tick(125, 13);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(50);
  const repaired = a.events.at(-1);
  assert.equal(repaired.state, "Streaming");
  assert.equal(repaired.recovery.state, "checked");
  assert.deepEqual(repaired, b.events.at(-1));
  assert.deepEqual(requests.slice(1).map(({ start_date, end_date }) => [start_date, end_date]), [[timestamp(0), timestamp(60)]]);
  assert.equal(feed.read(url()).candles.find((bar) => bar.time === epoch + 60).volume, 9);
});

for (const elapsed of [30_000, 60_000]) {
  test("an explicit disconnect prevents idle resume after " + elapsed / 1000 + " seconds", async (t) => {
    const { feed, sockets, requests } = fixture(t);
    await feed.connect("BTC/USD");
    const original = new Stream();
    feed.subscribe(url(), original);
    original.end();
    t.mock.timers.tick(elapsed);
    feed.disconnect();
    t.mock.timers.tick(60_000);

    const returning = new Stream();
    feed.subscribe(url(), returning);
    assert.equal(returning.events[0].state, "Disconnected");
    assert.equal(sockets.length, 1);
    await feed.connect("BTC/USD");
    assert.equal(sockets.length, 2, "an explicit connect still reuses cached history");
    t.mock.timers.tick(50);
    assert.equal(returning.events.at(-1).state, "Connecting");
    assert.equal(requests.length, 1);
  });
}

test("an idle reader never turns a denied subscription into another socket attempt", async (t) => {
  const { feed, sockets, requests } = fixture(t);
  await feed.connect("BTC/USD");
  const original = new Stream();
  feed.subscribe(url(), original);
  sockets[0].onmessage({ data: JSON.stringify({ event: "subscribe-status", status: "error" }) });
  original.end();
  t.mock.timers.tick(120_000);

  const returning = new Stream();
  feed.subscribe(url(), returning);
  assert.equal(returning.events[0].state, "Historical prices · streaming unavailable");
  assert.equal(sockets.length, 1);
  assert.equal(requests.length, 1);
});

test("the feed reports a throttled repair and keeps serving prices", async (t) => {
  const { feed, sockets, requests } = fixture(t, {
    reconcile: () => {
      throw Error("Rate-limited fixture");
    },
  });
  await feed.connect("BTC/USD");
  const stream = new Stream();
  feed.subscribe(url(), stream);
  sockets[0].tick(59, 10);
  sockets[0].fail();
  t.mock.timers.tick(3000);
  sockets[1].tick(119, 11);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(50);
  assert.equal(stream.events.at(-1).recovery.state, "unavailable");
  sockets[1].fail();
  t.mock.timers.tick(6000);
  sockets[2].tick(120, 12);
  t.mock.timers.tick(50);
  assert.equal(stream.events.at(-1).recovery.state, "deferred");
  assert.equal(stream.events.at(-1).quotePrice, 12);
  assert.equal(stream.events.at(-1).state, "Streaming");
  assert.equal(requests.length, 2);
  feed.close();
  assert.equal(stream.ended, true);
  t.mock.timers.tick(30000);
  assert.equal(sockets.length, 3);
});

test("OHLC input is unique, sorted and valid, and replacing interior time requires a full frame", () => {
  const rows = providerRows(
    {
      values: [
        prices(180, 12),
        prices(60, 10),
        prices(120, 11, { high: 1 }),
        { datetime: null },
        prices(60, 13, { volume: "0" }),
        prices(240, 1, { open: true, high: 2, low: 0.9 }),
        prices(300, [1], { open: 1, high: 2, low: 0.9 }),
        prices(360, 11, { low: null }),
        prices(420, 12, { volume: "  " }),
      ],
    },
    1,
  );
  assert.deepEqual(
    rows.map((r) => [r.time - epoch, r.close, r.volume]),
    [
      [60, 13, 0],
      [180, 12, undefined],
      [420, 12, undefined],
    ],
  );
  assert.equal(
    barDelta(rows, [rows[0], { ...rows[1], time: epoch + 240 }, rows[2]], false),
    null,
  );
  assert.deepEqual(barDelta(rows, rows.slice(1), true), rows.slice(1));
});

test("malformed live prices and timestamps cannot update a chart or invent quote details", async (t) => {
  const { feed, sockets } = fixture(t);
  await feed.connect("BTC/USD");
  const before = feed.read(url());
  sockets[0].tick(10, true);
  sockets[0].tick(11, [1]);
  sockets[0].tick(12, 12, { timestamp: [epoch + 12] });
  assert.equal(feed.read(url()).revision, before.revision);
  assert.equal(feed.read(url()).quotePrice, 10);

  sockets[0].tick(15, "11.2", { bid: [11], ask: "11.5", day_volume: false });
  assert.equal(feed.read(url()).quotePrice, 11.2);
  assert.deepEqual(feed.sessions("BTC/USD").details, {
    time: epoch + 15, bid: null, ask: null, spreadBps: null, dayVolume: null,
  });
  sockets[0].tick(16, "1.13e1", { bid: "11.1", ask: 11.5, day_volume: "0" });
  assert.equal(feed.read(url()).quotePrice, 11.3);
  assert.equal(feed.sessions("BTC/USD").details.dayVolume, 0);
});

test("chart snapshots validate the stream and preserve the requested time scale", async (t) => {
  const { feed } = fixture(t);
  await feed.connect("BTC/USD");
  const live = feed.read(url());
  const capture = url();
  capture.searchParams.set("revision", live.revision);
  capture.searchParams.set("timeMode", "elapsed");
  capture.searchParams.set("streamId", live.streamId);
  const snap = feed.snapshot(capture);
  assert.equal(live.timeMode, "ordinal");
  assert.equal(snap.chart.timeMode, "elapsed");
  assert.equal(feed.getSnapshot(snap.id).streamId, live.streamId);
  capture.searchParams.set("timeMode", "invalid");
  assert.throws(() => feed.read(capture), /Unsupported time scale/);
  capture.searchParams.set("streamId", "a different server process");
  assert.throws(() => feed.snapshot(capture), /feed restarted/);
});

test("native candles retain evicted live minutes without rolling forward closed markets", async (t) => {
  const { feed, sockets } = fixture(t, {
    initial: (params) =>
      params.interval === "1min"
        ? Array.from({ length: 5000 }, (_, i) => prices((i - 5000) * 60, 10))
        : [prices(-300, 10)],
  });
  await feed.connect("BTC/USD");
  await feed.ensureInterval("BTC/USD", 5);
  const days = feed.read(url(5)).candles;
  sockets[0].tick(2, 6);
  sockets[0].tick(62, 15);
  t.mock.timers.setTime((epoch + 5000 * 60) * 1000);
  for (let i = 2; i <= 5000; i++) sockets[0].tick(i * 60, 20);
  const current = feed.read(url(5)).candles;
  const amended = current.find((row) => row.time === epoch);
  assert.equal(current[0].time, days[0].time);
  assert.deepEqual(amended, {
    time: epoch,
    open: 6,
    high: 20,
    low: 6,
    close: 20,
    complete: true,
  });
  assert.equal(feed.read(url()).candles.length, 5000);
  assert.equal(feed.read(url()).candles[0].time, epoch + 60);
});

test("daily live data uses the exchange date before UTC midnight and completes without a new candle", async (t) => {
  const day = Date.parse("2026-11-12") / 1000;
  const begin = day - 9 * 3600,
    end = begin + 86400;
  const { feed, sockets } = fixture(t, {
    now: begin,
    meta: { exchange_timezone: "Asia/Tokyo" },
    initial: (params) =>
      params.interval === "1day"
        ? [prices(day - epoch, 12)]
        : [prices(begin - epoch, 12)],
  });
  await feed.connect("BTC/USD");
  await feed.ensureInterval("BTC/USD", 1440);
  const reader = new Stream();
  feed.subscribe(url(1440), reader);
  sockets[0].tick(begin - epoch + 20, 16);
  t.mock.timers.tick(50);
  assert.deepEqual(reader.events.at(-1).bar, {
    time: day,
    open: 12,
    high: 16,
    low: 12,
    close: 16,
    complete: false,
  });
  t.mock.timers.setTime(end * 1000);
  t.mock.timers.tick(50);
  assert.deepEqual(reader.events.at(-1).bars, [
    { time: day, open: 12, high: 16, low: 12, close: 16, complete: true },
  ]);
});

test("native intraday bars preserve venue clock phase across both UK DST transitions", () => {
  const candle = (datetime) => ({
    time: Date.parse(datetime) / 1000,
    open: 10,
    high: 11,
    low: 9,
    close: 10,
  });
  const london = { exchange_timezone: "Europe/London", type: "Common Stock" };
  for (const [friday, monday, next] of [
    ["2026-03-27T16:00:00Z", "2026-03-30T07:00:00Z", "2026-03-30T11:00:00Z"],
    ["2026-10-23T15:00:00Z", "2026-10-26T08:00:00Z", "2026-10-26T12:00:00Z"],
  ]) {
    const rows = [candle(friday)];
    updateNative(rows, "VOD@XLON", 240, candle(monday), london);
    updateNative(rows, "VOD@XLON", 240, candle(next), london);
    assert.deepEqual(rows, [candle(friday), candle(monday), candle(next)]);
  }
  const utcReference = [candle("2026-03-27T16:00:00Z")];
  updateNative(utcReference, "BTC/USD", 240, candle("2026-03-30T07:00:00Z"), {
    ...london,
    type: "Digital Currency",
  });
  assert.deepEqual(utcReference.at(-1), candle("2026-03-30T04:00:00Z"));

  const ny = [candle("2026-03-06T18:30:00Z")];
  const monday = candle("2026-03-09T13:30:00Z");
  updateNative(ny, "SPY@ARCX", 240, monday, {
    exchange_timezone: "America/New_York",
    type: "ETF",
  });
  assert.deepEqual(ny.at(-1), monday);
});

test("minute rollups only publish volume when every minute in the bucket supplies it", () => {
  for (const interval of [1, 5, 15, 30, 45, 60, 120, 240, 480]) {
    const width = interval * 60;
    const start = Math.floor(epoch / width) * width;
    const rows = Array.from({ length: interval }, (_, i) => ({
      time: start + i * 60,
      open: 10,
      high: 12,
      low: 9,
      close: 11,
      volume: i === 0 ? 0 : 2,
    }));
    assert.equal(aggregate(rows, interval, start + width)[0].volume, (interval - 1) * 2);
    const missingVolume = rows.with(Math.min(1, interval - 1), {
      ...rows[Math.min(1, interval - 1)],
      volume: undefined,
    });
    assert.equal(aggregate(missingVolume, interval, start + width)[0].volume, undefined);
    if (interval > 1) {
      const missingMinute = rows.toSpliced(1, 1);
      assert.equal(aggregate(missingMinute, interval, start + width)[0].volume, undefined);
      assert.equal(aggregate(missingMinute, interval, start + width)[0].close, 11);
    }
  }
});

test("late minute ticks preserve completed authoritative history on every native interval", async (t) => {
  const nativePeriods = [
    ...[5, 15, 30, 45, 60, 120, 240, 480].map((interval) => ({
      interval,
      zone: "UTC",
      start: epoch - interval * 60,
      rollover: epoch,
      next: epoch,
    })),
    ...[
      [1440, "2026-12-31", "2027-01-01", "2027-01-01T05:00:00Z"],
      [10080, "2026-10-26", "2026-11-02", "2026-11-02T05:00:00Z"],
      [43200, "2026-01-01", "2026-02-01", "2026-02-01T05:00:00Z"],
    ].map(([interval, start, next, rollover]) => ({
      interval,
      zone: "America/New_York",
      start: Date.parse(start) / 1000,
      next: Date.parse(next) / 1000,
      rollover: Date.parse(rollover) / 1000,
    })),
  ];
  for (const { interval, zone, start, next, rollover } of nativePeriods) {
    await t.test(String(interval), async (subtest) => {
      const { feed, sockets, requests } = fixture(subtest, {
        now: rollover,
        meta: { exchange_timezone: zone },
        initial: ({ interval }) => interval === "1min"
          ? [prices(rollover - epoch - 60, 11)]
          : [prices(start - epoch, 12, { open: 10, high: 13, low: 9, volume: 100 })],
      });
      await feed.connect("BTC/USD");
      await feed.ensureInterval("BTC/USD", interval);
      const originallyClosed = feed.read(url(interval)).candles[0];
      assert.equal(originallyClosed.complete, true);
      sockets[0].tick(rollover - epoch - 30, 20);
      assert.equal(feed.read(url()).candles.at(-1).close, 20);
      assert.deepEqual(feed.read(url(interval)).candles, [originallyClosed]);
      sockets[0].tick(rollover - epoch, 14);
      const extended = feed.read(url(interval)).candles;
      assert.deepEqual(extended[0], originallyClosed);
      assert.equal(extended[1].time, next);
      assert.equal(extended[1].complete, false);
      assert.equal(extended[1].volume, undefined);
      assert.equal(requests.length, 2);
    });
  }
});

test("a quiet crypto connection discloses quote age and a fresh quote restores streaming", async (t) => {
  const { feed, sockets, requests } = fixture(t);
  await feed.connect("BTC/USD");
  const stream = new Stream();
  feed.subscribe(url(), stream);
  sockets[0].tick(0, 11);
  t.mock.timers.tick(119_000);
  assert.equal(stream.events.at(-1).state, "Streaming");
  t.mock.timers.tick(1000);
  const stale = stream.events.at(-1);
  assert.equal(stale.state, "Live price stale");
  assert.equal(stale.asOf - stale.quoteTime, 120);

  sockets[0].tick(0, 12);
  t.mock.timers.tick(50);
  assert.equal(stream.events.at(-1).state, "Live price stale");
  assert.equal(sockets.length, 1);
  assert.equal(requests.length, 1);

  sockets[0].tick(120, 13);
  t.mock.timers.tick(50);
  assert.equal(stream.events.at(-1).state, "Streaming");
  assert.equal(stream.events.at(-1).quotePrice, 13);
});

test("quiet session-based markets keep the connection state and observed tick time", async (t) => {
  const { feed, sockets } = fixture(t, { meta: { type: "Common Stock" } });
  await feed.connect("AAPL");
  const stream = new Stream(),
    view = url();
  view.searchParams.set("symbol", "AAPL");
  feed.subscribe(view, stream);
  sockets[0].tick(0, 11, { symbol: "AAPL" });
  t.mock.timers.tick(10 * 60_000);
  const last = stream.events.at(-1);
  assert.equal(last.state, "Streaming");
  assert.equal(last.asOf - last.quoteTime, 600);
  assert.equal(sockets.length, 1);
});
