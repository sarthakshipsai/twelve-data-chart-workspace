import assert from "node:assert/strict";
import test from "node:test";
import { createChartCore } from "../public/chart-engine/index.js";
import { liveResearchSeries } from "../public/research-live.js";

const bar = (time, close) => ({ time, open: close, high: close + 1, low: close - 1, close });
const slice = (revision, candles, extra = {}) => ({
  symbol: "ETH/USD", source: "provider", intervalMinutes: 5,
  streamId: "stream-a", revision, candles, ...extra,
});

test("research live feed accepts only scoped, ordered chart history and deltas", () => {
  const chart = createChartCore({ intervalSeconds: 300 });
  const feed = liveResearchSeries(chart, "ETH/USD", 5);
  assert.equal(feed.update({ streamId: "stream-a", revision: 7, bar: bar(600, 3) }), false);
  assert.throws(() => feed.frame(slice(6, [bar(300, 2)], { symbol: "BTC/USD" })), /unexpected candles/);

  assert.equal(feed.frame(slice(7, [bar(300, 3), bar(600, 6)])), true);
  assert.equal(feed.update({ streamId: "stream-b", revision: 8, bar: bar(600, 99) }), false);
  assert.equal(feed.update({ streamId: "stream-a", revision: 8, bars: [bar(600, 7), bar(900, 9)], firstTime: 600 }), true);
  assert.deepEqual(chart.getBars().map(({ close }) => close), [7, 9]);
  assert.equal(feed.update({ streamId: "stream-a", revision: 7, bar: bar(900, 11) }), false);
  assert.equal(feed.frame(slice(7, [bar(300, 99)])), false);
  assert.throws(() => feed.update({ streamId: "stream-a", revision: 9, bars: [{ time: 600 }] }), /invalid candle update/);
  assert.deepEqual(chart.getBars().map(({ close }) => close), [7, 9]);
});

test("a new stream replaces retained history atomically and resets the revision baseline", () => {
  const chart = createChartCore({ intervalSeconds: 300 });
  const feed = liveResearchSeries(chart, "ETH/USD", 5);
  feed.frame(slice(81, [bar(300, 3), bar(600, 6)]));
  feed.frame(slice(2, [bar(900, 9)], { streamId: "replacement" }));
  assert.equal(feed.update({ streamId: "stream-a", revision: 82, bar: bar(900, 99) }), false);
  assert.equal(feed.update({ streamId: "replacement", revision: 3, bar: bar(900, 11) }), true);
  assert.deepEqual(chart.getBars().map(({ close }) => close), [11]);
});

test("inspection uses the authoritative candle statuses after preview and corrections", () => {
  const chart = createChartCore({ intervalSeconds:300 });
  const preview = [{ ...bar(300, 3), complete:true }];
  const feed = liveResearchSeries(chart, "ETH/USD", 5, preview);
  assert.equal(feed.showingReport, true);
  assert.deepEqual(feed.rows, preview);
  const observed = [bar(300, 4), { ...bar(600, 5), complete:false }];
  feed.frame(slice(1, observed));
  assert.equal(feed.showingReport, false);
  assert.deepEqual(feed.rows, observed);
  assert.deepEqual(chart.getBars(), observed);
  const closed = { ...observed[1], complete:true };
  assert.throws(() => feed.update({streamId:"stream-a",revision:2,bar:{...closed,complete:"true"}}), /invalid candle update/);
  assert.equal(feed.update({streamId:"stream-a",revision:2,bar:closed}), true);
  assert.deepEqual(feed.rows, [observed[0], closed]);
  assert.deepEqual(chart.getBars(), feed.rows);
});
