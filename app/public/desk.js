import { watchlist } from "./watchlist.js";
import { marketPicker, warmPairDirectory, analystListing } from "./symbol-search.js";
import { chartMarketRequest } from "./analyst-market.js";
import { instrumentData, defaults } from "./markets.js";
import { choiceMenu } from "./choice-menu.js";
import { createChart } from "./chart-engine/index.js";
import { isPriceRange } from "./chart-engine/scale.js";
import { candleContextBars, candlePattern, candleSchedule, candleShape, candleStatus, isNamedCandleShape } from "./candle-shape.js";
import { deskLayers } from "./desk-layers.js";
import { deskSeries, lowerBound, validFeedBars } from "./desk-series.js";
import { measurementTool } from "./measure.js";
import { flyout } from "./flyout.js";
import { selectTrigger, syncSelects } from "./select-menu.js";
import { sessionPanel } from "./session-panel.js";
import { zones, chartTypes, intervals, intervalLabel, tradingDates, chartViewRange, feedLabels } from "./chart-tools.js";
import { studyLibrary } from "./library.js";
import { preloadLibrary } from "./study-provider.js";
import { renderStudyPanes } from "./study-panes.js";
import { forexPipSize, priceFormatter } from "./price-format.js";
import { noteReading } from "./chart-notes.js";
import { mountChartDock } from "./chart-dock.js";
import { annotationKinds, candlesThrough } from "./analyst-annotations.js";
import { mountAnalyst } from "./research.js";
import {
  studies,
  parseStudies,
  parseStudy,
  studyLabel,
  linesFor,
} from "./studies.js";
import { browserPrefs, icon, api, modal, esc, logo, hydrateLogo, marketDataMessage } from "./shared.js";
const $ = (id) => document.getElementById(id);
const hostedView = Boolean(document.querySelector('meta[name="td-hosted-workspace"]'));
let analyst, dock, pendingDrawing;
let pickingForAnalyst = false;
let instruments = [...defaults];
try {
  for (const r of JSON.parse(browserPrefs.getItem("td-instruments") || "[]"))
    if (typeof r.id === "string" && !instruments.some((x) => x.id === r.id))
      instruments.push(r);
} catch {}
const instrument = () =>
  instruments.find((x) => x.id === symbol) || {
    id: symbol,
    ticker: symbol.split(/[@:]/)[0],
    name: symbol,
  };
let formatMarketPrice = priceFormatter();
const money = (value) => formatMarketPrice(value);
const periodDate = (t) => tradingDates.format(t * 1000);
let zone = browserPrefs.getItem("td-zone") || "Asia/Dubai";
let chartType = browserPrefs.getItem("td-chart-type") || "candles";
if (!Object.hasOwn(zones, zone)) zone = "Asia/Dubai";
if (!Object.hasOwn(chartTypes, chartType)) chartType = "candles";
let shadeCity =
  browserPrefs.getItem("td-session-shade") ??
  (browserPrefs.getItem("td-tokyo") === "true" ? "Tokyo" : "");
let formatters = {},
  drawnFormation = null,
  drawnRange = null,
  drawnCallout = null,
  remoteStudies = [];
const remoteByScope = new Map();
function setZone(value) {
  zone = value;
  const create = (options) =>
    new Intl.DateTimeFormat("en-GB", { timeZone: zone, ...options });
  formatters = {
    clock: create({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
    candleTime: create({
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }),
    date: create({ day: "numeric", month: "short", year: "numeric" }),
    stamp: create({
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }),
  };
  $("zone").value = zone;
  syncSelects($("zone"));
}
const clock = (t) =>
  interval >= 1440 ? periodDate(t) : formatters.clock.format(t * 1000);
const date = (t) =>
  interval >= 1440 ? periodDate(t) : formatters.date.format(t * 1000);
const stamp = (t) =>
  Number.isFinite(t) ? formatters.stamp.format(t * 1000) : "—";
const options = (items) =>
  Object.entries(items)
    .map(([k, v]) => '<option value="' + esc(k) + '">' + esc(v) + "</option>")
    .join("");
$("zone").innerHTML = options(zones);

$("zone").onchange = (e) => {
  setZone(e.target.value);
  browserPrefs.setItem("td-zone", zone);
  analyst?.rebindChart({clearAnchor:false});
  invalidate();
};
const chartHints = {
  candles: "Open, high, low and close",
  hollow: "Hollow bodies mark rising candles",
  heikin: "Smoothed open and close",
  bars: "Open on the left, close on the right",
  hlc: "High, low and closing tick",
  line: "Connect closing prices",
  area: "Closing line with shaded area",
};
function chartStyleControl() {
  choiceMenu(
    $("chartType"),
    "Chart style",
    Object.entries(chartTypes).map(([value, name]) => ({
      value,
      name,
      hint: chartHints[value],
      icon: icon(value),
    })),
    chartType,
    (next) => {
      chartType = next;
      browserPrefs.setItem("td-chart-type", next);
      chartStyleControl();
      rebuildStudies();
      analyst?.rebindChart({clearAnchor:false});
      invalidate();
    },
  );
}
const fmtPct = (n) => (n >= 0 ? "+" : "") + n.toFixed(2) + "%";
let symbol =
    instruments.find(
      (x) => x.id === browserPrefs.getItem("td-active-instrument"),
    )?.id || "BTC/USD",
  source = "provider",
  interval = Object.hasOwn(intervals, browserPrefs.getItem("td-interval"))
    ? Number(browserPrefs.getItem("td-interval"))
    : 1,
  frame = null,
  events = null,
  following = true,
  visibleCount = 74,
  hover = null,
  selectedTime = null,
  managed = false;
let overlays = new Set(["sma20"]);
try {
  overlays = new Set(
    parseStudies(browserPrefs.getItem("chart-studies") ?? "sma20"),
  );
} catch {}
let generation = 0;
let connection = null;
let intervalLoad = null;
let analystNavigation = null;
let series = deskSeries([...overlays], chartType === "heikin");
setZone(zone);
function overlayColor(id) {
  const kind = parseStudy(id).kind;
  return (
    {
      sma: palette.sma20,
      ema: palette.ema9,
      bb: palette.muted,
      rsi: palette.ema9,
    }[kind] || palette.blue
  );
}
const canvas = $("canvas");
let timeMode =
  browserPrefs.getItem("td-time-mode") === "elapsed" ? "elapsed" : "ordinal";
const frameUrl = (minutes = interval) =>
  new URLSearchParams({
    symbol,
    source,
    interval: minutes,
    zone,
    type: chartType,
    timeMode,
  });
let plotted = [],
  palette = {},
  inspectTab = "candle",
  frozenId = null;
function colors() {
  const s = getComputedStyle(document.documentElement);
  for (const k of [
    "text",
    "faint",
    "line",
    "grid",
    "blue",
    "neutral",
    "panel",
    "lower",
    "muted",
  ])
    palette[k] = s.getPropertyValue("--" + k).trim();
  palette.ema9 =
    document.documentElement.dataset.theme === "dark" ? "#b0b9ff" : "#7264b0";
  palette.sma20 =
    document.documentElement.dataset.theme === "dark" ? "#d2a77a" : "#966334";
}
function themeButton() {
  const dark = document.documentElement.dataset.theme === "dark";
  $("theme").innerHTML = icon(dark ? "sun" : "moon");
  $("theme").setAttribute(
    "aria-label",
    "Switch to " + (dark ? "light" : "dark") + " theme",
  );
  colors();
  chart.setOptions({
    theme: {
      background: palette.panel,
      grid: palette.grid,
      axis: palette.faint,
      text: palette.text,
      accent: palette.blue,
      accentText: dark ? "#122138" : "#fff",
      crosshair: palette.muted,
    },
  });
  invalidate();
}
$("theme").onclick = () => {
  document.documentElement.dataset.theme =
    document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  browserPrefs.setItem("er-theme", document.documentElement.dataset.theme);
  themeButton();
};
const saveViewTitle = hostedView ? "Save chart view" : "Share chart view";
if (hostedView) {
  $("agentNav").title = saveViewTitle;
  $("agentNav").setAttribute("aria-label", saveViewTitle);
}
for (const [id, k, label] of [
  ["agentNav", hostedView ? "bookmark" : "share", ""],
  ["instrumentNav", "table", "Instrument data"],


  ["snapshot", hostedView ? "bookmark" : "share", saveViewTitle],
  ["chartSettings", "settings", ""],
  ["hideAnnotation", "close", ""],
])
  $(id).innerHTML = icon(k) + label;
$("dismiss").onclick = () => $("drawer").close();
$("sessionShade").value = shadeCity;
syncSelects($("sessionShade"));
$("sessionShade").onchange = (e) => {
  shadeCity = e.target.value;
  browserPrefs.setItem("td-session-shade", shadeCity);
  invalidate();
};
let restorePane = null, workspaceScroll = 0;
function setChartFocus(expanded) {
  if (expanded) {
    workspaceScroll = window.scrollY;
    restorePane = dock.currentPane();
    dock.open(null, { focus: false, persist: false });
  }
  document.body.classList.toggle("chartFocus", expanded);
  $("expandChart").setAttribute(
    "aria-label",
    expanded ? "Back to workspace" : "Expand chart",
  );
  $("expandChart").title = expanded ? "Back to workspace" : "Expand chart";
  $("expandChart").setAttribute("aria-pressed", String(expanded));
  if (!expanded) {
    dock.open(restorePane, { focus: false, persist: false });
    window.scrollTo(0, workspaceScroll);
    if (!dock.inSheet()) $("expandChart").focus({ preventScroll: true });
  }
  lastInspectKey = lastMarketKey = "";
  invalidate();
}
$("expandChart").onclick = () => setChartFocus(!document.body.classList.contains("chartFocus"));
document.addEventListener("keydown", (e) => {
  if (
    e.key === "Escape" &&
    document.body.classList.contains("chartFocus") &&
    !$("drawer").open &&
    !dock?.inSheet() &&
    !pickingForAnalyst &&
    !e.defaultPrevented
  ) {
    e.preventDefault();
    e.stopPropagation();
    setChartFocus(false);
  }
}, true);
const studyPopup = flyout($("studyPanel"), () => {
  menuVersion++;
  $("studyContent").replaceChildren();
});
function currentInstrument() {
  const row = instrument();
  const meta = frame?.instrument || {};
  return {
    ...meta,
    ...row,
    type: row.type || meta.type,
    exchange: row.exchange || meta.exchange,
    mic: row.mic || meta.mic_code,
  };
}
const sessionPopup = sessionPanel({ instrument: currentInstrument });
function instrumentHeader() {
  const current = currentInstrument();
  formatMarketPrice = priceFormatter(current);
  sessionPopup.update();
  $("headLogo").innerHTML = logo(current);
  if (frame?.source === "provider" && !managed && !frozenId) hydrateLogo($("headLogo"), current);
  $("pair").textContent = [current.name, current.exchange || current.type]
    .filter(Boolean)
    .join(" · ");
}
let menuVersion = 0;
$("closeStudies").onclick = () => studyPopup.close(true);
function updateCount() {
  const count = overlays.size + remoteStudies.length;
  $("indicatorBtn").innerHTML = icon("line") + 'Indicators' + (count ? '<b class="studyCount">' + count + '</b>' : '');
  $("indicatorBtn").setAttribute("aria-label", count ? "Indicators, " + count + " applied" : "Indicators");
}
function controls() {
  updateCount();
  const current = instrument();
  $("tickerName").textContent = current.ticker;
  $("findMarket").setAttribute(
    "aria-label",
    "Search symbols, current instrument " + current.ticker,
  );
  const daily = dailyInstrument() && !frozenId;
  if (daily && interval < 1440) interval = 1440;
  choiceMenu(
    $("intervals"),
    "Candle interval",
    Object.keys(intervals)
      .map(Number)
      .filter((i) => !daily || i >= 1440)
      .map((i) => ({
        value: String(i),
        name: intervals[i].replace(
          /(\d+)(min|h|day|week|month)/,
          (_, n, u) =>
            n +
            " " +
            {
              min: "minute",
              h: "hour",
              day: "day",
              week: "week",
              month: "month",
            }[u] +
            (n === "1" ? "" : "s"),
        ),
        short: i < 60 ? i + " min" : i === 43200 ? "1 mo" : intervalLabel(i),
      })),
    String(interval),
    (next) => changeInterval(Number(next)),
  );
  chartStyleControl();
  $("sessionShade").disabled = interval >= 1440;
  syncSelects($("sessionShade"));
  $("feedBtn").querySelector("span").textContent = frozenId
    ? "Frozen view"
    : "Market feed";
  $("indicatorBtn").disabled = Boolean(frozenId);
  const periodLocked = Boolean(frozenId);
  $("intervals").disabled = periodLocked;
  document.querySelectorAll("[data-range]").forEach((b) => {
    b.disabled = periodLocked;
    b.setAttribute("aria-pressed", b.dataset.range === activeRange);
  });
  $("measure").innerHTML = icon("ruler");
  instrumentHeader();
  $("dataNav").href =
    "/data.html?symbol=" +
    encodeURIComponent(symbol) +
    "&market=" +
    encodeURIComponent(instrument().type || "");
  $("overlayLegend").innerHTML = [...overlays]
    .filter((id) => !studies[parseStudy(id).kind].pane)
    .map(
      (k) =>
        '<span><i style="background:' +
        overlayColor(k) +
        '"></i>' +
        studyLabel(k) +
        "</span>",
    )
    .join("");
}
function dailyInstrument() {
  return /mutual fund|money market|^funds$|^fund$|^bond/i.test(
    instrument().type || "",
  );
}
function resetIntervalState() {
  $("agentNav").disabled = $("snapshot").disabled = true;
  $("workspaceSyncNotice").hidden = true;
  requestedView = "";
  clearTimeout(publishTimer);
  studyPopup.close();
  sessionPopup.close();
  remoteStudies = remoteByScope.get(symbol + "|" + interval) || [];
  $("studyPanes").replaceChildren();
  $("studyPanes")._studyMarkup = null;
  $("chartType").disabled = false;
  $("timeMode").disabled = false;
  syncSelects($("timeMode"));
  $("measure").disabled = false;
  $("measureRead").querySelector("button").hidden = false;
  plotted = [];
  ruler.clear();
  series = deskSeries([...overlays], chartType === "heikin");
  chart.setSeries({ key: symbol, timeMode, intervalSeconds: interval * 60 });
  chart.setViewport({ bars: defaultViewBars, follow: true });
  lastInspectKey = lastMarketKey = "";
  selectedTime = null;
  $("clearCandle").hidden = true;
  $("studyNotice").textContent = "";
  finishCandlePick(false);
  pendingDrawing = null;
  $("backToAnalysis").hidden = true;
  analyst.rebindChart({symbol});
  following = true;
  hover = null;
  controls();
}
function cancelIntervalLoad() {
  if (!intervalLoad) return;
  intervalLoad.stream?.close();
  clearTimeout(intervalLoad.timer);
  intervalLoad = null;
}
function chartNotice(text, retry, openCurrentChart) {
  const message = $("chartMessage");
  message.hidden = !text;
  message.classList.toggle("pendingFeedback", /^(?:Loading|Refreshing)\b/.test(text) && !retry);
  message.textContent = text;
  function action(label, callback) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "raised";
    button.textContent = label;
    button.onclick = () => {
      if (document.activeElement === button)
        $("intervals").focus({ preventScroll: true });
      callback();
    };
    message.append(" ", button);
  }
  if (retry) action("Retry", retry);
  if (openCurrentChart) action("Open current chart", openCurrentChart);
}
function start({ useConfiguredInstrument = false } = {}) {
  cancelIntervalLoad();
  if (dailyInstrument() && interval < 1440) interval = 1440;
  const current = ++generation;
  events?.close();
  events = null;
  if (frozenId || new URLSearchParams(location.search).has("snapshot")) {
    frozenId = null;
    history.replaceState(history.state, "", "/");
  }
  frame = null;
  resetIntervalState();
  chart.setHistory([], { resetRevision: true });
  $("quoteStamp").textContent = "";
  $("candleRead").replaceChildren();
  $("candleLens").hidden = true;
  $("navigator").replaceChildren();
  $("streamState").textContent = "Connecting…";
  $("price").textContent = "—";
  $("change").textContent = "";
  $("change").removeAttribute("title");
  $("change").removeAttribute("aria-label");
  $("changePeriod").textContent = "";
  $("range").textContent =
    $("visibleHigh").textContent =
    $("visibleLow").textContent =
      "—";
  $("inspectBody").innerHTML = "";
  invalidate();
  connection = {
    ready: connectFeed(current, useConfiguredInstrument, interval),
    retry: () => start({ useConfiguredInstrument }),
  };
  return loadInterval(interval, activeRange);
}
async function connectFeed(current, useConfiguredInstrument, initialInterval) {
  const config = await api("/api/v1/feed");
  if (current !== generation) return;
  managed = config.managed;
  if (managed && useConfiguredInstrument && config.provider?.symbol) {
    symbol = config.provider.symbol;
    analyst.rebindChart({symbol});
    controls();
  }
  if (managed && config.provider?.symbol !== symbol)
    throw Error("This instrument is unavailable on the configured feed.");
  let provider = config.provider, initialIntervalError;
  if (!managed) {
    const params = new URLSearchParams({ symbol });
    if (dailyInstrument()) params.set("daily", "true");
    if (Object.hasOwn(intervals, initialInterval)) params.set("initialInterval", initialInterval);
    ({ provider, initialIntervalError } = await api("/api/v1/connect?" + params, {}));
  }
  return provider?.symbol === symbol
    ? { intervals: provider.readyIntervals, initialIntervalError }
    : undefined;
}
async function loadInterval(next, range) {
  if (intervalLoad?.next === next && intervalLoad.range === range) return;
  cancelIntervalLoad();
  const pending = { feed: connection, next, range };
  intervalLoad = pending;
  let fallback = "";
  chartNotice("Loading " + intervalLabel(next) + " candles…");
  let prepared;
  try {
    prepared = await pending.feed.ready;
  } catch (error) {
    if (intervalLoad !== pending) return;
    cancelIntervalLoad();
    analystNavigation?.finish(marketDataMessage(error, "Prices are unavailable for this market."));
    $("streamState").textContent = /allowance|limit/i.test(error.message)
      ? "Credit limit"
      : error.message.includes("include")
        ? "Access restricted"
        : "Feed unavailable";
    chartNotice(marketDataMessage(error, "Prices are unavailable for this market."), pending.feed.retry);
    return;
  }
  if (intervalLoad !== pending) return;
  const base = dailyInstrument() ? 1440 : 1;
  next = Math.max(next, base);
  if (next > 1 && (frame || !prepared?.intervals?.includes(next))) {
    try {
      if (!frame && prepared?.initialIntervalError?.interval === next) {
        const error = prepared.initialIntervalError;
        prepared.initialIntervalError = null;
        throw error;
      }
      await api("/api/v1/history?" + frameUrl(next));
    } catch (error) {
      if (intervalLoad !== pending) return;
      if (frame || next === base) {
        rejectInterval(pending, next, range, error.message);
        return;
      }
      fallback =
        intervalLabel(next) +
        " history could not load. Showing " +
        intervalLabel(base) +
        " candles. " +
        marketDataMessage(error, "Try this interval again later.");
      next = base;
      range = "";
      pending.next = next;
      pending.range = range;
    }
  }
  if (intervalLoad !== pending) return;
  try {
    openIntervalStream(pending, next, range, fallback);
  } catch (error) {
    rejectInterval(pending, next, range, error.message);
  }
}
function rejectInterval(pending, next, range, reason) {
  if (intervalLoad !== pending) return;
  cancelIntervalLoad();
  analystNavigation?.finish(marketDataMessage(reason, "This interval could not load."));
  if (!frame) $("streamState").textContent = "Feed unavailable";
  const retry =
    reason === "Connect the selected instrument first."
      ? () => reconnectInterval(next, range)
      : () => loadInterval(next, range);
  chartNotice(
    intervalLabel(next) +
      " candles could not load. " +
      (frame ? "Showing " + intervalLabel(interval) + " candles. " : "") +
      marketDataMessage(reason, "Try this interval again."),
    retry,
  );
}
function reconnectInterval(next, range) {
  connection = {
    ready: connectFeed(generation, false),
    retry: () => reconnectInterval(next, range),
  };
  return loadInterval(next, range);
}
function openIntervalStream(pending, next, range, fallback) {
  const requestedSymbol = symbol;
  const requestedSource = source;
  const recovering = pending.recovering === true;
  const es = new EventSource(
    "/api/v1/stream?" + frameUrl(next) + "&indicators=",
  );
  pending.stream = es;

  function showState(state) {
    if (frame) frame.state = state;
    $("streamState").textContent = feedLabels.get(state);
    invalidate();
  }

  function reopen() {
    if (intervalLoad || events || !frame || interval !== next || symbol !== requestedSymbol) return;
    const resume = { next, range: activeRange, recovering: true };
    intervalLoad = resume;
    showState("Reconnecting…");
    chartNotice("Refreshing " + intervalLabel(next) + " candles…");
    try {
      openIntervalStream(resume, next, activeRange, "");
    } catch {
      cancelIntervalLoad();
      offerRetry();
    }
  }

  function offerRetry() {
    showState("Connection error");
    chartNotice("Showing the last received candles.", reopen);
  }

  function interrupt(reason) {
    if (intervalLoad === pending) {
      if (!recovering) return rejectInterval(pending, next, range, reason);
      cancelIntervalLoad();
      return offerRetry();
    }
    if (events !== es) return;
    events = null;
    es.close();
    // Preserve any newer interval selection already in flight.
    if (intervalLoad) showState("Connection error");
    else if (recovering) offerRetry();
    else reopen();
  }

  function validMeta(packet) {
    return typeof packet?.streamId === "string" && packet.streamId.length > 0 &&
      Number.isSafeInteger(packet.revision) && packet.revision >= 0 &&
      typeof packet.state === "string" && packet.state.length > 0 &&
      (packet.quoteKind == null || ["tick", "bar"].includes(packet.quoteKind)) &&
      (packet.quotePrice == null || Number.isFinite(packet.quotePrice)) &&
      (packet.quoteTime == null || (Number.isFinite(packet.quoteTime) && Math.abs(packet.quoteTime) <= 8.64e12)) &&
      (packet.quoteKind !== "tick" || (Number.isFinite(packet.quotePrice) && Number.isFinite(packet.quoteTime))) &&
      (packet.asOf == null || Number.isFinite(packet.asOf));
  }

  function validRetention(bars, firstTime) {
    if (firstTime === undefined) return true;
    if (!Number.isSafeInteger(firstTime) || bars[0]?.time < firstTime) return false;
    const previous = frame.candles;
    return bars[0]?.time === firstTime || previous[lowerBound(previous, firstTime)]?.time === firstTime;
  }

  pending.timer = setTimeout(() => interrupt("The stream did not send a chart in time."), 15000);
  es.addEventListener("frame", (e) => {
    const switching = intervalLoad === pending;
    if (!switching && events !== es) return;
    let fresh;
    try {
      fresh = JSON.parse(e.data);
    } catch {
      return interrupt("The stream returned an unreadable chart.");
    }
    if (
      fresh?.symbol !== requestedSymbol ||
      fresh.source !== requestedSource ||
      fresh.intervalMinutes !== next ||
      !validMeta(fresh) || !validFeedBars(fresh.candles) || !fresh.candles.length
    ) {
      return interrupt("The stream returned unexpected chart data.");
    }
    if (frame && (!switching || recovering) &&
        fresh.streamId === frame.streamId && fresh.revision < frame.revision) return;

    let historicalView;
    const intervalChanged = switching && !recovering;
    if (switching) {
      const previous = chart.getViewport();
      if (intervalChanged && frame && previous.bars && !previous.follow && !range)
        historicalView = previous;
      events?.close();
      clearTimeout(pending.timer);
      intervalLoad = null;
      events = es;
      chartNotice(fallback);
    }
    frame = fresh;
    if (intervalChanged) {
      generation++;
      interval = next;
      activeRange = range;
      visibleCount = 74;
      browserPrefs.setItem("td-interval", interval);
      resetIntervalState();
    } else instrumentHeader();

    frame.candles = series.history(fresh.candles, fresh.revision);
    chart.setHistory(frame.candles, {
      revision: fresh.revision,
      resetRevision: true,
    });
    chart.setOptions({ style: chartType });
    if (!switching || !recovering) refreshProviderStudies(frame.candles.at(-1)?.time);
    if (historicalView && frame.candles.length)
      restoreIntervalWindow(historicalView, frame.candles);
    else if (intervalChanged) applyRange();
    if (intervalChanged) restoreStudies(generation);
    invalidate();
  });
  es.addEventListener("update", (e) => {
    if (events !== es || !frame) return;
    let d;
    try {
      d = JSON.parse(e.data);
    } catch {
      return interrupt("The stream returned an unreadable update.");
    }
    if (d?.streamId !== frame.streamId || !Number.isSafeInteger(d.revision) || d.revision < 0)
      return interrupt("The stream returned an unexpected update.");
    if (d.revision <= frame.revision) return;
    const bars = Object.hasOwn(d, "bars") ? d.bars : d.bar == null ? [] : [d.bar];
    if (
      !validMeta(d) || !validFeedBars(bars) || (d.bar != null && !validFeedBars([d.bar])) ||
      (d.baseRevision !== undefined && d.baseRevision !== frame.revision) ||
      !validRetention(bars, d.firstTime)
    ) return interrupt("The stream returned an unexpected update.");
    const changed = series.apply(bars, d.revision, d.firstTime);
    if (!changed) return;
    frame.candles = changed.rows;
    if (changed.reset) chart.setHistory(changed.rows, { revision: d.revision });
    else if (changed.changed.length)
      chart.updateBars(changed.changed, { revision: d.revision });
    refreshProviderStudies(frame.candles.at(-1)?.time);
    Object.assign(frame, {
      revision: d.revision,
      recovery: d.recovery,
      asOf: d.asOf,
      quoteKind: d.quoteKind,
      quotePrice: d.quotePrice,
      quoteTime: d.quoteTime,
      state: d.state,
    });
    invalidate();
  });
  es.onerror = () => interrupt("The stream could not connect.");
}
function restoreIntervalWindow(previous, rows) {
  const from = lowerBound(rows, previous.from);
  const to = lowerBound(rows, previous.to + 1);
  if (to > from) {
    chart.setViewport({
      from: rows[from].time,
      to: rows[to - 1].time,
      follow: false,
    });
  } else {
    const count = Math.min(74, to || rows.length);
    const right = to ? to - 1 : count - 1;
    chart.setViewport({ to: rows[right].time, bars: count, follow: false });
    chartNotice(
      "No candle opens inside the previous window at this interval. Showing the nearest available dates.",
    );
  }
}
function rememberStudies(scope, list) {
  updateCount();
  remoteByScope.set(scope, list);
  browserPrefs.setItem(
    "td-provider-" + scope,
    JSON.stringify(
      list.map((s) => ({ id: s.id, route: s.route, params: s.params })),
    ),
  );
}
async function restoreStudies(current) {
  const scope = symbol + "|" + interval;
  if (managed || remoteByScope.has(scope)) return;
  let saved;
  try {
    saved = JSON.parse(browserPrefs.getItem("td-provider-" + scope) || "[]");
  } catch {
    return;
  }
  for (const entry of saved) {
    if (current !== generation) return;
    try {
      let study;
      try {
        study = await api("/api/v1/studies/" + encodeURIComponent(entry.id));
      } catch {
        if (current !== generation) return;
        study = await api("/api/v1/indicator", {
          route: entry.route,
          params: entry.params,
        });
      }
      if (current !== generation) return;
      remoteStudies = [
        ...remoteStudies.filter((x) => x.route !== study.route),
        study,
      ];
      studyUpdates.set(study.id, frame?.candles.at(-1)?.time);
      invalidate();
    } catch (e) {
      if (current === generation)
        $("studyNotice").textContent = marketDataMessage(e, "This indicator is unavailable for this market.");
    }
  }
  if (current === generation && remoteStudies.length)
    rememberStudies(scope, remoteStudies);
}
const studyUpdates = new Map();
function refreshProviderStudies(barTime) {
  if (
    !barTime ||
    document.hidden ||
    !following ||
    frozenId ||
    !remoteStudies.length
  )
    return;
  const scope = symbol + "|" + interval;
  for (const study of remoteStudies) {
    const last = studyUpdates.get(study.id);
    if (
      study.refreshError ||
      last === barTime ||
      study.values.at(-1)?.time >= barTime
    )
      continue;
    studyUpdates.set(study.id, barTime);
    const gen = generation;
    const active = () =>
      gen === generation &&
      !document.hidden &&
      following &&
      remoteStudies.includes(study);
    setTimeout(async () => {
      if (!active()) {
        studyUpdates.delete(study.id);
        return;
      }
      try {
        const next = await api("/api/v1/indicator", {
          route: study.route,
          params: study.params,
        });
        if (!active()) return;
        studyUpdates.delete(study.id);
        studyUpdates.set(next.id, barTime);
        remoteStudies = remoteStudies.map((s) => (s === study ? next : s));
        rememberStudies(scope, remoteStudies);
      } catch (e) {
        if (active()) study.refreshError = marketDataMessage(e, "This indicator could not be refreshed.");
      }
      invalidate();
    }, 2000);
  }
}
function displayBar(b) {
  return {
    time: b.time,
    open: b.haOpen,
    high: b.haHigh,
    low: b.haLow,
    close: b.haClose,
  };
}
const defaultViewBars = 74;
const minZoomBars = 4;
let savedPriceRange = null;
const ruler = measurementTool({
  onStart: () => clearInspection(),
  button: $("measure"),
  strip: $("measureRead"),
  canvas,
  format: money,
  invalidate,
});
const layers = deskLayers({
  settings: () => ({
    local: overlays,
    remote: remoteStudies,
    pattern: drawnFormation,
    range: drawnRange,
    callout: drawnCallout,
    anchorTime: analyst?.getAnchor(),
    annotationStamp: (time) =>
      interval >= 1440
        ? periodDate(time)
        : formatters.candleTime.format(time * 1000),
    shade: shadeCity,
    interval,
    palette,
  }),
  ruler,
  colorFor: overlayColor,
});
const chart = createChart(canvas, {
  visibleBars: defaultViewBars,
  minVisibleBars: minZoomBars,
  maxBars: 5000,
  intervalSeconds: interval * 60,
  style: chartType,
  font: "11px Montserrat, sans-serif",
  showReadout: false,
  formatPrice: money,
  formatTime: (t) =>
    interval >= 1440
      ? periodDate(t)
      : interval >= 60
        ? formatters.candleTime.format(t * 1000)
        : clock(t),
  getDisplayBars: (rows) =>
    chartType === "heikin" ? rows.map(displayBar) : undefined,
  formatInspectTime: (t) =>
    interval >= 1440
      ? periodDate(t)
      : formatters.candleTime.format(t * 1000) + " " + zones[zone],
  getPriceValues: layers.priceValues,
  beforeSeries: layers.under,
  afterSeries: layers.over,
  onSelect(hit) {
    if (!hit || ruler.select(hit.bar)) return false;
    const time = hit.bar.time;
    if (!pickingForAnalyst && analyst.getAnchor() === time) {
      clearInspection();
      return false;
    }
    analyst.selectCandle(time);
    finishCandlePick(true);
  },
  onInspect(hit) {
    selectedTime = hit?.pinned ? hit.bar.time : null;
    hover = hit?.index ?? null;
    $("candleLens").classList.toggle("lensRight", !!hit && hit.x < canvas.clientWidth * 0.45);
    ruler.hover(hit?.bar.time);
  },
  onRender(paint) {
    plotted = paint?.bars || [];
    renderedRevision = frame?.revision;
    renderedStreamId = frame?.streamId;
    if (plotted.length && analystNavigation) settleAnalystNavigation();
    const view = chart.getViewport();
    $("fitPrice").disabled = !view.total;
    $("resetView").disabled = !view.total;
    $("zoomOut").disabled = view.bars >= view.total;
    $("zoomIn").disabled = view.bars <= minZoomBars;
    visibleCount = view.bars;
    following = view.follow;
    if (activeRange && !following) clearRange();
    if (plotted.length && pendingDrawing) {
      const saved = pendingDrawing;
      pendingDrawing = null;
      if ((saved.reading && annotationKinds.includes(saved.reading)) || (!saved.reading && frame.comparison)) {
        analyst.restoreReading({ ...saved, snapshot: { id: frozenId, chart: frame } });
      } else analyst.selectCandle(saved.anchor);
    }
    if (plotted.length) updateUI();
  },
});
$("timeMode").value = timeMode;
syncSelects($("timeMode"));
$("timeMode").onchange = () => {
  timeMode = $("timeMode").value;
  browserPrefs.setItem("td-time-mode", timeMode);
  chart.setSeries({ timeMode });
};
function rebuildStudies() {
  chart.setOptions({ style: chartType });
  if (!frame || frozenId) return;
  frame.candles = series.configure([...overlays], chartType === "heikin");
  chart.setHistory(frame.candles, {
    revision: frame.revision,
    resetRevision: true,
  });
}
function invalidate() {
  chart.invalidate();
}
function addMeasurement(params) {
  const value = ruler.value(plotted);
  if (value) params.set("measure", value.from + "," + value.to);
}
let renderedRevision, renderedStreamId;
let publishedView = "", requestedView = "", publishing = false;
let publishTimer, retryAfter = 0, leaving = false;
async function publishViewport() {
  if (leaving || publishing || document.hidden || !plotted.length || !requestedView) return;
  const query = requestedView;
  publishing = true;
  try {
    await api("/api/v1/workspace?" + query, {}, AbortSignal.timeout(5000));
    publishedView = query;
    retryAfter = 0;
    $("workspaceSyncNotice").hidden = true;
  } catch {
    // A lost response does not tell us which view the server actually stored.
    publishedView = "";
    retryAfter = Date.now() + 5000;
    if (query === requestedView && !leaving) {
      const notice = $("workspaceSyncNotice");
      notice.textContent = "Agents may see an earlier chart view. Retrying…";
      notice.hidden = false;
    }
  } finally {
    publishing = false;
    if (!leaving && requestedView && requestedView !== publishedView && !document.hidden) {
      clearTimeout(publishTimer);
      publishTimer = setTimeout(publishViewport, Math.max(180, retryAfter - Date.now()));
    }
  }
}
function shareViewport() {
  if (!plotted.length || managed || document.hidden) return;
  const p = frozenId ? new URLSearchParams({ snapshot: frozenId }) : frameUrl();
  p.set("from", plotted[0].time);
  p.set("to", plotted.at(-1).time);
  p.set("zone", zone);
  if (!frozenId) {
    addMeasurement(p);
    p.set("indicators", [...overlays].join(","));
    p.set("studies", remoteStudies.map((s) => s.id).join(","));
  }
  const query = p.toString();
  if (query === requestedView) return;
  requestedView = query;
  clearTimeout(publishTimer);
  if (!publishing && query !== publishedView)
    publishTimer = setTimeout(publishViewport, Math.max(180, retryAfter - Date.now()));
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    requestedView = publishedView = "";
    invalidate();
  }
});
let lastInspectKey = "", lastStudySet = null;
let lastMarketKey = "",
  overviewRevision = "",
  overviewPoints = "";
function updateUI() {
  if (!frame || !plotted.length) return;
  if ($("snapshot").disabled || $("agentNav").disabled)
    $("snapshot").disabled = $("agentNav").disabled = false;
  shareViewport();
  analyst.refreshContext();
  const last = plotted.at(-1),
    first = plotted[0],
    pinnedTime = analyst.getAnchor() ?? selectedTime,
    candidate = pinnedTime == null ? null : frame.candles[lowerBound(frame.candles, pinnedTime)],
    pinned = candidate && candidate.time === pinnedTime ? candidate : null,
    selected = pinned || plotted[hover] || last;
  if (!pinned) selectedTime = null;
  const marketKey = [frame.streamId, frame.revision, frame.symbol, interval, first.time, last.time, zone, following, frame.state, frame.quoteTime, frame.quotePrice].join("|");
  const inspectKey = [marketKey, selected.time, !!pinned, hover == null, inspectTab, $("inspector").hidden, chartType, [...overlays].join(",")].join("|");
  if (lastInspectKey !== inspectKey || lastStudySet !== remoteStudies) {
    lastInspectKey = inspectKey;
    lastStudySet = remoteStudies;
    inspectCandle(selected, pinned, first, last);
  }
  if (lastMarketKey === marketKey) return;
  lastMarketKey = marketKey;
  const latestBar = frame.candles.at(-1);
  const showTick =
    !frozenId &&
    frame.quoteKind === "tick" &&
    Number.isFinite(frame.quotePrice);
  $("price").innerHTML =
    money(showTick ? frame.quotePrice : latestBar.close) +
    "<small>" +
    esc(frame.priceCurrency || instrument().currency || "") +
    "</small>";
  $("streamState").title = frame.recovery?.state === "unavailable"
    ? "Some historical prices could not be refreshed."
    : "";
  $("streamState").textContent =
    (following ? "" : "History · ") +
    (frozenId ? "Saved chart view" : feedLabels.get(frame.state) || frame.state);
  if (document.body.classList.contains("chartFocus")) return;
  $("quoteStamp").textContent =
    (frozenId ? "Saved close" : showTick ? "Last tick" : "Last candle") +
    " · " +
    (interval >= 1440 && !showTick
      ? periodDate(latestBar.time)
      : formatters.stamp.format(
          (showTick ? frame.quoteTime : latestBar.time) * 1000,
        ) +
        " " +
        zones[zone]);
  const change = (last.close / first.open - 1) * 100;
  const move = $("change");
  const range = chartViewRange({ from: first.time, to: last.time }, interval, zone);
  const method = "From the first visible open to the last visible price. ";
  move.textContent = Number.isFinite(change) ? fmtPct(change) : "—";
  move.title = method + range;
  move.setAttribute("aria-label", "Visible change " + move.textContent + ". " + move.title);
  $("changePeriod").textContent = "Visible change";
  move.className = Number.isFinite(change) ? (change < 0 ? "neg" : "pos") : "";
  let highest = first.high, lowest = first.low;
  for (const bar of plotted) {
    highest = Math.max(highest, bar.high);
    lowest = Math.min(lowest, bar.low);
  }
  const high = money(highest), low = money(lowest);
  $("visibleHigh").textContent = high;
  $("visibleLow").textContent = low;
  $("range").textContent = high + " / " + low;
  const full = frame.candles;
  const overviewKey = [
    frame.streamId,
    frame.revision,
    interval,
    full.length,
  ].join("|");
  if (overviewKey !== overviewRevision) {
    overviewRevision = overviewKey;
    const sampled = [];
    const stride = Math.max(1, Math.ceil(full.length / 200));
    for (let i = 0; i < full.length - 1; i += stride) sampled.push(full[i]);
    sampled.push(full.at(-1));
    const low = Math.min(...sampled.map((b) => b.close)),
      high = Math.max(...sampled.map((b) => b.close));
    const start = full[0].time,
      span = full.at(-1).time - start || 1;
    overviewPoints = sampled
      .map(
        (b) =>
          (((b.time - start) / span) * 800).toFixed(1) +
          "," +
          (27 - ((b.close - low) / (high - low || 1)) * 23).toFixed(1),
      )
      .join(" ");
  }
  const t0 = full[0].time,
    span = full.at(-1).time - t0 || 1,
    x0 = ((first.time - t0) / span) * 800,
    x1 = ((last.time - t0) / span) * 800;
  $("navigator").innerHTML =
    '<polyline points="' +
    overviewPoints +
    '" fill="none" stroke="var(--neutral)" stroke-width="1.4"/><rect x="' +
    x0 +
    '" y=".5" width="' +
    Math.max(3, x1 - x0) +
    '" height="29" rx="3" fill="var(--wash)" stroke="var(--blue)"/>';
  $("historyPan").max = Math.max(
    0,
    full.length - Math.min(visibleCount, full.length),
  );
  $("historyPan").value = following
    ? $("historyPan").max
    : chart.getViewport().startIndex;

}
function candleDescription(shape, status, smoothed) {
  const top = 3 + shape.upper * 24, height = Math.max(1.5, shape.body * 24);
  const wick = shape.upper || shape.lower || shape.body ? '<path d="M9 3v24"/>' : "";
  const glyph = '<svg viewBox="0 0 18 30" aria-hidden="true">' + wick +
    '<rect x="4" y="' + (wick ? top : 14) + '" width="10" height="' + height + '" rx="0.6"/></svg>';
  const direction = !shape.body ? "flat" : shape.up ? "up" : "down";
  const toneHelp = {
    Neutral: "The shape alone gives no clear directional bias.",
    "Bullish context": "The shape followed an observed decline.",
    "Bearish context": "The shape followed an observed rise.",
    "Buying pressure": "The rise from open to close accounts for most of the candle.",
    "Selling pressure": "The decline from open to close accounts for most of the candle.",
  };
  const tone = shape.tone ? '<abbr title="' + esc(toneHelp[shape.tone]) + '">' + esc(shape.tone) + '</abbr>' : "";
  const context = [esc(status), tone, smoothed ? "Heikin Ashi" : ""].filter(Boolean).join(" · ");
  return '<div class="shapeHead" data-direction="' + direction + '">' + glyph +
    '<div><strong>' + esc(shape.name) + '</strong>' + (context ? '<small>' + context + '</small>' : '') +
    '</div></div>';
}
function inspectCandle(selected, pinned, first, last) {
  const chartFocus = document.body.classList.contains("chartFocus");
  const inspecting = (!!pinned || hover != null) && selected.time >= first.time && selected.time <= last.time;
  const showShape = inspecting || (!$("inspector").hidden && inspectTab === "candle");
  const smoothed = chartType === "heikin";
  const index = showShape ? lowerBound(frame.candles, selected.time) : -1;
  const schedule = index >= 0 && interval === 1440 ? candleSchedule(currentInstrument()) : undefined;
  const shape = index >= 0 ? candleShape(frame.candles, index, smoothed, interval, schedule) : null;
  const pattern = index >= 0 ? candlePattern(frame.candles, index, interval, schedule) : null;
  const state = candleStatus(selected);
  const closed = state === "Closed";
  const statusHint = state === "Forming"
    ? frozenId ? "This interval was still open when the chart was saved." : "Prices can change until the interval ends."
    : closed ? "This interval has ended." : "The feed has yet to confirm that this interval ended.";
  const priceKeys = ["open", "high", "low", "close"];
  const priceLabel = (key) => key === "close" && !closed ? "Last price" : key[0].toUpperCase() + key.slice(1);
  const patternFirst = pattern && !isNamedCandleShape(shape);
  const sequenceLength = pattern ? pattern.bars + (smoothed ? ' market candles' : ' candles') : '';
  const patternLine = (showStatus) => !pattern ? '' : patternFirst
    ? '<div class="shapeHead"><div><strong>' + esc(pattern.name) + '</strong><small>' +
      (showStatus ? state + ' · ' : '') + sequenceLength + '</small></div></div>'
    : '<small class="candlePattern">' + esc(pattern.name) + ' · ' + sequenceLength + '</small>';
  const interpretation = pattern?.meaning ?? shape?.meaning;
  const description = patternFirst ? patternLine(true) : (shape ? candleDescription(shape, state, smoothed) :
    '<div class="shapeHead"><strong>' + esc(state + " candle") + '</strong></div>') + patternLine(true);
  const lens = $("candleLens");
  lens.hidden = !inspecting;
  if (!lens.hidden) {
    const compact = chartFocus && !pinned;
    const prices = !compact && (chartFocus || !shape) ?
      (smoothed ? '<small class="priceSource">Market prices</small>' : '') + '<dl class="focusPrices">' +
      priceKeys.map(k => '<div><dt>' + priceLabel(k) + '</dt><dd>' + money(selected[k]) + '</dd></div>').join("") + '</dl>' : "";
    lens.classList.toggle("compact", compact);
    lens.innerHTML = description + (compact ? '' : '<p>' + esc(interpretation ?? statusHint) + '</p>') + prices;
  }
  $("clearCandle").hidden = !pinned || (chartFocus && !inspecting);
  if (!chartFocus) {
    $("candleRead").innerHTML =
      (pinned ? '<span class="candlePinned">Selected</span>' : "") +
      "<time>" +
      esc(
        interval >= 1440
          ? periodDate(selected.time)
          : formatters.candleTime.format(selected.time * 1000),
      ) +
      "</time>" +
      priceKeys
        .map(
          (k) =>
            '<span title="' +
            priceLabel(k) +
            '"><small>' +
            (k === "close" && !closed ? "Last" : k[0].toUpperCase()) +
            "</small> " +
            money(selected[k]) +
            "</span>",
        )
        .join("");
  }
  if (!$("inspector").hidden) {
    $("inspectBody").innerHTML =
      '<div class="inspectStamp"><div class="label candleState ' + state.toLowerCase() + '" title="' + esc(statusHint) + '">' +
      esc(state + " candle") +
      "</div><b>" +
      clock(selected.time) +
      " <small>" +
      (interval >= 1440 ? "" : zones[zone]) +
      '</small></b><div class="label">' +
      (interval >= 1440 ? "Trading date" : date(selected.time)) +
      '</div>' + (state === "Forming" ? '<p class="candleStateHint">' + esc(statusHint) + '</p>' : '') + '</div>' +
      (shape || pattern ? '<div class="detailCandleShape">' + (shape && !patternFirst ? candleDescription(shape, "", smoothed) : '') +
        patternLine(false) + '<p>' + esc(interpretation) + '</p></div>' : '') + '<div class="pairGrid">' +
      priceKeys
        .map(
          (k) =>
            '<div class="tile"><span class="label">' +
            priceLabel(k) +
            "</span><strong>" +
            money(selected[k]) +
            "</strong></div>",
        )
        .join("") +
      '</div><div class="inspectRows"><div class="kv"><span>Interval</span><b>' +
      intervalLabel(interval) +
      "</b></div></div>";
    if (inspectTab === "agent")
      $("inspectBody").innerHTML =
        '<div class="inspectStamp"><div class="label">Visible range · ' + intervalLabel(interval) + '</div><b>' +
        esc(chartViewRange({ from: first.time, to: last.time }, interval, zone)) +
        '</b></div><div class="inspectRows"><div class="kv"><span>Symbol</span><b>' +
        esc(symbol) +
        '</b></div><div class="kv"><span>Source</span><b>' +
        "Twelve Data" +
        '</b></div><div class="kv"><span>Indicators</span><b>' +
        esc(
          [...overlays]
            .map(studyLabel)
            .concat(remoteStudies.map((s) => s.title))
            .join(", ") || "None",
        ) +
        '</b></div><div class="kv"><span>Chart style</span><b>' +
        esc(chartTypes[chartType]) +
        "</b></div></div>";
    else {
      for (const id of overlays) {
        const values = linesFor(id)
          .map((k) => money(selected[k]))
          .join(" / ");
        $("inspectBody")
          .querySelector(".inspectRows")
          .insertAdjacentHTML(
            "beforeend",
            '<div class="kv"><span>' +
              studyLabel(id) +
              "</span><b>" +
              values +
              "</b></div>",
          );
      }
      const fraction =
        selected.high === selected.low
          ? 50
          : ((selected.close - selected.low) / (selected.high - selected.low)) *
            100;
      $("inspectBody").insertAdjacentHTML(
        "beforeend",
        '<div class="rangeNote"><div class="label">' + priceLabel("close") +
          ' within candle range</div><div class="rangeTrack"><i style="left:' +
          Math.max(0, Math.min(100, fraction)) +
          '%"></i></div><div><span>' +
          money(selected.low) +
          "</span><span>" +
          money(selected.high) +
          "</span></div></div>",
      );
    }
    if (chartType === "heikin" && inspectTab === "candle") {
      const ha = displayBar(selected);
      if (ha)
        $("inspectBody").insertAdjacentHTML(
          "beforeend",
          '<div class="kv"><span>Heikin Ashi O / H / L / ' + (closed ? 'C' : 'Last') + '</span><b>' +
            priceKeys
              .map((k) => money(ha[k]))
              .join(" / ") +
            "</b></div>",
        );
    }
  }
  renderStudyPanes(
    $("studyPanes"),
    [
      ...[...overlays]
        .filter((id) => studies[parseStudy(id).kind].pane)
        .map((id) => ({
          id,
          title: studyLabel(id),
          kind: parseStudy(id).kind,
          local: true,
          fields: linesFor(id),
          values: plotted,
        })),
      ...remoteStudies,
    ],
    plotted,
    selected,
    money,
    (t) =>
      interval >= 1440
        ? periodDate(t)
        : formatters.stamp.format(t * 1000) + " " + zones[zone],
  );
}
function clearRange() {
  if (!activeRange) return;
  activeRange = "";
  document
    .querySelectorAll("[data-range]")
    .forEach((b) => b.setAttribute("aria-pressed", "false"));
}
function finishCandlePick(returnToAnalyst) {
  const wasPicking = pickingForAnalyst;
  pickingForAnalyst = false;
  $("pickNotice").hidden = true;
  if (wasPicking && returnToAnalyst) dock.open("analyst", { persist: false });
}
function clearInspection() {
  $("backToAnalysis").hidden = true;
  chart.clearSelection();
  analyst?.selectCandle(null);
  finishCandlePick(false);
}
$("pickNotice").querySelector("button").onclick = () => finishCandlePick(true);
$("clearCandle").onclick = () => {
  clearInspection();
  canvas.focus({ preventScroll: true });
};
canvas.addEventListener("keydown", (e) => {
  if (
    e.key.toLowerCase() === "m" &&
    !e.metaKey &&
    !e.ctrlKey &&
    !$("measure").disabled
  ) {
    e.preventDefault();
    $("measure").click();
  }
  if (e.key === "Escape") {
    if (pickingForAnalyst) finishCandlePick(true);
    else clearInspection();
    if (ruler.active()) ruler.clear();
  }
  if (e.key === "Home") clearInspection();
});
$("candleTab").onclick = $("agentTab").onclick = (e) => {
  inspectTab = e.currentTarget.id === "agentTab" ? "agent" : "candle";
  for (const [id, key] of [
    ["agentTab", "agent"],
    ["candleTab", "candle"],
  ]) {
    $(id).classList.toggle("on", inspectTab === key);
    $(id).setAttribute("aria-pressed", inspectTab === key);
  }
  invalidate();
};
$("historyPan").oninput = (e) => {
  if (!frame) return;
  clearRange();
  chart.pan(Number(e.target.value) - chart.getViewport().startIndex);
};
$("zoomIn").onclick = () => {
  clearRange();
  chart.zoom(2 / 3);
};
$("zoomOut").onclick = () => {
  clearRange();
  chart.zoom(1.5);
};
$("latest").onclick = () => {
  clearInspection();
  chart.latest();
  preferences.close(true);
};
$("fitPrice").onclick = () => chart.setPriceRange(null);
$("resetView").onclick = () => {
  if (!frame?.candles.length) return;
  clearRange();
  chart.clearSelection();
  chart.setPriceRange(frozenId ? savedPriceRange : null);
  chart.setViewport({ bars: frozenId ? frame.candles.length : defaultViewBars, follow: true });
  invalidate();
};
function selectInstrument(row, { interval: target, analystRequested = false } = {}) {
  if (!analystRequested) analystNavigation?.finish("The chart selection changed.");
  if (!instruments.some((x) => x.id === row.id)) instruments.push(row);
  if (instruments.length > 12) instruments.splice(3, 1);
  browserPrefs.setItem("td-instruments", JSON.stringify(instruments.slice(3)));
  if (symbol === row.id && !frozenId && connection)
    return target == null ? undefined : changeInterval(target, "", analystRequested);
  symbol = row.id;
  if (target != null) interval = target;
  browserPrefs.setItem("td-active-instrument", symbol);
  activeRange = "";
  return start();
}
function searchSymbols() {
  marketPicker(selectInstrument, instruments, instrument());
}
$("findMarket").onclick = searchSymbols;
$("findMarket").addEventListener("pointerenter", warmPairDirectory, { once: true });
$("findMarket").addEventListener("focus", warmPairDirectory, { once: true });
watchlist(
  $("watchlistButton"),
  $("watchlistPanel"),
  instrument,
  selectInstrument,
  searchSymbols,
);
document.addEventListener("keydown", (e) => {
  const shortcut =
    (e.key === "/" && !e.ctrlKey && !e.metaKey) ||
    (e.key.toLowerCase() === "k" && (e.ctrlKey || e.metaKey));
  if (
    !shortcut ||
    e.defaultPrevented ||
    e.altKey ||
    $("drawer").open ||
    dock?.inSheet() ||
    e.target.closest("input,textarea,select,[contenteditable=true]")
  )
    return;
  e.preventDefault();
  searchSymbols();
});
$("instrumentNav").onclick = () =>
  instrumentData(currentInstrument(), frame?.instrument || {}, controls);
const analystPanel = $("chartAnalyst");
$("chartsNav").addEventListener("click", (event) => {
  if (location.search || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  $("resetView").click();
  canvas.focus({ preventScroll: true });
});
function changeInterval(next, range = "", analystRequested = false) {
  if (!analystRequested) analystNavigation?.finish("The chart selection changed.");
  if (frozenId) return;
  if (next === interval && frame) {
    if (intervalLoad) {
      cancelIntervalLoad();
      chartNotice("");
    }
    if (range) {
      activeRange = range;
      applyRange();
      invalidate();
    }
    return;
  }
  if (connection) return loadInterval(next, range);
  interval = next;
  activeRange = range;
  return start({ useConfiguredInstrument: true });
}

function settleAnalystNavigation() {
  const request = analystNavigation;
  if (!request || intervalLoad || frame?.symbol !== request.symbol) return;
  if (frame.intervalMinutes !== request.interval) {
    request.finish("The requested timeframe could not load. The chart is showing " + intervalLabel(frame.intervalMinutes) + ".");
    return;
  }
  if (request.time != null) {
    const candles = frame.candles;
    const index = lowerBound(candles, request.time);
    const bar = candles[index];
    if (bar?.time !== request.time || bar.complete !== true) {
      request.finish("The matching closed candle is outside the loaded chart history.");
      return;
    }
    const captured = request.match?.geometry?.candles?.find((row) => row.time === bar.time);
    if (captured && ["open", "high", "low", "close"].some((key) => captured[key] !== bar[key])) {
      request.finish("The candle has changed since the scan. Scan again to verify it.");
      return;
    }
    const count = Math.min(defaultViewBars, candles.length);
    const right = Math.min(candles.length - 1, index + Math.floor(count / 3));
    chart.setViewport({ to: candles[right].time, bars: count, follow: false });
    drawnRange = drawnFormation = null;
    drawnCallout = { time: bar.time, price: bar.close, title: request.match?.name || "Closed candle" };
    const pattern = request.match?.geometry?.boundaries;
    if (pattern?.upper && pattern?.lower) drawnFormation = {
      from: request.match.from, to: request.match.to, boundaries: pattern,
      sampleTimes: request.match.geometry.sampleTimes,
    };
    $("hideAnnotation").hidden = false;
    invalidate();
  }
  request.finish();
}

function navigateChart({ row = null, interval: next = null, time = null, match = null, signal } = {}) {
  const target = next ?? interval;
  const targetSymbol = row?.id || symbol;
  if (!Object.hasOwn(intervals, target)) return Promise.resolve({ ok: false, message: "Choose a supported chart timeframe." });
  if (signal?.aborted) return Promise.resolve({ ok: false, message: "Chart navigation was canceled." });
  analystNavigation?.finish("A newer chart selection replaced this request.");
  return new Promise((resolve) => {
    const request = { symbol: targetSymbol, interval: target, time, match, finish };
    analystNavigation = request;
    const timedOut = setTimeout(() => finish("The chart did not load in time."), 18000);
    const abort = () => finish("Chart navigation was canceled.");
    signal?.addEventListener("abort", abort, { once: true });
    function finish(message) {
      if (analystNavigation !== request) return;
      analystNavigation = null;
      clearTimeout(timedOut);
      signal?.removeEventListener("abort", abort);
      resolve(message ? { ok: false, message } : { ok: true });
    }
    if (frame?.symbol === targetSymbol && frame.intervalMinutes === target && plotted.length && !intervalLoad) {
      settleAnalystNavigation();
    } else if (row) selectInstrument(row, { interval: target, analystRequested: true });
    else if (frozenId) {
      interval = target;
      activeRange = "";
      void start();
    } else {
      void changeInterval(target, "", true);
      if (!intervalLoad && plotted.length && frame?.intervalMinutes === target) settleAnalystNavigation();
    }
  });
}
let activeRange = "";
function applyRange() {
  document
    .querySelectorAll("[data-range]")
    .forEach((b) =>
      b.setAttribute("aria-pressed", b.dataset.range === activeRange),
    );
  const rawCandles = frame?.candles;
  if (!activeRange || !rawCandles?.length) return;
  const last = rawCandles.at(-1).time,
    days = { "1D": 1, "5D": 5, "1M": 30, "6M": 183, "1Y": 365 };
  const cutoff =
    activeRange === "All"
      ? -Infinity
      : activeRange === "YTD"
        ? Date.UTC(new Date(last * 1000).getUTCFullYear(), 0, 1) / 1000
        : last - days[activeRange] * 86400;
  const first = rawCandles.findIndex(
    (b) => b.time >= cutoff + (days[activeRange] ? 1 : 0),
  );
  visibleCount = Math.max(1, rawCandles.length - Math.max(0, first));
  chart.setViewport({ bars: visibleCount, follow: true });
}
document.querySelector(".rangePresets").onclick = (e) => {
  const range = e.target.closest("[data-range]")?.dataset.range;
  if (!range || frozenId) return;
  const next = Math.max(
    dailyInstrument() ? 1440 : 1,
    {
      "1D": 1,
      "5D": 5,
      "1M": 60,
      "6M": 1440,
      YTD: 1440,
      "1Y": 1440,
      All: 43200,
    }[range],
  );
  changeInterval(next, range);
};
function indicatorContext() {
  const current = generation;
  function saveRemote(list) {
    remoteStudies = list;
    updateCount();
    for (const study of list)
      if (!studyUpdates.has(study.id))
        studyUpdates.set(study.id, frame?.candles.at(-1)?.time);
    rememberStudies(symbol + "|" + interval, list);
    invalidate();
  }
  return {
    symbol,
    interval,
    overlays,
    frozen: Boolean(frozenId),
    getRemote: () => remoteStudies,
    isCurrent: () => generation === current && !frozenId,
    applyLocal(kind, id) {
      for (const prev of overlays)
        if (parseStudy(prev).kind === kind) overlays.delete(prev);
      if (id) overlays.add(id);
      browserPrefs.setItem("chart-studies", [...overlays].join(","));
      rebuildStudies();
      controls();
      invalidate();
    },
    removeRemote(route) {
      saveRemote(remoteStudies.filter((s) => s.route !== route));
    },
    applyRemote(study) {
      saveRemote([
        ...remoteStudies.filter((s) => s.route !== study.route),
        study,
      ]);
    },
  };
}
$("indicatorBtn").onclick = (event) => {
  const anchor = event.currentTarget;
  if (studyPopup.active() === anchor) {
    studyPopup.close(true);
    return;
  }
  if (frozenId) return;
  const version = ++menuVersion;
  const context = indicatorContext();
  studyPopup.open(anchor);
  studyLibrary({
    ...context,
    show(title, content) {
      $("studyHeading").textContent = title;
      $("studyContent").innerHTML = content;
      studyPopup.position();
    },
    close: () => studyPopup.close(true),
    isCurrent: () => context.isCurrent() && version === menuVersion,
  });
};
function viewParams() {
  const p = frameUrl();
  addMeasurement(p);
  p.set("from", plotted[0].time);
  p.set("to", plotted.at(-1).time);
  p.set("revision", renderedRevision);
  if (renderedStreamId) p.set("streamId", renderedStreamId);
  p.set("studies", remoteStudies.map((s) => s.id).join(","));
  p.set("indicators", [...overlays].join(","));
  return p;
}
function saveView(params, id) {
  if (id) params.set("snapshot", id);
  return api("/api/v1/snapshot?" + params, {});
}
analyst = mountAnalyst(analystPanel, {
  async navigateInstrument(question, requestedInterval, signal) {
    const origin = symbol, originalGeneration = generation;
    const target = chartMarketRequest(question, instrument(), instruments);
    if (!target) return null;
    if (target.message) return { ok: false, message: target.message };
    if (target.ticker === symbol.split(/[@:]/)[0].toUpperCase() && (!target.venue ||
        [instrument().mic, instrument().exchange, symbol.split(/[@:]/)[1]]
          .some(name => name?.toUpperCase() === target.venue.toUpperCase()))) return null;
    try {
      const match = await analystListing(target.ticker, target.venue, instruments);
      if (signal?.aborted || symbol !== origin || generation !== originalGeneration)
        return { ok: false, message: "The chart changed before the listing opened." };
      if (!match.row) return { ok: false, message: match.message };
      return navigateChart({ row: match.row, interval: requestedInterval, signal });
    } catch (error) {
      return { ok: false, message: marketDataMessage(error, "The listing could not be loaded.") };
    }
  },
  getStudyContext: indicatorContext,
  onNavigate: navigateChart,
  getScope(forAnswer = true, anchorTime = null, { historyBars = 0, refreshStudies = false } = {}) {
    const bounded = candlesThrough(plotted, anchorTime);
    const currentFrame = frame,
      id = frozenId;
    let rows = forAnswer && bounded === plotted ? bounded.slice() : bounded;
    if (forAnswer && rows.length && currentFrame?.candles && currentFrame.revision === renderedRevision && (historyBars || refreshStudies)) {
      const candles = currentFrame.candles;
      const start = lowerBound(candles, rows[0].time);
      const end = lowerBound(candles, rows.at(-1).time) + 1;
      let from = start;
      let closed = 0;
      for (let i = end - 1; i >= 0 && closed < historyBars; i--) {
        if (candles[i].complete === true) closed++;
        from = Math.min(from, i);
      }
      rows = candles.slice(from, end);
    }
    const timeFormatter = formatters.stamp;
    const rangeFormatter = formatters.candleTime;
    const dateOnly = interval >= 1440;
    const dateStamp =
      interval >= 1440 ? periodDate : (t) => timeFormatter.format(t * 1000);
    const context = {
      rows,
      anchorTime,
      symbol,
      interval,
      asOf: currentFrame?.asOf,
      exchangeTimeZone: currentFrame?.instrument?.exchange_timezone,
      following: chart.getViewport().follow,
      atLatest: rows.at(-1)?.time === currentFrame?.candles.at(-1)?.time,
      stamp: dateStamp,
      rangeLabel: (from, to) =>
        dateOnly
          ? tradingDates.formatRange(from * 1000, to * 1000)
          : rangeFormatter.formatRange(from * 1000, to * 1000),
      timezone: zone,
      frozen: Boolean(id),
      daily: dailyInstrument(),
      pipSize: forexPipSize(currentInstrument()),
      schedule: interval === 1440 ? candleSchedule(currentInstrument()) : undefined,
      comparison:
        rows[0]?.time === currentFrame?.visibleRange?.from &&
        rows.at(-1)?.time === currentFrame?.visibleRange?.to
          ? currentFrame?.comparison
          : undefined,
    };
    if (!forAnswer) return context;
    const params =
      currentFrame && rows.length && plotted.length ? viewParams() : null;
    const measurement = ruler.value(rows);
    if (params) params.set("from", rows[0].time);
    if (params && anchorTime != null) {
      params.set("to", String(anchorTime));
      if (!measurement) params.delete("measure");
    }
    const firstIndex = rows.length && currentFrame?.candles ? lowerBound(currentFrame.candles, rows[0].time) : 0;
    const active = {
      ...context,
      chartType,
      shapeLead: firstIndex ? currentFrame.candles.slice(Math.max(0, firstIndex - candleContextBars), firstIndex) : [],
      measurement,
      currency: currentFrame?.priceCurrency || instrument().currency,
      symbol,
      interval,
      zone: zones[zone],
      instant: (t) => timeFormatter.format(t * 1000),
      stamp: dateStamp,
      local: [...overlays].flatMap((study) =>
        linesFor(study).map((key) => ({
          key,
          label: studyLabel(study) + " " + key.slice(study.length),
        })),
      ),
      remote: remoteStudies,
      async capture() {
        if (!params) throw new Error("Choose candles to save a view.");
        return saveView(params, id);
      },
    };
    return active;
  },
  onDrawingChange(visible, drawing) {
    $("hideAnnotation").hidden = !visible;
    if (drawing?.annotation === "break-scan" && visible && frame?.candles && plotted.length && drawing.levels?.[0]?.from < plotted[0].time) {
      const candles = frame.candles;
      const from = lowerBound(candles, drawing.levels[0].from);
      const to = lowerBound(candles, plotted.at(-1).time);
      if (candles[from]?.time === drawing.levels[0].from && candles[to] && to >= from)
        chart.setViewport({ from: candles[from].time, to: candles[to].time, follow: false });
    }
  },
  onNote: noteReading,
  onViewChart() {
    if (!dock.inSheet()) return;
    dock.open(null, { focus: false, persist: false });
    const time = drawnCallout?.time ?? drawnRange?.[0]?.time ?? drawnFormation?.to;
    if (Number.isFinite(time) && !plotted.some(bar => bar.time === time)) {
      const history = frame?.candles || [];
      const index = lowerBound(history, time);
      if (history[index]?.time === time) {
        const right = Math.min(history.length - 1, index + Math.floor(visibleCount / 2));
        chart.setViewport({ to: history[right].time, bars: visibleCount, follow: false });
      }
    }
    $("backToAnalysis").hidden = false;
    canvas.scrollIntoView({ block: "center" });
    canvas.focus({ preventScroll: true });
  },
  onPickCandle() {
    if (!plotted.length) return;
    if (dock.inSheet() || canvas.clientWidth < 420) dock.open(null, { focus: false, persist: false });
    if (ruler.active()) ruler.clear();
    chart.clearSelection();
    pickingForAnalyst = true;
    $("pickNotice").hidden = false;
    canvas.scrollIntoView({ block: "nearest" });
    canvas.focus({ preventScroll: true });
  },
  onClearCandle() {
    chart.clearSelection();
    finishCandlePick(false);
  },
  onCallout(callout) {
    drawnCallout = callout;
    invalidate();
  },
  onFormation(p) {
    drawnFormation = p;
    invalidate();
  },
  onRange(points) {
    drawnRange = points;
    invalidate();
  },
  onTool(tool) {
    const button = $(tool === "measure" ? "measure" : "indicatorBtn");
    if (!button.disabled) {
      if (dock.inSheet()) dock.open(null, { focus: false, persist: false });
      button.scrollIntoView({ block: "nearest" });
      button.click();
    }
  },
  close: () => dock.open(null),
});
dock = mountChartDock({
  onChange(name) {
    if (name) $("backToAnalysis").hidden = true;
    if (name === "analyst") analyst.refreshContext();
    invalidate();
  },
});
$("hideAnnotation").onclick = () => {
  analyst.clearDrawing();
  canvas.focus({ preventScroll: true });
};
const preferences = flyout($("chartPreferences"));
$("chartSettings").onclick = () => {
  if (preferences.active()) return preferences.close(true);
  preferences.open($("chartSettings"));
  selectTrigger($("zone")).focus({ preventScroll: true });
};
$("closePreferences").onclick = () => preferences.close(true);
$("backToAnalysis").onclick = () => dock.open("analyst", { persist: false });
$("help").onclick = () => {
  preferences.close(true);
  modal(
    "Chart shortcuts",
    "<p>Drag or scroll on the right price axis to stretch or compress candles. Drag the plot up or down to move prices. Double-click the price axis or choose Fit price to restore automatic scaling.</p><p>Drag the plot sideways to explore history. Scroll over the candles to change the time window. On touchscreens, pinch vertically for price or horizontally for time.</p><p>With the chart focused, use Left and Right to inspect candles, Shift with Left or Right to pan, and + or − to zoom time. Up and Down move the price view. Shift with Up or Down changes candle height. Press 0 to fit prices, Home to follow the latest candle, or M to measure a move.</p>",
  );
};
async function capture() {
  if (!frame || !plotted.length) {
    modal(saveViewTitle, "<p>Wait for the market chart to load, then try again.</p>");
    return;
  }
  try {
    const priceRange = chart.getPriceRange();
    const snap = await saveView(viewParams(), frozenId);
    const c = snap.chart;
    const link = new URL("/", location.origin);
    link.searchParams.set("snapshot", snap.id);
    if (priceRange) link.searchParams.set("priceRange", [priceRange.low, priceRange.high].join(","));
    const human = link.href;
    modal(
      saveViewTitle,
      "<p>" +
        esc(c.symbol) +
        " · " +
        intervalLabel(c.intervalMinutes) +
        '</p><p>' + esc(chartViewRange(c.visibleRange, c.intervalMinutes, c.displayZone)) +
        '</p><p>' + (hostedView ? "Reopen this view in the same browser while your workspace is active." :
          "Open this view again with the same dates and indicators. The link works on this Mac while the view is saved.") +
        '</p><div class="actions"><button class="primary" id="copy">Copy chart link</button><a class="raised" href="' +
        esc(human) +
        '" target="_blank" rel="noopener">Open saved chart ↗</a></div>' +
        '<p><a href="/api/v1/snapshots/' +
        encodeURIComponent(snap.id) +
        '" target="_blank" rel="noopener">Saved chart JSON ↗</a> · <a href="/data.html?snapshot=' +
        encodeURIComponent(snap.id) + '#agent-api">Agent API</a></p>' +
        '<p id="shareStatus" class="subtle" role="status" hidden></p>',
    );
    $("copy").onclick = async () => {
      try {
        await navigator.clipboard.writeText(human);
        $("copy").textContent = "Copied";
      } catch {
        $("shareStatus").textContent = "Open the saved chart and copy the address from your browser.";
        $("shareStatus").hidden = false;
      }
    };
  } catch (e) {
    modal(
      saveViewTitle,
      "<p>" +
        esc(marketDataMessage(e, "This view could not be saved. Try again.")) +
        '</p><button class="raised" id="again">Capture latest view</button>',
    );
    $("again").onclick = capture;
  }
}
$("snapshot").onclick = $("agentNav").onclick = capture;
async function settings() {
  const config = await api("/api/v1/feed");
  managed = config.managed;
  const account = managed || config.hosted ? null : await api("/api/account");
  const planRow = account
    ? '<div class="kv"><span>Account plan</span><b>' +
      esc(account.plan.toUpperCase()) +
      " · " +
      esc(account.minuteLimit ?? "—") +
      " credits/min</b></div>"
    : "";
  modal(
    "Chart feed",
    (config.hosted ? '<p>Your workspace uses a server-managed Twelve Data connection. This browser can select one live instrument at a time.</p>' :
      '<p>Twelve Data supplies prices and chart history. A connection loads up to 5,000 bars (up to 1 REST credit) and subscribes to one symbol (1 WebSocket credit). Market hours and plan coverage affect updates.</p>') + '<div class="kv"><span>Instrument</span><b>' +
      esc(symbol) +
      "</b></div>" +
      planRow +
      '<div class="kv"><span>Provider session</span><b>' +
      esc(
        config.provider
          ? config.provider.symbol + " · " + config.provider.state
          : "Disconnected",
      ) +
      '</b></div><div class="actions"><button class="primary" id="connect">' +
      (managed ? "View configured feed" : "Connect " + symbol) +
      '</button></div><p id="feedMessage" role="status"></p>' +
      (!managed && !config.hosted
        ? '<p><a href="/data.html#connection">Manage data connection</a></p>'
        : ""),
  );
  if (managed && !config.provider) $("connect").disabled = true;
  $("connect").onclick = () => {
    if (managed) symbol = config.provider.symbol;
    $("drawer").close();
    start();
  };
}
$("feedBtn").onclick = () => {
  preferences.close(true);
  settings().catch((error) => modal("Chart feed", "<p>" + esc(marketDataMessage(error, "Connection details are unavailable. Try again.")) + "</p>"));
};
window.addEventListener("pagehide", (e) => {
  if (e.persisted) return;
  leaving = true;
  generation++;
  cancelIntervalLoad();
  events?.close();
  clearTimeout(publishTimer);
  sessionPopup.destroy();
  chart.destroy();
});
themeButton();
controls();
function warmIndicators() {
  if (!$("indicatorBtn").disabled) void preloadLibrary().catch(() => {});
}
$("indicatorBtn").addEventListener("pointerenter", warmIndicators, { once: true });
$("indicatorBtn").addEventListener("focus", warmIndicators, { once: true });
document.fonts.ready.then(() => invalidate());
async function openSavedChart(requestedParams) {
  const current = generation;
  const requested = requestedParams.get("snapshot");
  chartNotice("Loading saved chart…");
  try {
    const saved = await api("/api/v1/snapshots/" + encodeURIComponent(requested), undefined, AbortSignal.timeout(15_000));
    if (current !== generation) return;
    if (!Array.isArray(saved?.candles) || !Array.isArray(saved.indicators))
      throw Error("Invalid saved chart response.");
    frame = saved;
    frozenId = requested;
    chartType = frame.chartType || "candles";
    chartStyleControl();
    $("chartType").disabled = true;
    timeMode = frame.timeMode || "ordinal";
    $("timeMode").value = timeMode;
    $("timeMode").disabled = true;
    syncSelects($("timeMode"));
    setZone(frame.displayZone || zone);
    if (frame.displayCandles)
      frame.candles = frame.candles.map((b, i) => {
        const ha = frame.displayCandles[i];
        return {
          ...b,
          haOpen: ha.open,
          haHigh: ha.high,
          haLow: ha.low,
          haClose: ha.close,
        };
      });
    ruler.restore(frame.measurement);
    $("measure").disabled = true;
    $("measureRead").querySelector("button").hidden = true;
    remoteStudies = frame.providerStudies || [];
    const reading = requestedParams.get("reading");
    const specifiedAnchor = requestedParams.get("anchor");
    const anchor = specifiedAnchor === null ? null : Number(specifiedAnchor);
    const validAnchor =
      anchor === null ||
      (Number.isSafeInteger(anchor) && anchor === frame.candles.at(-1)?.time);
    drawnFormation = reading ? null : frame.formation;
    if (validAnchor && (reading || anchor !== null || frame.comparison))
      pendingDrawing = {
        reading,
        anchor,
        date: requestedParams.get("date"),
        note: requestedParams.get("note"),
        scan: requestedParams.get("scan"),
      };
    symbol = frame.symbol;
    if (!instruments.some((x) => x.id === symbol))
      instruments.push({
        id: symbol,
        ticker: frame.instrument?.symbol || symbol,
        name: frame.name,
        type: frame.instrument?.type,
      });
    interval = frame.intervalMinutes;
    source = frame.source;
    analyst.rebindChart({symbol});
    overlays = new Set(frame.indicators);
    visibleCount = frame.candles.length;
    chart.setSeries({ key: symbol, timeMode, intervalSeconds: interval * 60 });
    const bounds = requestedParams.get("priceRange")?.split(",");
    if (bounds?.length === 2 && bounds.every(v => v.trim())) {
      const range = { low: Number(bounds[0]), high: Number(bounds[1]) };
      if (isPriceRange(range)) {
        savedPriceRange = range;
        chart.setPriceRange(range);
      }
    }
    chart.setOptions({ style: chartType });
    chart.setHistory(frame.candles, {
      revision: frame.revision,
      resetRevision: true,
    });
    chart.setViewport({ bars: visibleCount, follow: true });
    controls();
    $("feedBtn").querySelector("span").textContent = "Frozen view";
    chartNotice("");
    invalidate();
  } catch (error) {
    if (current !== generation) return;
    $("streamState").textContent = "Saved chart unavailable";
    const expired = error.status === 404;
    chartNotice(expired ? "This saved chart has expired." : marketDataMessage(error, "The saved chart could not be loaded."),
      expired ? undefined : () => openSavedChart(requestedParams),
      () => start({ useConfiguredInstrument: true }));
  }
}
const requestedParams = new URLSearchParams(location.search);
if (requestedParams.has("snapshot")) void openSavedChart(requestedParams);
else start({ useConfiguredInstrument: true });
