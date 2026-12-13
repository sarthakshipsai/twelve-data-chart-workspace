import { api, browserPrefs, esc, icon } from "./shared.js";

const byId = id => document.getElementById(id);
const theme = byId("theme");
function showTheme() {
  const dark = document.documentElement.dataset.theme === "dark";
  theme.innerHTML = icon(dark ? "sun" : "moon");
  theme.setAttribute("aria-label", "Switch to " + (dark ? "light" : "dark") + " theme");
}
theme.onclick = () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  browserPrefs.setItem("er-theme", next);
  showTheme();
};
showTheme();

const engines = {
  local: ["Twelve Data", ""],
  lwc: ["TradingView Lightweight Charts", "https://tradingview.github.io/lightweight-charts/"],
  uplot: ["uPlot", "https://github.com/leeoniya/uPlot"],
  echarts: ["Apache ECharts", "https://echarts.apache.org/"],
  highcharts: ["Highcharts Stock", "https://www.highcharts.com/docs/stock/getting-started-stock"],
  amcharts: ["amCharts Stock", "https://www.amcharts.com/docs/v5/charts/stock/"],
  d3: ["D3 candlestick", "https://d3js.org/"],
};
const metrics = {
  open: { label: "Open chart", hint: "Time from opening a fresh page until both charts show their first verified candles. Shorter bars are faster.", read: r => r.openPageMs, detail: ["Setup", r => r.openFrameMs] },
  tick: { label: "Price update", hint: "One revision per chart every second. The table shows each run’s 95th percentile to the next animation frame after both charts draw.", read: r => r.singleUp.followingRAF.p95 },
  burst: { label: "Update burst", hint: "16 revisions per chart per batch. The main value includes drawing and the following animation frame. Submission includes synchronous work done by each adapter.", read: r => r.burstUp.followingRAF.p95, detail: ["Submit", r => r.burstUp.submit.p95] },
  pan: { label: "Pan & zoom", hint: "Time between animation frames while both charts change their visible range. Each number is a run’s 95th percentile.", read: r => r.interaction.rAF.p95 },
  cleanup: { label: "Cleanup", hint: "Time to call the teardown functions for both charts. The harness then checks that chart drawing surfaces were removed.", read: r => r.cleanupSyncMs },
};
const number = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmt = value => number.format(value);
function formatRange(values) {
  const low = fmt(Math.min(...values)), high = fmt(Math.max(...values));
  return low === high ? high : low + "–" + high;
}
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
function comparisonStats(report, active) {
  const metric = metrics[active];
  const opening = active === "open";
  const series = opening ? report.comparison.opening : report.comparison;
  return Object.entries(engines).map(([id, entry]) => {
    const results = series.runs.filter(run => run.name === id).map(run => run.result);
    const values = results.map(metric.read);
    const details = metric.detail ? results.map(metric.detail[1]) : [];
    if (values.length < 2 || ![...values, ...details].every(v => Number.isFinite(v) && v >= 0))
      throw Error("Missing benchmark observations");
    const summarize = observations => opening ? fmt(median(observations)) : formatRange(observations);
    const detail = metric.detail ? metric.detail[0] + " · " + summarize(details) : "";
    return { id, entry, results, value: summarize(values), detail, bar: opening ? median(values) : Math.max(...values) };
  }).sort((a, b) => a.bar - b.bar);
}

function renderComparison(report, active, stats) {
  const opening = active === "open";
  const series = opening ? report.comparison.opening : report.comparison;
  byId("valueHeading").textContent = opening ? "Median (ms)" : "Milliseconds";
  byId("metricNote").textContent = opening
    ? "Median of " + series.environment.repetitions + " fresh page loads per engine, with balanced run order."
    : "Ranges span two runs in reverse order. Bars show the slower result.";
  byId("metricDescription").textContent = metrics[active].hint;
  for (const button of byId("metricChoice").querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.metric === active));
  }
  byId("openingSummary").hidden = !opening;
  if (opening) {
    const local = stats.find(s => s.id === "local"), reference = stats.find(s => s.id === "uplot");
    const gap = local.bar - reference.bar;
    byId("localOpen").textContent = fmt(local.bar) + " ms";
    byId("referenceOpen").textContent = fmt(reference.bar) + " ms";
    const faster = gap > 0 ? "uPlot" : "Twelve Data";
    const verdict = Math.abs(gap) < 0.05 ? "The opening medians were equal at this precision."
      : faster + " opened both charts " + fmt(Math.abs(gap)) + " ms sooner in this run.";
    const beforeSetup = row => fmt(median(row.results.map(r => r.openPageMs - r.openFrameMs)));
    const overlap = Math.max(Math.min(...local.results.map(r => r.openPageMs)), Math.min(...reference.results.map(r => r.openPageMs))) <=
      Math.min(Math.max(...local.results.map(r => r.openPageMs)), Math.max(...reference.results.map(r => r.openPageMs)));
    byId("openDifference").textContent = verdict + (overlap ? " Their observed times overlapped." : "");
    byId("openPhases").textContent = "Before setup, including loading modules and preparing data: " +
      beforeSetup(local) + " ms for Twelve Data and " + beforeSetup(reference) + " ms for uPlot.";
    const baseline = series.baseline?.localLoadAndViewportMs;
    const prep = local.results.map(r => r.openingPhases?.loadAndViewportMs);
    if (baseline?.length && prep.every(Number.isFinite)) {
      byId("openPhases").textContent += " Preparing our history and visible range took " + fmt(median(prep)) +
        " ms, compared with " + fmt(median(baseline)) + " ms before the engine change.";
    }
  }
  const scale = Math.max(...stats.map(s => s.bar), 0.001);
  byId("engineRows").innerHTML = stats.map(({id, entry: [name, url], value, detail, bar}) => {
    const version = id === "local" ? "Workspace · custom Canvas" : report.comparison.environment.libraries[id];
    const label = url ? '<a href="' + url + '" target="_blank" rel="noreferrer">' + esc(name) + '</a>' : esc(name);
    return '<tr data-engine="' + id + '" class="' + (id === "local" ? "ourEngine" : "") + '"><th scope="row">' + label +
      '<small>' + esc(version || "Workspace engine") + '</small></th><td aria-hidden="true"><div class="benchTrack"><span style="width:' +
      (100 * bar / scale).toFixed(3) + '%"></span></div></td><td><span>' + value + '</span>' +
      (detail ? '<small>' + esc(detail) + '</small>' : '') + '</td></tr>';
  }).join("");
}
const operations = [
  ["load", "Open workspace"], ["hover", "Inspect a candle"], ["zoom", "Wheel zoom"], ["answer", "Answer a breakout question"],
];
function renderWorkspace(report, rate) {
  const results = report.workspace.runs[rate];
  byId("workspaceMeasures").innerHTML = operations.map(([key, title]) => '<div><dt>' + title + '</dt><dd>' +
    fmt(results[key].median) + ' ms<small>95th percentile · ' + fmt(results[key].p95) + ' ms</small></dd></div>').join("");
  for (const button of byId("cpuChoice").querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.rate === rate));
  }
  byId("deskFixture").textContent = report.workspace.environment.fixture + " · " + results.load.n + " fresh page loads · " +
    results.hover.n + " samples per interaction. Large values are medians. Breakout answers use a local calculation.";
}
async function openReport() {
  const status = byId("reportStatus");
  status.hidden = false;
  status.textContent = "Loading measurements…";
  try {
    const report = await api("/benchmark-results.json", undefined, AbortSignal.timeout(15_000));
    const comparisons = new Map(Object.keys(metrics).map(key => [key, comparisonStats(report, key)]));
    for (const button of byId("cpuChoice").querySelectorAll("[data-rate]")) {
      const results = report.workspace.runs[button.dataset.rate];
      if (!operations.every(([key]) => [results[key]?.median, results[key]?.p95].every(value => Number.isFinite(value) && value >= 0)))
        throw Error("Missing workspace observations");
    }
    const env = report.comparison.environment;
    const date = new Intl.DateTimeFormat("en-GB", {day:"numeric", month:"short", year:"numeric", timeZone:"Asia/Dubai"}).format(new Date(report.date + "T12:00:00Z"));
    byId("benchEnvironment").textContent = date + " · " + env.cpu + " · " + env.memoryGiB + " GB · Chrome " + env.browser;
    byId("metricChoice").replaceChildren();
    for (const [key, stats] of comparisons) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = metrics[key].label;
      button.dataset.metric = key;
      button.onclick = () => renderComparison(report, key, stats);
      byId("metricChoice").append(button);
    }
    byId("cpuChoice").onclick = event => {
      const button = event.target.closest("[data-rate]");
      if (button) renderWorkspace(report, button.dataset.rate);
    };
    renderComparison(report, "open", comparisons.get("open"));
    renderWorkspace(report, "1x");
    byId("measurements").hidden = false;
    status.hidden = true;
  } catch {
    status.textContent = "The saved measurements could not be loaded. ";
    const retry = document.createElement("button");
    retry.className = "smallBtn";
    retry.type = "button";
    retry.textContent = "Retry";
    retry.onclick = openReport;
    status.append(retry);
  }
}
openReport();
