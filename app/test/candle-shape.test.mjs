import assert from "node:assert/strict";
import test from "node:test";
import { candleContextBars, candlePattern, candleSchedule, candleShape, candleStatus } from "../public/candle-shape.js";

const bar = (open, high, low, close) => ({ open, high, low, close, complete: true });
const trail = closes => closes.map(close => bar(close, close + 0.5, close - 0.5, close));
const down = trail([10, 9, 8, 7, 6]);
const up = trail([2, 3, 4, 5, 6]);
const mixed = trail([6, 7, 4, 8, 6]);

test("single candle shapes are relative to range across price scales and directions", () => {
  const cases = [
    [bar(5, 5, 5, 5), "Four-price doji"], [bar(5, 10, 0, 5), "Long-legged doji"],
    [bar(2.2, 10, 0, 2.2), "Doji"], [bar(3.5, 10, 0, 4.3), "Long-legged doji"],
    [bar(3.5, 10, 0, 4.30001), "Spinning top"],
    [bar(9.9, 10, 0, 9.8), "Dragonfly doji"], [bar(0.1, 10, 0, 0.2), "Gravestone doji"],
    [bar(4, 10, 0, 6), "Spinning top"], [bar(0, 10, 0, 10), "Bullish marubozu"],
    [bar(10, 10, 0, 0), "Bearish marubozu"], [bar(2, 10, 0, 8), "Closed above open"],
    [bar(0.1, 10, 0, 9.9), "Long bullish body"], [bar(9.9, 10, 0, 0.1), "Long bearish body"],
    [bar(0, 10, 0, 9), "Bullish opening marubozu"], [bar(9, 10, 0, 0), "Bearish closing marubozu"],
    [bar(8, 10, 0, 2), "Closed below open"],
  ];
  for (const [row, name] of cases) {
    assert.equal(candleShape([row], 0).name, name);
    const tiny = { complete: true, ...Object.fromEntries(["open","high","low","close"].map(k => [k, row[k] * 1e-10])) };
    assert.equal(candleShape([tiny], 0).name, name);
  }
  assert.equal(candleShape([bar(100, 10, 0, 9)], 0), null);
  assert.equal(candleShape([], 0), null);
});

test("long wick names use only the five prior closed bars with a directional move", () => {
  const lower = bar(7.7, 10, 0, 9.5), upper = bar(0.5, 10, 0, 2.3);
  for (const [history, target, expected] of [
    [down, lower, "Hammer"], [up, lower, "Hanging man"], [up, upper, "Shooting star"],
    [down, upper, "Inverted hammer"], [mixed, lower, "Long lower wick"],
    [[], upper, "Long upper wick"], [down.slice(1), lower, "Long lower wick"],
    [[...up.slice(0, 4), { ...up[4], complete: false }], upper, "Long upper wick"],
  ]) {
    assert.equal(candleShape([...history, target, ...mixed], history.length).name, expected);
  }
});

test("a candle must close before either traded or Heikin Ashi values are classified", () => {
  const raw = { ...bar(5, 10, 0, 5), complete: false, haOpen: 1, haHigh: 2, haLow: 1, haClose: 2 };
  assert.equal(candleStatus(raw), "Forming");
  assert.equal(candleShape([raw], 0), null);
  assert.equal(candleShape([{ ...raw, close: 9 }], 0), null);
  assert.equal(candleShape([raw], 0, true), null);
  const closed = { ...raw, complete: true };
  assert.equal(candleShape([closed], 0).name, "Long-legged doji");
  assert.equal(candleShape([closed], 0, true).name, "Bullish marubozu");
  assert.equal(candleShape([bar(5, 6, 4, 5)], 0, true), null);
  assert.equal(candleShape([{ ...raw, complete: undefined }], 0), null);
  assert.equal(candleStatus({}), "Observed");
});

const minute = 60;
const timestamped = (rows) => rows.map((row, i) => ({ ...row, time: i * minute }));
const declining = trail([20, 19, 18, 17, 16]);
const bearish = bar(16.1, 16.3, 13.7, 14);
const middleDoji = bar(14.4, 15.3, 14, 14.4);
const mirror = ({ open, high, low, close, ...rest }) => ({ ...rest, open: 40 - open, high: 40 - low, low: 40 - high, close: 40 - close });

test("two- and three-candle sequences handle both directions without using later candles", () => {
  const cases = [
    [[bar(16.5, 17, 14, 14.3), bar(14.3, 17.5, 14, 17)], "Bullish engulfing", "Bearish engulfing"],
    [[bearish, bar(14.3, 15.1, 14, 15)], "Bullish harami", "Bearish harami"],
    [[bearish, middleDoji], "Bullish harami cross", "Bearish harami cross"],
    [[bearish, bar(13.6, 15.7, 13.5, 15.5)], "Piercing line", "Dark cloud cover"],
    [[bearish, bar(13.55, 13.8, 13.25, 13.5), bar(13.7, 16, 13.55, 15.7)], "Morning star", "Evening star"],
    [[bearish, bar(13.5, 13.8, 13.25, 13.5), bar(13.7, 16, 13.55, 15.7)], "Morning doji star", "Evening doji star"],
    [[bar(16, 17, 15.9, 16.9), bar(16.6, 17.8, 16.5, 17.7), bar(17.2, 18.5, 17.05, 18.4)], "Three white soldiers", "Three black crows"],
  ];
  for (const [sequence, bull, bear] of cases) {
    const rows = timestamped([...declining, ...sequence]);
    const i = rows.length - 1;
    const reading = candlePattern(rows, i, 1);
    assert.deepEqual([reading.name, reading.tone, reading.bars, reading.from, reading.to], [bull, "Bullish context", sequence.length, 300, i * minute]);
    assert.deepEqual(candlePattern(rows.slice(-candleContextBars - 1), i, 1), reading);
    assert.equal(candlePattern(rows.map(mirror), i, 1).name, bear);
    assert.deepEqual(candlePattern([...rows, { ...middleDoji, time: (i + 1) * minute }], i, 1), reading);
    assert.equal(candlePattern(rows.map((row, j) => j === i ? { ...row, complete: false } : row), i, 1), null);
    assert.equal(candlePattern(rows.map((row, j) => j === i ? { ...row, time: row.time + minute } : row), i, 1), null);
  }
});

test("star definitions require a separated small body and a close beyond the midpoint", () => {
  const middle = bar(13.5, 13.8, 13.25, 13.5);
  const valid = bar(13.7, 16, 13.55, 15.7);
  const sequences = [
    [{ ...middle, open: 14, high: 14.3, close: 14 }, valid],
    [middle, { ...valid, close: bearish.close + (bearish.open - bearish.close) / 2 }],
    [middle, { ...valid, open: 15.2 }],
  ];
  assert.equal(candlePattern(timestamped([...declining, bearish, middle, valid]), 7, 1).id, "morning-doji-star");
  for (const sequence of sequences)
    assert.notEqual(candlePattern(timestamped([...declining, bearish, ...sequence]), 7, 1)?.id, "morning-doji-star");
});

test("calendar adjacency recognizes consecutive months and cannot bridge a missing month", () => {
  const first = { ...bar(5, 7, 2, 6), time: Date.UTC(2026, 0, 1) / 1000 };
  const second = { ...bar(5, 6, 3, 5), time: Date.UTC(2026, 1, 1) / 1000 };
  assert.equal(candlePattern([first, second], 1, 43200).name, "Inside bar");
  assert.equal(candlePattern([first, { ...second, time: Date.UTC(2026, 2, 1) / 1000 }], 1, 43200), null);
});

test("only known daily weekday markets preserve continuity from Friday to Monday", () => {
  const equity = { id: "AAPL@XNAS", type: "Common Stock" };
  const forex = { symbol: "EUR/USD", type: "Physical Currency" };
  const crypto = { symbol: "BTC/USD", type: "Digital Currency", exchange: "NASDAQ" };
  const unknown = { symbol: "ABC", type: "Common Stock", exchange: "Unknown Exchange" };
  assert.equal(candleSchedule(null), undefined);
  const span = (days, candles) => candles.map((row, i) => ({ ...row, time: Date.UTC(2026, 0, days[i]) / 1000 }));
  const hammer = bar(9.4, 10, 0, 8.2);
  const weekend = span([7, 8, 9, 12, 13, 14], [...declining, hammer]);
  assert.equal(candleShape(weekend, 5, false, 1440, candleSchedule(equity)).name, "Hammer");
  assert.equal(candleShape(weekend, 5, false, 1440, candleSchedule(forex)).name, "Hammer");
  for (const instrument of [crypto, unknown])
    assert.equal(candleShape(weekend, 5, false, 1440, candleSchedule(instrument)).name, "Long lower wick");
  const missingWeekday = span([7, 8, 9, 12, 14, 15], [...declining, hammer]);
  assert.equal(candleShape(missingWeekday, 5, false, 1440, candleSchedule(equity)).name, "Long lower wick");
  const harami = span([2, 5, 6, 7, 8, 9, 12], [...declining, bearish, middleDoji]);
  assert.equal(candlePattern(harami, 6, 1440, candleSchedule(equity)).name, "Bullish harami cross");
  assert.equal(candlePattern(harami, 6, 1440, candleSchedule(crypto)), null);
  assert.equal(candlePattern(harami, 6, 15, candleSchedule(equity)), null);
});

test("strict bounds distinguish inside and outside bars, and missing context prevents directional names", () => {
  const first = bar(3, 10, 0, 8);
  const pattern = (sequence) => candlePattern(timestamped(sequence), sequence.length - 1, 1);
  assert.equal(pattern([first, bar(4, 9, 1, 7)]).name, "Inside bar");
  assert.equal(pattern([first, bar(3, 11, -1, 7)]).name, "Outside bar");
  assert.equal(pattern([first, bar(4, 10, 1, 7)]), null);
  assert.equal(pattern([first, bar(4, 10, -1, 7)]), null);
  assert.equal(pattern([first, { ...bar(4, 9, 1, 7), complete: undefined }]), null);
  assert.equal(pattern([bearish, middleDoji]).name, "Inside bar");
  const withGap = timestamped([...declining, bearish, middleDoji]).map((bar, i) => ({ ...bar, time: bar.time + (i >= 3 ? 60 : 0) }));
  assert.equal(candlePattern(withGap, 6, 1).name, "Inside bar");
  const midpointClose = bar(13.6, 15.2, 13.5, (bearish.open + bearish.close) / 2);
  assert.equal(pattern([...declining, bearish, midpointClose]), null);
  assert.equal(pattern([...declining, bearish, bar(13.8, 15.7, 13.71, 15.5)]).id, "inside-bar");
  const shape = candleShape(timestamped([...declining, bar(9.4, 10, 0, 8.2)]), 5, false, 1);
  assert.equal(shape.name, "Hammer");
});
