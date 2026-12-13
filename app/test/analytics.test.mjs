import test from "node:test";
import assert from "node:assert/strict";
import { closedBy, comparisonCutoff } from "../comparison.mjs";
import { chartService } from "../chart-service.mjs";
import {
  measureMove,
  intervalReading,
  comparisonBars,
} from "../public/chart-evidence.js";
import { heikinAshi } from "../public/chart-tools.js";
import { deskSeries, lowerBound } from "../public/desk-series.js";
import { withStudies } from "../public/studies.js";
import { measurementTool } from "../public/measure.js";

const timestamp = (s) => Date.parse(s) / 1000;
const studyIds = [
  "sma20",
  "ema9",
  "bb20",
  "macd12x26x9",
  "atr14",
  "mom10",
  "roc10",
  "wma20",
  "rsi14",
];
function bars(count, origin = 0) {
  return Array.from({ length: count }, (_, i) => {
    const open = 100 + i * 0.003 + 2 * Math.sin(i / 11);
    const close = 100 + i * 0.003 + 2 * Math.cos(i / 14);
    return {
      time: origin + 60 * i,
      open,
      high: Math.max(open, close) + 1,
      low: Math.min(open, close) - 1,
      close,
      complete: true,
      volume: 10 + i,
    };
  });
}

function expectedRows(rows) {
  const ha = heikinAshi(rows);
  return withStudies(rows, studyIds).map((row, i) => ({
    ...row,
    haOpen: ha[i].open,
    haHigh: ha[i].high,
    haLow: ha[i].low,
    haClose: ha[i].close,
  }));
}

test("incremental studies and Heikin Ashi exactly match a complete recalculation after corrections", () => {
  const raw = bars(1600);
  const desk = deskSeries(studyIds, true);
  const live = raw.slice(0, 1024);
  assert.deepEqual(desk.history(live, 0), expectedRows(live));
  const noPricesChanged = desk.apply([], 1, raw[0].time);
  assert.deepEqual(noPricesChanged.changed, []);
  const savedTail = noPricesChanged.rows.at(-1);
  assert.equal(desk.apply([], 2).rows.at(-1), savedTail);

  let revision = 2;
  for (const requested of [1023, 1024, 800, 128, 389, 0, 1025]) {
    const row = raw[requested];
    const changed = { ...row, high: row.high + 3, close: row.high + 2 };
    const index = lowerBound(live, row.time);
    live.splice(index, live[index]?.time === row.time ? 1 : 0, changed);
    const prior = index > 0 ? desk.apply([], ++revision).rows[index - 1] : null;
    const result = desk.apply([changed], ++revision, live[0].time);
    assert.equal(result.changed[0].time, row.time);
    assert.deepEqual(result.rows, expectedRows(live));
    if (prior) assert.deepEqual(result.rows[index - 1], prior);
    assert.equal(desk.apply([row], revision), null);
  }
  assert.equal(desk.apply([], NaN), null);
});

test("inserting a missed bar and evicting the oldest bars neither invents candles nor changes study seeds", () => {
  const all = bars(5004),
    hole = all[4096];
  const initial = all.slice(0, 5001).filter((row) => row !== hole);
  const desk = deskSeries(studyIds, true);
  assert.equal(desk.history(initial, 20).length, 5000);
  const updated = desk.apply([hole, all[5001], all[5002]], 21, all[3].time);
  assert.equal(updated.reset, true);
  assert.equal(updated.rows.length, 5000);
  assert.deepEqual(updated.rows, expectedRows(all.slice(3, 5003)));
  assert.deepEqual(
    desk.configure(["sma2"], false),
    withStudies(all.slice(3, 5003), ["sma2"]),
  );
  assert.deepEqual(desk.apply([], 22, all[5003].time).rows, []);
  assert.equal(desk.history([all[5003]], 0).length, 1);
  assert.equal(desk.apply([], 1).rows[0].time, all[5003].time);
});

test("measurement uses raw market OHLC and requires both anchors in the captured range", () => {
  const candles = [
    { time: 0, open: 8, high: 11, low: 7, close: 10, haClose: 2 },
    { time: 60, open: 10, high: 16, low: 3, close: 11, haClose: 3 },
    { time: 180, open: 11, high: 18, low: 8, close: 15, haClose: 7 },
  ];
  assert.deepEqual(measureMove(candles, 180, 0), {
    from: 0,
    to: 180,
    startClose: 10,
    endClose: 15,
    high: 18,
    low: 3,
    bars: 3,
    elapsedSeconds: 180,
    change: 5,
    changePercent: 50,
  });
  assert.equal(measureMove(candles, 0, 0).changePercent, 0);
  assert.equal(measureMove(candles.slice(1), 0, 180), null);
  assert.equal(measureMove(candles, 0, 120), null);
  assert.equal(measureMove(candles, "0", 180), null);
});

test("a saved measurement reappears when both anchors come back into view", () => {
  const output = { textContent: "" },
    clearButton = {};
  const strip = {
    hidden: true,
    querySelector: (selector) => (selector === "output" ? output : clearButton),
  };
  const ruler = measurementTool({
    button: { setAttribute() {} },
    strip,
    format: String,
    invalidate() {},
  });
  const rows = bars(20);
  const from = rows[5].time,
    to = rows[12].time;
  ruler.restore({ from, to });
  const ctx = {
    save() {},
    fillRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    arc() {},
    fill() {},
    restore() {},
  };
  const bounds = {
    x: (value) => value,
    y: (value) => value,
    T: 0,
    B: 10,
    dx: 1,
  };
  const render = (candles) =>
    ruler.draw(
      candles,
      new Map(candles.map((row, index) => [row.time, index])),
      bounds,
      ctx,
      {},
    );
  render(rows.slice(0, 10));
  assert.equal(strip.hidden, true);
  assert.equal(ruler.value(rows.slice(0, 10)), null);
  render(rows);
  assert.equal(strip.hidden, false);
  assert.deepEqual(ruler.value(rows), measureMove(rows, from, to));
});

test("historical dates include closed bars only after the next local period starts across DST", () => {
  const tz = "America/New_York";
  const daily = ["2025-03-08", "2025-03-09", "2025-03-10"].map((date) => ({
    time: timestamp(date + "T00:00:00Z"),
    complete: true,
  }));
  const latest = timestamp("2025-03-14T00:00:00Z");
  const view = {
    candles: daily.slice(0, 2),
    asOf: latest,
    instrument: { exchange_timezone: tz },
    intervalMinutes: 1440,
  };
  assert.equal(comparisonCutoff(view), timestamp("2025-03-10T04:00:00Z"));
  assert.equal(
    comparisonCutoff({ ...view, candles: daily.slice(0, 1) }),
    timestamp("2025-03-09T05:00:00Z"),
  );
  assert.equal(
    comparisonCutoff({ ...view, asOf: timestamp("2025-03-10T03:00:00Z") }),
    timestamp("2025-03-10T03:00:00Z"),
  );
  assert.deepEqual(
    closedBy(daily, 1440, comparisonCutoff(view), tz),
    daily.slice(0, 2),
  );
  assert.deepEqual(
    closedBy(daily, 1440, comparisonCutoff(view) - 1, tz),
    daily.slice(0, 1),
  );
  const weekly = { ...view, intervalMinutes: 10080 };
  assert.equal(comparisonCutoff(weekly), timestamp("2025-03-10T04:00:00Z"));
  const monthly = {
    ...view,
    intervalMinutes: 43200,
    asOf: timestamp("2025-04-13T00:00:00Z"),
  };
  assert.equal(comparisonCutoff(monthly), timestamp("2025-04-01T04:00:00Z"));
  const intraday = daily.map((row, i) => ({
    ...row,
    time: i * 300,
    complete: i !== 1,
  }));
  assert.deepEqual(closedBy(intraday, 5, 600, tz), intraday.slice(0, 1));
  assert.equal(comparisonCutoff({ ...view, candles: [] }), null);
  assert.deepEqual(closedBy(daily, 1440, null, tz), []);
});

test("comparison stores only requested completed readings and clips every interval to the snapshot", async () => {
  const start = timestamp("2025-07-07T11:00:00Z");
  function provider(row) {
    return {
      ...row,
      datetime: new Date(row.time * 1000)
        .toISOString()
        .slice(0, 19)
        .replace("T", " "),
    };
  }
  const all = bars(205, start);
  const requests = [];
  const service = chartService({
    getKey: async () => "test",
    getPlan: async () => ({ plan: "basic" }),
    openSocket: () => ({ readyState: 1, close() {} }),
    query: async (_key, _route, params) => {
      requests.push(params.interval);
      const rows =
        params.interval === "5min" ? all.filter((_, i) => i % 5 === 0) : all;
      return { values: rows.map(provider), meta: { exchange_timezone: "UTC" } };
    },
  });
  try {
    await service.connect("BTC/USD");
    const window = new URL(
      "http://local/api/v1/chart?symbol=BTC%2FUSD&interval=1&indicators=sma20",
    );
    const active = service.read(window);
    const to = start + 124 * 60;
    window.searchParams.set("from", start);
    window.searchParams.set("to", to);
    window.searchParams.set("revision", active.revision);
    window.searchParams.set("measure", start + "," + to);
    const saved = service.snapshot(window);
    const compared = await service.compare(saved.id, [5]);
    assert.deepEqual(requests, ["1min", "5min"]);
    const verified = service.getSnapshot(compared.id);
    assert.equal(verified.comparison.cutoff, start + 125 * 60);
    assert.deepEqual(verified.candles, saved.chart.candles);
    assert.deepEqual(verified.measurement, saved.chart.measurement);
    assert.equal(verified.comparison.readings.length, 2);
    assert.equal(
      verified.comparison.readings[0].candles.length,
      comparisonBars,
    );
    assert.equal(
      verified.comparison.readings[1].candles.length,
      comparisonBars,
    );
    assert.equal(
      verified.comparison.readings[1].candles.at(-1).time,
      start + 120 * 60,
    );
    for (const reading of verified.comparison.readings) {
      for (const candle of reading.candles) {
        assert.ok(
          candle.time + reading.intervalMinutes * 60 <=
            verified.comparison.cutoff,
        );
        assert.deepEqual(Object.keys(candle), [
          "time",
          "open",
          "high",
          "low",
          "close",
        ]);
      }
    }
    assert.deepEqual(intervalReading(60, []), {
      intervalMinutes: 60,
      candles: [],
      changePercent: null,
    });
    await assert.rejects(service.compare(saved.id, [5, 5]), { status: 400 });
  } finally {
    service.close();
  }
});

test("a saved subview keeps exact cached evidence after the live instrument changes", async () => {
  const start = timestamp("2025-07-07T11:00:00Z");
  const rows = bars(180, start);
  const requests = [];
  const service = chartService({
    getKey: async () => "test",
    getPlan: async () => ({ plan: "basic" }),
    openSocket: () => ({ readyState: 1, close() {} }),
    query: async (_key, _route, params) => {
      requests.push([params.symbol, params.interval]);
      const source =
        params.interval === "5min" ? rows.filter((_, i) => i % 5 === 0) : rows;
      return {
        values: source.map((row) => ({
          ...row,
          datetime: new Date(row.time * 1000)
            .toISOString()
            .slice(0, 19)
            .replace("T", " "),
        })),
        meta: { exchange_timezone: "UTC" },
      };
    },
  });
  try {
    await service.connect("BTC/USD");
    const url = new URL(
      "http://local/api/v1/snapshot?symbol=BTC%2FUSD&interval=1&indicators=sma20&type=heikin&timeMode=elapsed",
    );
    const initial = service.read(url);
    const times = (minute) => start + minute * 60;
    service.storeStudy({
      id: "fixture-study",
      symbol: "BTC/USD",
      interval: "1min",
      values: rows.map((row) => ({ time: row.time, fixture: row.close })),
    });
    for (const [parameter, value] of Object.entries({
      revision: initial.revision,
      from: times(80),
      to: times(124),
      measure: times(107) + "," + times(115),
      studies: "fixture-study",
    }))
      url.searchParams.set(parameter, value);

    const saved = service.snapshot(url);
    const compared = await service.compare(saved.id, [5]);
    await service.connect("ETH/USD");
    const requestsThroughSwitch = requests.length;
    const clip = new URL("http://local/api/v1/snapshot");
    for (const [parameter, value] of Object.entries({
      snapshot: compared.id,
      from: times(105),
      to: times(117),
      zone: "Europe/London",
    }))
      clip.searchParams.set(parameter, value);

    const subview = service.readSavedView(clip);
    const nested = service.snapshot(clip);
    assert.notEqual(nested.id, compared.id);
    assert.equal(requests.length, requestsThroughSwitch);
    assert.deepEqual(nested.chart, subview);
    assert.deepEqual(service.getSnapshot(nested.id), subview);
    assert.equal(subview.symbol, "BTC/USD");
    assert.equal(subview.revision, saved.chart.revision);
    assert.equal(subview.chartType, "heikin");
    assert.equal(subview.timeMode, "elapsed");
    assert.equal(subview.displayZone, "Europe/London");
    assert.deepEqual(subview.candles, saved.chart.candles.slice(25, 38));
    assert.deepEqual(
      subview.displayCandles,
      saved.chart.displayCandles.slice(25, 38),
    );
    assert.deepEqual(
      subview.providerStudies[0].values,
      saved.chart.providerStudies[0].values.slice(25, 38),
    );
    assert.deepEqual(subview.measurement, saved.chart.measurement);
    assert.equal(subview.summary.candleCount, 13);
    assert.equal(subview.formation.count, 13);
    assert.equal(subview.comparison.cutoff, times(118));
    assert.equal(subview.comparison.readings[0].candles.length, 13);
    assert.equal(
      subview.comparison.readings[1].candles.at(-1).time,
      times(110),
    );
    assert.equal(
      service.getSnapshot(compared.id).comparison.cutoff,
      times(125),
    );

    clip.searchParams.set("snapshot", nested.id);
    clip.searchParams.set("to", times(110));
    assert.equal(service.snapshot(clip).chart.measurement, null);
    clip.searchParams.set("from", times(151));
    clip.searchParams.set("to", times(155));
    assert.throws(() => service.snapshot(clip), { status: 400 });
    clip.searchParams.set("snapshot", "missing");
    assert.throws(() => service.snapshot(clip), { status: 404 });
    assert.equal(requests.length, requestsThroughSwitch);
  } finally {
    service.close();
  }
});
