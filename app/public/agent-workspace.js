import { api, esc, readAgentRequests } from "./shared.js";
import { chartViewRange, intervalLabel } from "./chart-tools.js";
import { priceFormatter } from "./price-format.js";
import { studyLabel } from "./studies.js";

const agentRequestLabels = new Map([
  ["/api/v1/workspace", "Read visible chart"],
  ["/api/v1/chart", "Read chart"],
  ["/api/v1/snapshot", "Save chart view"],
  ["/api/v1/snapshots/{id}", "Read saved chart"],
  ["/api/v1/sessions", "Read market sessions"],
  ["/api/v1/compare", "Compare timeframes"],
  ["/api/v1/pattern-scan", "Scan chart patterns"],
  ["/api/v1/research/chart", "Chart Analyst request"],
  ["/api/v1/research/plan", "Plan a strategy"],
  ["/api/v1/research/chat", "Research Chat request"],
  ["/api/v1/research/run", "Run a screen or backtest"],
  ["/api/v1/research/runs/{id}", "Read saved strategy run"],
]);

function indicatorLabel(id) {
  try { return studyLabel(id); } catch { return id; }
}

export function wireAgentWorkspace() {
  const $ = id => document.getElementById(id);
  const pageUrl = new URL(location.href);
  const candidate = pageUrl.searchParams.get("snapshot");
  const saved = candidate !== null;
  const snapshot = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(candidate || "")
    ? candidate.toLowerCase()
    : null;
  const path = snapshot ? "/api/v1/snapshots/" + snapshot : "/api/v1/workspace";
  const read = $("readAgentChart");
  const copy = $("copyAgentChart");
  const status = $("agentChartStatus");
  const range = $("agentChartRange");
  const summary = $("agentChartSummary");
  const close = $("agentChartClose");
  const studies = $("agentChartStudies");
  const response = $("agentChartResponse");
  const code = response.querySelector("code");
  const copyStatus = $("agentCopyStatus");
  const recovery = $("agentChartRecovery");
  const endpoint = $("agentChartPath");
  const requests = $("agentRequests");
  const noRequests = $("agentRequestsEmpty");
  let active = false;
  let request;
  let result;

  function showStatus(message, state, next) {
    status.textContent = message;
    status.dataset.state = state;
    recovery.hidden = !next;
    if (next === "current") {
      pageUrl.searchParams.delete("snapshot");
      pageUrl.hash = "agent-api";
      recovery.href = pageUrl.href;
      recovery.textContent = "Use current chart";
    } else if (next === "charts") {
      recovery.href = "/";
      recovery.textContent = "Open Charts";
    }
  }

  if (saved) {
    $("agentChartTitle").textContent = "Saved chart";
    $("agentChartIntro").textContent = "Read the exact chart revision captured by this link.";
    read.textContent = "Read again";
    endpoint.textContent = snapshot ? path : "/api/v1/snapshots/{id}";
    if (!snapshot) {
      read.hidden = true;
      showStatus("This saved chart link is invalid.", "error", "current");
    }
  }

  function renderRequests() {
    const entries = readAgentRequests().slice(0, 8);
    noRequests.hidden = entries.length > 0;
    requests.innerHTML = entries.map(({ method, path, status, durationMs }) => {
      const outcome = typeof status === "number" ? "HTTP " + status : status;
      const state = status >= 200 && status < 400 ? "ok" : "error";
      return `<li><div><strong>${esc(agentRequestLabels.get(path) || "Workspace API request")}</strong>
        <code>${esc(method)} ${esc(path)}</code></div>
        <span class="agentRequestOutcome" data-outcome="${state}">${esc(outcome)} · ${esc(durationMs)} ms</span></li>`;
    }).join("");
  }

  function clearResult() {
    result = undefined;
    copy.hidden = range.hidden = summary.hidden = response.hidden = true;
    response.open = false;
    code.textContent = range.textContent = close.textContent = studies.textContent = copyStatus.textContent = "";
  }

  function renderSummary(chart) {
    const dates = chartViewRange(chart.visibleRange ?? undefined, chart.intervalMinutes, chart.displayZone);
    range.textContent = dates;
    range.hidden = !dates;

    const latest = chart.candles?.at(-1);
    const latestClose = chart.summary?.close ?? latest?.close;
    if (Number.isFinite(latestClose)) {
      const formatPrice = priceFormatter({ ...chart.instrument, symbol: chart.symbol });
      const currency = chart.priceCurrency ? " " + chart.priceCurrency : "";
      const forming = latest?.complete === false ? " · forming candle" : "";
      close.textContent = formatPrice(latestClose) + currency + forming;
    }

    const builtIn = (chart.indicators ?? []).map(indicatorLabel);
    const provider = (chart.providerStudies ?? []).map(study => study.title).filter(Boolean);
    studies.textContent = [...builtIn, ...provider].join(", ");
    close.parentElement.hidden = !close.textContent;
    studies.parentElement.hidden = !studies.textContent;
    summary.hidden = !close.textContent && !studies.textContent;
  }

  async function readChart() {
    if (!active || request || (saved && !snapshot)) return;
    const pending = new AbortController();
    request = pending;
    const timeout = setTimeout(() => pending.abort(), 10000);
    read.disabled = true;
    clearResult();
    showStatus("Reading chart…", "loading");
    try {
      const chart = await api(path, undefined, pending.signal);
      if (request !== pending) return;
      if (typeof chart?.symbol !== "string" || !Number.isFinite(chart.intervalMinutes))
        throw new Error("Unexpected chart response.");
      renderSummary(chart);
      result = { text: JSON.stringify(chart, null, 2) };
      response.hidden = copy.hidden = false;
      showStatus(chart.symbol + " · " + intervalLabel(chart.intervalMinutes), "ready");
    } catch (error) {
      if (request !== pending) return;
      clearResult();
      if (error.status === 404 && saved)
        showStatus("This saved chart has expired or belongs to a different workspace.", "error", "current");
      else if (error.status === 409 && !saved)
        showStatus("No chart is available in this workspace yet.", "empty", "charts");
      else
        showStatus("The chart could not be read. Try again.", "error");
    } finally {
      clearTimeout(timeout);
      if (request === pending) {
        request = undefined;
        read.disabled = false;
        renderRequests();
      }
    }
  }

  read.addEventListener("click", readChart);
  response.addEventListener("toggle", () => {
    code.textContent = response.open ? result?.text ?? "" : "";
  });

  copy.addEventListener("click", async () => {
    const copied = result;
    if (!copied) return;
    copyStatus.textContent = "";
    try {
      await navigator.clipboard.writeText(copied.text);
      if (result === copied) copyStatus.textContent = "JSON copied to clipboard.";
    } catch {
      if (result === copied) copyStatus.textContent = response.open
        ? "Clipboard unavailable. Select and copy the JSON."
        : "Clipboard unavailable. Open View JSON response to select and copy the JSON.";
    }
  });

  return {
    setActive(show) {
      if (show === active) return;
      active = show;
      if (active) {
        renderRequests();
        void readChart();
      } else {
        request?.abort();
        request = undefined;
        read.disabled = false;
        clearResult();
        if (!saved || snapshot) showStatus("", "");
      }
    },
  };
}
