import test from "node:test";
import assert from "node:assert/strict";
import { chartNote, noteReading } from "../public/chart-notes.js";

const rows = [
  { time: 60, close: 5 },
  { time: 120, close: 45 },
];
const active = { rows, anchorTime: 60, stamp: () => "04:01", zone: "Dubai" };

test("a directed candle label uses the selected market close and survives reconstruction", () => {
  const answer = noteReading("Label this candle “December retest”", active);
  assert.equal(answer.callout.price, 5);
  assert.equal(answer.callout.time, 60);
  assert.equal(answer.callout.title, "December retest");
  assert.deepEqual(
    answer.callout,
    chartNote(answer.noteText, rows, 60).callout,
  );
  assert.equal(noteReading("Is there a breakout?", active), null);
  assert.equal(
    noteReading("Add a note: watching <50", active).noteText,
    "watching <50",
  );
});

test("labels require a visible candle and bounded, single-line text", () => {
  assert.equal(chartNote("missing", rows, 99), null);
  assert.equal(chartNote("too long".repeat(20), rows, 60), null);
  assert.equal(chartNote("line\nbreak", rows, 60), null);
  assert.equal(
    noteReading('Write "Retest"', { ...active, anchorTime: null }).action,
    "pick",
  );
  assert.equal(noteReading("Label this candle", active).annotation, undefined);
});
