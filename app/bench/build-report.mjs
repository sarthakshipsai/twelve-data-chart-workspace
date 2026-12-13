// Publish measurements, never benchmark dependencies, into the local web application.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
const date = process.argv[2];
assert.match(date || "", /^\d{4}-\d{2}-\d{2}$/, "Pass the collection date as YYYY-MM-DD");
const results = new URL("results/", import.meta.url);
const input = (name, ext = "json") => readFile(new URL(name + "-" + date + "." + ext, results), "utf8");
const [comparisonText, openingText, workspaceText, browserText, fanoutText, intervalsText, reliabilityText] = await Promise.all([
  input("comparison-all", "jsonl"), input("comparison-opening", "jsonl"), input("workspace-perf"), input("browser"), input("http-fanout"), input("interval-switching"), input("reliability", "txt"),
]);
const [environment, ...runs] = comparisonText.trim().split(/\r?\n/).map(line => JSON.parse(line));
const expected = ["local", "lwc", "uplot", "echarts", "highcharts", "amcharts", "d3"].sort();
const half = runs.length / 2;
assert.deepEqual(runs.slice(0, half).map(r => r.name).sort(), expected);
assert.deepEqual(runs.slice(half).map(r => r.name), runs.slice(0, half).map(r => r.name).reverse());
for (const { name, result, errors, blockedRequests } of runs) {
  assert.ok(name === "local" || environment.libraries[name], "Missing library version for " + name);
  assert.deepEqual(errors, []);
  assert.deepEqual(blockedRequests, []);
  for (const value of [result.openPageMs, result.openFrameMs, result.singleUp.followingRAF.p95, result.burstUp.submit.p95, result.burstUp.followingRAF.p95, result.interaction.rAF.p95, result.cleanupSyncMs]) {
    assert.ok(Number.isFinite(value) && value >= 0, "Missing timing for " + name);
  }
}
const [openingEnvironment, ...openingRuns] = openingText.trim().split(/\r?\n/).map(line => JSON.parse(line));
assert.equal(openingEnvironment.mode, "opening");
for (const key of ["libraries", "browser", "cpu", "viewport", "localEngineSha256"]) {
  assert.deepEqual(openingEnvironment[key], environment[key], "Opening and update workloads must use the same " + key);
}
const repetitions = openingEnvironment.repetitions;
assert.ok(Number.isInteger(repetitions) && repetitions > 0 && repetitions % expected.length === 0);
assert.equal(openingRuns.length, repetitions * expected.length);
for (let round = 1; round <= repetitions; round++) {
  const group = openingRuns.filter(r => r.round === round);
  assert.deepEqual(group.map(r => r.name).sort(), expected);
  assert.deepEqual(group.map(r => r.position), expected.map((_, i) => i + 1));
}
for (const name of expected) {
  const cases = openingRuns.filter(r => r.name === name);
  for (let position = 1; position <= expected.length; position++) {
    assert.equal(cases.filter(r => r.position === position).length, repetitions / expected.length);
  }
  const fullRun = runs.find(r => r.name === name);
  for (const run of cases) {
    assert.deepEqual(run.errors, []);
    assert.deepEqual(run.blockedRequests, []);
    assert.deepEqual(run.referenceBundles.toSorted(), fullRun.referenceBundles.toSorted());
    assert.equal(run.engineModules, fullRun.engineModules);
    assert.ok(run.result.openPageMs >= run.result.openFrameMs && run.result.openFrameMs > 0);
  }
}
const workspace = JSON.parse(workspaceText), browser = JSON.parse(browserText), fanout = JSON.parse(fanoutText);
const intervals = JSON.parse(intervalsText).runs;
const passed = Number(reliabilityText.match(/(?:ℹ|#) pass (\d+)/)?.[1]);
assert.ok(passed >= 5 && /(?:ℹ|#) fail 0\b/.test(reliabilityText));
const exactStudyComparisons = Number(reliabilityText.match(/Exact full-history comparisons (\d+)/)?.[1]);
const mappingError = Number(reliabilityText.match(/frame mapping error (\S+)/)?.[1]);
assert.ok(exactStudyComparisons > 0 && Number.isFinite(mappingError));
assert.equal(workspace.upstreamRequests, 0);
assert.equal(fanout.upstreamRequests, 0);
assert.ok(browser.mobile.resizePreservedAnchors && browser.workload.viewport.crosshairSkipsMissingIntervals);
assert.ok(intervals.length >= 2 && intervals.every(r => r.results.length === 12 && r.staleHistoryAndStreamIgnored && r.recoveredAfterFeedLoss && r.upstreamRequests === 0));
let openingBaseline = null;
const baselineName = "comparison-opening-baseline-" + date + ".jsonl";
const baselineText = await readFile(new URL(baselineName, results), "utf8").catch(error => {
  if (error.code === "ENOENT") return null;
  throw error;
});
if (baselineText) {
  const [source, ...records] = baselineText.trim().split(/\r?\n/).map(line => JSON.parse(line));
  for (const field of ["browser", "cpu", "workload", "libraries", "repetitions"])
    assert.deepEqual(source[field], openingEnvironment[field]);
  const local = records.filter(r => r.name === "local");
  assert.equal(local.length, repetitions);
  const samples = local.map(r => {
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.blockedRequests, []);
    const value = r.result.openingPhases.loadAndViewportMs;
    assert.ok(Number.isFinite(value) && value >= 0);
    return value;
  });
  openingBaseline = {
    file: baselineName, sha256: createHash("sha256").update(baselineText).digest("hex"),
    engineSha256: source.localEngineSha256, localLoadAndViewportMs: samples,
  };
}
const report = {
  date,
  sourceDigests: Object.fromEntries([
    ["comparison-all", comparisonText, "jsonl"], ["comparison-opening", openingText, "jsonl"],
    ["workspace-perf", workspaceText, "json"],
    ["browser", browserText, "json"], ["http-fanout", fanoutText, "json"],
    ["interval-switching", intervalsText, "json"], ["reliability", reliabilityText, "txt"],
  ].map(([name, text, extension]) => [name + "-" + date + "." + extension, createHash("sha256").update(text).digest("hex")])),
  method: "Each engine draws two 700 × 410 charts in the same desktop browser. Each receives 5,000 deterministic one-minute candles with about 300 visible. Opening includes loading local files in a fresh browser context. Setup begins with the data prepared. The harness checks the final price after updates and changes the viewport for 90 frames. Some adapters batch revisions or defer a redraw. End-to-frame timings capture that work.",
  comparison: { environment, runs, opening: { environment: openingEnvironment, runs: openingRuns, baseline: openingBaseline } }, workspace,
};
const target = new URL("../public/benchmark-results.json", import.meta.url);
const temporary = new URL(target.href + "." + process.pid + ".tmp");
await writeFile(temporary, JSON.stringify(report, null, 2) + "\n");
await rename(temporary, target);
console.log("Published " + openingRuns.length + " opening runs, " + runs.length + " interaction runs and workspace timings for " + date + ".");
