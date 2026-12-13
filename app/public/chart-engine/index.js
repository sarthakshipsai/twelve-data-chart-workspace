import { createChartCore } from "./core.js";
import { chartFrame, panPriceRange, zoomPriceRange } from "./scale.js";
import { lowerBound } from "./series.js";
import { bindChartInput } from "./input.js";
import { chartColors, plotLayout, renderChart } from "./renderer.js";

export { createChartCore } from "./core.js";

let priceFormat, clockFormat, dateFormat;
const activeCanvases = new WeakSet();
const defaults = {
  style: "candles",
  font: "11px system-ui, sans-serif",
  formatPrice(price) {
    priceFormat ??= new Intl.NumberFormat("en", { maximumSignificantDigits: 8 });
    return priceFormat.format(price);
  },
  formatTime(time, frame) {
    if (frame.to - frame.from >= 86400)
      return new Date(time * 1000).toISOString().slice(0, 10);
    clockFormat ??= new Intl.DateTimeFormat("en-GB", {
      timeZone: "UTC",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    return clockFormat.format(time * 1000);
  },
  formatInspectTime(time) {
    dateFormat ??= new Intl.DateTimeFormat("en-GB", {
      timeZone: "UTC",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    return dateFormat.format(time * 1000) + " UTC";
  },
  emptyText: "Waiting for candles",
  label:
    "Market chart. Left and Right inspect candles. Shift with Left or Right pans time. Plus and minus zoom time. Up and Down pan price, Shift with Up or Down scales it, and zero fits prices. Enter pins a candle. Home returns to latest.",
  showLastPrice: true,
  showReadout: true,
};

function mountChart(host, options) {
  const document = host?.ownerDocument;
  if (!document?.defaultView)
    throw new TypeError("Choose a chart host element.");
  const existing =
    host.localName === "canvas" && typeof host.getContext === "function";
  const canvas = existing ? host : document.createElement("canvas");
  if (activeCanvases.has(canvas))
    throw new Error("This canvas already belongs to a chart.");
  const attributes = ["width", "height", "tabindex", "aria-label"];
  const original = attributes.map((name) => [name, canvas.getAttribute(name)]);
  const originalStyle = Object.fromEntries(
    ["width", "height", "touchAction", "cursor"].map((key) => [
      key,
      canvas.style[key],
    ]),
  );
  let layer, status;
  if (!existing) {
    layer = document.createElement("div");
    layer.style.cssText =
      "position:relative;display:block;width:100%;height:100%;";
    if (!host.clientHeight && host.getClientRects().length)
      layer.style.minHeight = "200px";
    canvas.style.cssText =
      "display:block;width:100%;height:100%;position:absolute;inset:0;";
    status = document.createElement("output");
    status.setAttribute("aria-live", "polite");
    status.style.cssText =
      "position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;";
    layer.append(canvas, status);
    host.append(layer);
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    layer?.remove();
    throw new Error("A Canvas 2D context is required.");
  }
  activeCanvases.add(canvas);
  if (!canvas.hasAttribute("tabindex")) canvas.tabIndex = 0;
  if (!canvas.hasAttribute("aria-label"))
    canvas.setAttribute("aria-label", options.label);
  canvas.style.touchAction = "none";
  canvas.style.cursor = "crosshair";
  const size = (width, height) => {
    if (layer) {
      layer.style.width = width == null ? "100%" : width + "px";
      layer.style.height = height == null ? "100%" : height + "px";
      return;
    }
    canvas.style.width = width == null ? originalStyle.width : width + "px";
    canvas.style.height = height == null ? originalStyle.height : height + "px";
  };
  return {
    canvas,
    ctx,
    status,
    size,
    retainLayout(width, height) {
      if (!existing) return;
      if (canvas.clientWidth !== width) canvas.style.width = width + "px";
      if (canvas.clientHeight !== height) canvas.style.height = height + "px";
    },
    remove() {
      activeCanvases.delete(canvas);
      if (layer) {
        canvas.width = canvas.height = 0;
        layer.remove();
      } else {
        Object.assign(canvas.style, originalStyle);
        for (const [name, value] of original) {
          if (value == null) canvas.removeAttribute(name);
          else canvas.setAttribute(name, value);
        }
      }
    },
  };
}

function heikinRows(rows) {
  let prior;
  return rows.map((bar) => {
    const close = (bar.open + bar.high + bar.low + bar.close) / 4;
    const open = prior
      ? (prior.open + prior.close) / 2
      : (bar.open + bar.close) / 2;
    prior = {
      time: bar.time,
      open,
      close,
      high: Math.max(bar.high, open, close),
      low: Math.min(bar.low, open, close),
    };
    return prior;
  });
}

function hitAt(frame, index, y, pinned = false) {
  const bar = frame?.bars[index];
  if (!bar) return null;
  const py = y ?? frame.yForPrice(bar.close);
  return Object.freeze({
    bar,
    index,
    x: frame.xAt(index),
    y: py,
    price: y == null ? bar.close : frame.priceAt(py),
    pinned,
  });
}

function pointerHit(frame, point) {
  return frame &&
    point &&
    point.y >= frame.top &&
    point.y <= frame.top + frame.height
    ? hitAt(frame, frame.indexAt(point.x), point.y)
    : null;
}

function observeSize(canvas, invalidate) {
  const view = canvas.ownerDocument.defaultView;
  const observer = view.ResizeObserver
    ? new view.ResizeObserver(invalidate)
    : null;
  observer?.observe(canvas);
  view.addEventListener("resize", invalidate);
  let dpr;
  function watchDpr() {
    dpr?.removeEventListener("change", watchDpr);
    dpr = view.matchMedia?.(
      "(resolution: " + (view.devicePixelRatio || 1) + "dppx)",
    );
    dpr?.addEventListener("change", watchDpr);
    invalidate();
  }
  watchDpr();
  return () => {
    observer?.disconnect();
    view.removeEventListener("resize", invalidate);
    dpr?.removeEventListener("change", watchDpr);
  };
}

export function createChart(host, settings = {}) {
  const core = createChartCore(settings);
  let options = {
    ...defaults,
    ...settings,
    theme: { ...chartColors, ...settings.theme },
  };
  let mount = mountChart(host, options);
  let { canvas, ctx, status } = mount;
  let view = canvas.ownerDocument.defaultView;
  let destroyed = false,
    raf = null,
    frame = null,
    viewportKey = "",
    previousHit;
  let heikin = [],
    pinTime = null,
    keyboardTime = null,
    pointer = null;
  let explicitRatio;

  function invalidate() {
    if (!destroyed && raf == null) raf = view.requestAnimationFrame(draw);
  }
  function clearSelection() {
    if (destroyed || (pinTime == null && keyboardTime == null && !pointer))
      return false;
    pinTime = keyboardTime = pointer = null;
    if (status) status.textContent = "";
    invalidate();
    return true;
  }
  function inspect() {
    const t = pinTime ?? keyboardTime;
    if (frame?.bars.length && t != null) {
      const index = lowerBound(frame.bars, t);
      if (frame.bars[index]?.time === t)
        return hitAt(frame, index, null, pinTime != null);
    }
    return pinTime == null ? pointerHit(frame, pointer) : null;
  }
  function announce(hit) {
    if (!status || !options.showReadout) return;
    const b = hit?.bar;
    status.textContent = b
      ? [
          options.formatInspectTime(b.time),
          "Open " + options.formatPrice(b.open),
          "High " + options.formatPrice(b.high),
          "Low " + options.formatPrice(b.low),
          "Close " + options.formatPrice(b.close),
        ].join(". ")
      : "";
  }
  function draw() {
    raf = null;
    if (destroyed) return;
    const width = canvas.clientWidth,
      height = canvas.clientHeight;
    if (width < 28 || height < 26) {
      frame = null;
      return;
    }
    const ratio = Math.min(
      4,
      explicitRatio ?? (view.devicePixelRatio || 1),
      Math.sqrt(16000000 / (width * height)),
    );
    const pixelsWide = Math.max(1, Math.round(width * ratio)),
      pixelsHigh = Math.max(1, Math.round(height * ratio));
    if (canvas.width !== pixelsWide || canvas.height !== pixelsHigh) {
      canvas.width = pixelsWide;
      canvas.height = pixelsHigh;
      mount.retainLayout(width, height);
    }
    ctx.setTransform(pixelsWide / width, 0, 0, pixelsHigh / height, 0, 0);
    const viewport = core.getViewport();
    const bars = core.getVisibleBars();
    let displayed = options.getDisplayBars?.(bars);
    if (options.style === "heikin" && !displayed?.length && bars.length) {
      if (!heikin.length) heikin = heikinRows(core.getBars());
      displayed = heikin.slice(viewport.startIndex, viewport.endIndex);
    }
    const priceValues = [...(options.getPriceValues?.(bars) ?? [])];
    if (displayed?.length === bars.length)
      for (const bar of displayed) priceValues.push(bar.high, bar.low);

    frame = bars.length
      ? chartFrame(Object.freeze(bars), {
          ...plotLayout(width, height, options),
          timeMode: viewport.timeMode,
          intervalSeconds: viewport.intervalSeconds,
          priceValues,
          padding: options.pricePadding,
          priceRange: core.getPriceRange(),
        })
      : null;
    if (frame) {
      Object.freeze(frame.domain);
      Object.freeze(frame);
    }
    const hit = inspect();
    if (
      hit?.bar !== previousHit?.bar ||
      hit?.index !== previousHit?.index ||
      hit?.pinned !== previousHit?.pinned ||
      hit?.price !== previousHit?.price ||
      hit?.x !== previousHit?.x ||
      hit?.y !== previousHit?.y
    ) {
      previousHit = hit;
      options.onInspect?.(hit);
    }
    if (destroyed) return;
    renderChart(ctx, frame, { width, height }, options, hit, displayed);
    const key = JSON.stringify(viewport);
    if (key !== viewportKey) {
      viewportKey = key;
      options.onViewport?.(viewport);
    }
    if (!destroyed) options.onRender?.(frame);
  }
  function change(method, args, affectsData = false) {
    if (destroyed) return false;
    const changed = core[method](...args);
    if (changed) {
      if (affectsData) {
        heikin = [];
        if (pinTime != null || keyboardTime != null) {
          const bars = core.getBars(),
            t = pinTime ?? keyboardTime;
          if (bars[lowerBound(bars, t)]?.time !== t) clearSelection();
        }
      }
      invalidate();
    }
    return changed;
  }
  const pan = (delta) => change("pan", [delta]);
  const zoom = (factor, anchor, anchorTime) =>
    change("zoom", [factor, anchor, anchorTime]);
  const setPriceRange = (range) => change("setPriceRange", [range]);
  function adjustPrice(transform, ...args) {
    if (!frame) return false;
    const next = transform(core.getPriceRange() ?? frame.domain, ...args);
    return next ? setPriceRange(next) : false;
  }
  function latest() {
    clearSelection();
    return change("latest", []);
  }
  function step(offset) {
    if (!frame) return;
    const viewport = core.getViewport();
    const rows = core.getVisibleBars();
    if (!rows.length) return;
    const t =
      pinTime ??
      keyboardTime ??
      pointerHit(frame, pointer)?.bar.time ??
      viewport.to;
    const current =
      viewport.startIndex + Math.min(rows.length - 1, lowerBound(rows, t));
    const index = Math.max(0, Math.min(viewport.total - 1, current + offset));
    const currentIndex = index - viewport.startIndex;
    const bar = rows[currentIndex] || core.getBars()[index];
    if (!bar) return;
    if (currentIndex < 0 || currentIndex >= frame.bars.length) pan(offset);
    pointer = pinTime = null;
    keyboardTime = bar.time;
    announce({ bar });
    invalidate();
  }
  function pick(point) {
    const hit = point
      ? pointerHit(frame, point)
      : inspect() || hitAt(frame, (frame?.bars.length ?? 0) - 1);
    if (!hit || options.onSelect?.(hit) === false) return;
    pinTime = pinTime === hit.bar.time ? null : hit.bar.time;
    keyboardTime = point ? null : hit.bar.time;
    pointer = point ?? null;
    if (!point) announce(hit);
    invalidate();
  }

  let removeInput = bindChartInput(canvas, {
    frame: () => frame,
    move(next) {
      pointer = next;
      keyboardTime = null;
      invalidate();
    },
    exit() {
      if (pointer) {
        pointer = null;
        invalidate();
      }
    },
    select: pick,
    pan,
    zoom,
    zoomPrice: (factor, anchor) => adjustPrice(zoomPriceRange, factor, anchor),
    panPrice: (fraction) => adjustPrice(panPriceRange, fraction),
    fitPrice: () => setPriceRange(null),
    manualPrice: () => core.getPriceRange() !== null,
    step,
    clear: clearSelection,
    latest,
    panBetween: (from, to, anchorTime) =>
      change("panBetween", [from, to, anchorTime]),
  });
  let removeObserver = observeSize(canvas, invalidate);

  return Object.freeze({
    setSeries(config) {
      if (destroyed) return false;
      const before = core.getViewport();
      const changed = change("setSeries", [config], true);
      if (changed) {
        const after = core.getViewport();
        if (
          before.key !== after.key ||
          before.intervalSeconds !== after.intervalSeconds ||
          !after.total
        )
          clearSelection();
      }
      return changed;
    },
    setHistory: (rows, config) => change("setHistory", [rows, config], true),
    updateBars: (rows, config) => change("updateBars", [rows, config], true),
    pushTick: (tick) => change("pushTick", [tick], true),
    setViewport: (config) => change("setViewport", [config]),
    getViewport: () => (destroyed ? null : core.getViewport()),
    getPriceRange: () => destroyed ? null : core.getPriceRange(),
    setPriceRange,
    getFrame: () => frame,
    getVisibleBars: () => (destroyed ? [] : core.getVisibleBars()),
    getBars: () => (destroyed ? [] : core.getBars()),
    pan,
    zoom,
    latest,
    clearSelection,
    invalidate,
    resize(width, height, pixelRatio) {
      if (destroyed) return;
      if (
        [width, height, pixelRatio].some(
          (v) => v != null && (!Number.isFinite(v) || v <= 0),
        )
      )
        throw new RangeError(
          "Chart dimensions and pixel ratio must be positive.",
        );
      explicitRatio = pixelRatio;
      mount.size(width, height);
      invalidate();
    },
    setOptions(partial) {
      if (destroyed) return;
      const { theme, ...rest } = partial;
      options = { ...options, ...rest, theme: { ...options.theme, ...theme } };
      if (Object.hasOwn(partial, "label"))
        canvas.setAttribute("aria-label", options.label);
      invalidate();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (raf != null) view.cancelAnimationFrame(raf);
      raf = null;
      removeInput();
      removeObserver();
      mount.remove();
      removeInput =
        removeObserver =
        mount =
        canvas =
        ctx =
        status =
        view =
          null;
      core.setHistory([]);
      frame = pointer = previousHit = null;
      pinTime = keyboardTime = null;
      heikin = [];
      options = defaults;
    },
  });
}
