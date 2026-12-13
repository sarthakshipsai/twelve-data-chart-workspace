import { createChart } from "./chart-engine/index.js";
import { intervalLabel, intervals, zones, tradingDates, feedLabels } from "./chart-tools.js";
import { deskSeries, validFeedBars } from "./desk-series.js";
import { marketDataMessage } from "./shared.js";

const frameTimeout = 15_000;

function validRevision(revision) {
  return Number.isSafeInteger(revision) && revision >= 0;
}

export function liveResearchSeries(chart, symbol, interval, history = []) {
  const series = deskSeries([], false);
  let rows = history, instrument;
  let streamId;
  let revision = -1;
  return {
    get rows() { return rows; },
    get showingReport() { return streamId === undefined; },
    get instrument() { return instrument; },
    frame(packet) {
      if (packet?.symbol !== symbol || packet.source !== "provider" || packet.intervalMinutes !== interval ||
          !validRevision(packet.revision) || typeof packet.streamId !== "string" || !packet.streamId ||
          !validFeedBars(packet.candles) || !packet.candles.length)
        throw new Error("The live feed returned unexpected candles.");
      if (packet.streamId === streamId && packet.revision < revision) return false;
      rows = series.history(packet.candles, packet.revision);
      chart.setHistory(rows, { revision: packet.revision, resetRevision: true });
      instrument = packet.instrument;
      streamId = packet.streamId;
      revision = packet.revision;
      return true;
    },
    update(packet) {
      if (streamId === undefined || packet?.streamId !== streamId ||
          !validRevision(packet.revision) || packet.revision <= revision) return false;
      const bars = packet.bars ?? (packet.bar ? [packet.bar] : []);
      if (!validFeedBars(bars) ||
          (packet.firstTime !== undefined && !Number.isSafeInteger(packet.firstTime)))
        throw new Error("The provider returned an invalid candle update.");
      const changed = series.apply(bars, packet.revision, packet.firstTime);
      if (!changed) return false;
      rows = changed.rows;
      if (changed.reset) chart.setHistory(changed.rows, { revision: packet.revision });
      else if (changed.changed.length) chart.updateBars(changed.changed, { revision: packet.revision });
      revision = packet.revision;
      return true;
    },
  };
}

async function fetchJson(url, run, post = false) {
  const response = await fetch(url, {
    signal: AbortSignal.any([run.signal, AbortSignal.timeout(30_000)]),
    ...(post ? { method: "POST" } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
  return data;
}

export function mountLiveResearchChart(host, { symbol, interval, zone, formatPrice, formatTime, formatHistoryTime, history, theme, onCandle }) {
  const doc = host.ownerDocument;
  const view = doc.defaultView;
  const wrapper = doc.createElement("section");
  wrapper.className = "researchLiveChart";
  wrapper.innerHTML = '<div class="researchLiveToolbar"><div><p class="researchLiveStatus" role="status"></p><p class="researchLiveQuote"></p></div><button type="button" class="raised researchLiveRetry" hidden>Retry live chart</button><button type="button" class="raised researchLiveSwitch" hidden></button></div><div class="researchLiveCanvas"></div>';
  host.append(wrapper);

  const status = wrapper.querySelector(".researchLiveStatus");
  const quote = wrapper.querySelector(".researchLiveQuote");
  const retry = wrapper.querySelector(".researchLiveRetry");
  const switchFeed = wrapper.querySelector(".researchLiveSwitch");
  const panel = wrapper.querySelector(".researchLiveCanvas");
  const timeZone = Object.hasOwn(zones, zone) ? zone : "Asia/Dubai";
  const stamp = new Intl.DateTimeFormat("en-GB", {
    timeZone, day: "numeric", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const price = formatPrice || new Intl.NumberFormat("en", { maximumSignificantDigits: 8 }).format;
  const time = formatTime || (interval >= 1440
    ? (value) => tradingDates.format(value * 1000)
    : (value) => stamp.format(value * 1000));
  const historyTime = formatHistoryTime || time;
  let inspected;
  const chart = createChart(panel, {
    key: symbol, intervalSeconds: interval * 60, visibleBars: 74, maxBars: 5000,
    emptyText: "Waiting for live candles", formatPrice: price, formatTime: time, formatInspectTime: historyTime,
    theme, showReadout: false,
    onInspect: hit => { inspected = hit; },
    // A corrected earlier candle can change a sequence while the inspected OHLC stays the same.
    onRender: () => onCandle?.(inspected, live.rows, live.showingReport, live.instrument),
    label: `${symbol} market chart. Arrow keys inspect candles, Shift and arrows pan, plus and minus zoom, Enter pins, and Home returns to latest.`,
  });
  const live = liveResearchSeries(chart, symbol, interval, history);
  let current;
  let destroyed = false;
  let displayed = false;
  if (history?.length) {
    chart.setHistory(history);
    quote.textContent = "Report history through " + historyTime(history.at(-1).time);
  }

  function show(message, { canRetry = false, canSwitch = false, waiting = false } = {}) {
    if (status.textContent !== message) status.textContent = message;
    retry.hidden = !canRetry;
    switchFeed.hidden = !canSwitch;
    status.classList.toggle("pendingFeedback", waiting);
  }

  function stop() {
    const previous = current;
    current = undefined;
    if (!previous) return;
    clearTimeout(previous.timer);
    previous.controller.abort();
    previous.events?.close();
  }

  function failed(run, message) {
    if (current !== run) return;
    stop();
    show(displayed ? message + " The last prices are still visible." : message, { canRetry: true });
  }

  function present(packet) {
    let state = feedLabels.get(packet.state) || "Live status unavailable";
    if (packet.state === "Streaming" && packet.quoteKind !== "tick")
      state = "Waiting for the first price…";
    show(state, { canRetry: ["Connection error", "Disconnected"].includes(packet.state) });
    if (Number.isFinite(packet.quoteTime) && Number.isFinite(packet.quotePrice)) {
      const label = packet.quoteKind === "tick" ? "Last live price" : "Last reported candle";
      const instant = packet.quoteTime * 1000;
      const when = packet.state === "Reported history" && packet.quoteKind === "bar"
        ? tradingDates.format(instant)
        : stamp.format(instant) + " " + zones[timeZone];
      quote.textContent = `${label} ${price(packet.quotePrice)} · ${when}`;
    } else quote.textContent = "";
  }

  function watchFrame(run) {
    clearTimeout(run.timer);
    run.timer = setTimeout(() => failed(run, "The live chart did not receive candles in time."), frameTimeout);
  }

  function subscribe(run, params) {
    show("Waiting for live candles…", { waiting:true });
    const events = new view.EventSource("/api/v1/stream?" + params);
    run.events = events;
    watchFrame(run);
    events.addEventListener("frame", (event) => {
      if (current !== run) return;
      let frame;
      try { frame = JSON.parse(event.data); } catch {
        failed(run, "The live feed returned an unreadable chart.");
        return;
      }
      try { if (!live.frame(frame)) return; } catch (error) {
        failed(run, error.message);
        return;
      }
      displayed = run.ready = true;
      clearTimeout(run.timer);
      present(frame);
      chart.invalidate();
    });
    events.addEventListener("update", (event) => {
      if (current !== run || !run.ready) return;
      let update;
      try { update = JSON.parse(event.data); } catch {
        failed(run, "The live feed returned an unreadable candle update.");
        return;
      }
      try { if (!live.update(update)) return; } catch (error) {
        failed(run, error.message);
        return;
      }
      present(update);
    });
    events.onerror = () => {
      if (current !== run) return;
      if (events.readyState === view.EventSource.CLOSED) {
        failed(run, "The live chart connection ended.");
        return;
      }
      if (run.ready) watchFrame(run);
      run.ready = false;
      show(displayed ? "Reconnecting. Showing the last received candles." : "Waiting for the chart connection…", { canRetry: true });
    };
  }

  async function start({ allowSwitch = false, reconnect = false } = {}) {
    if (destroyed) return;
    if (doc.activeElement === retry || doc.activeElement === switchFeed) panel.querySelector("canvas")?.focus();
    stop();
    const controller = new AbortController();
    const run = { controller, signal: controller.signal, ready: false };
    current = run;
    show("Checking the market feed…", { waiting:true });
    try {
      if (!Object.hasOwn(intervals, interval)) throw new Error("Choose a supported candle interval.");
      const feed = await fetchJson("/api/v1/feed", run);
      if (current !== run) return;
      let provider = feed.provider, initialIntervalError;
      const otherSymbol = provider && provider.symbol !== symbol;
      if (feed.managed && (!provider || otherSymbol)) {
        stop();
        show(provider ? `Live prices are available for ${provider.symbol} only.` : "Live prices are unavailable.");
        return;
      }
      if (otherSymbol && !allowSwitch) {
        stop();
        switchFeed.textContent = `Switch to ${symbol}`;
        show(`The workspace is showing live prices for ${provider.symbol}.`, { canSwitch: true });
        return;
      }
      const params = new URLSearchParams({ symbol, source: "provider", interval });
      if (!feed.managed && (!provider || otherSymbol || (reconnect && ["Disconnected", "Connection error"].includes(provider.state)))) {
        show(`Connecting ${symbol} to Twelve Data…`, { waiting:true });
        const opening = new URLSearchParams(params);
        opening.set("initialInterval", interval);
        ({ provider, initialIntervalError } = await fetchJson("/api/v1/connect?" + opening, run, true));
      }
      if (current !== run) return;
      if (provider?.state === "Reported history" && interval < 1440) {
        stop();
        show("This listing supplies daily or longer time frames.");
        return;
      }
      const ready = provider?.symbol === symbol && Array.isArray(provider.readyIntervals) && provider.readyIntervals.includes(interval);
      if (!ready && interval !== 1) {
        if (initialIntervalError?.interval === interval) throw initialIntervalError;
        show("Loading " + intervalLabel(interval) + " candles…", { waiting:true });
        await fetchJson("/api/v1/history?" + params, run);
      }
      if (current === run) subscribe(run, params);
    } catch (error) {
      failed(run, marketDataMessage(error, "Live prices could not be loaded."));
    }
  }

  retry.onclick = () => start({ reconnect: true });
  switchFeed.onclick = () => start({ allowSwitch: true });
  start();

  return {
    setTheme(theme) { chart.setOptions({ theme }); },
    clearSelection() { chart.clearSelection(); },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      stop();
      chart.destroy();
      wrapper.remove();
    },
  };
}
