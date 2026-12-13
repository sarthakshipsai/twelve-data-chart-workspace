import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createChartCore } from "../public/chart-engine/core.js";

const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/chart-core-v1.json", import.meta.url), "utf8"),
);
assert.equal(fixture.version, 1);

function assertProjection(actual, expected, label) {
  if (typeof expected !== "number") return assert.equal(actual, expected, label);
  const tolerance = Math.max(1e-15, Math.abs(expected) * 1e-12);
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
    label + ": expected " + expected + ", got " + actual,
  );
}

for (const { id, options, steps } of fixture.cases) {
  test("portable chart vector: " + id, () => {
    const core = createChartCore(options);
    for (const [index, step] of steps.entries()) {
      const label = id + " step " + (index + 1) + " (" + step.call + ")";
      assert.equal(core[step.call](...step.args), step.changed, label);
      if (step.retainedTimes)
        assert.deepEqual(core.getBars().map((bar) => bar.time), step.retainedTimes, label);
      if (step.candles) {
        const bars = new Map(core.getBars().map((bar) => [bar.time, bar]));
        for (const expected of step.candles)
          assert.deepEqual(bars.get(expected.time), expected, label + " candle " + expected.time);
      }
      if (step.viewport) {
        const viewport = core.getViewport();
        for (const [key, expected] of Object.entries(step.viewport))
          assert.equal(viewport[key], expected, label + " viewport." + key);
      }
      if (step.frame) {
        const frame = core.getFrame(step.frame.plot);
        if (step.frame.domain) {
          for (const key of ["low", "high"])
            assertProjection(frame.domain[key], step.frame.domain[key], label + " domain." + key);
        }
        if (step.frame.step !== undefined)
          assertProjection(frame.step, step.frame.step, label + " frame.step");
        for (const [call, input, expected] of step.frame.probes) {
          const detail = label + " " + call + "(" + input + ")";
          if (call === "indexAt" || call === "timeAt")
            assert.equal(frame[call](input), expected, detail);
          else assertProjection(frame[call](input), expected, detail);
        }
      }
    }
  });
}
