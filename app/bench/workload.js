import { createChart } from "/chart-engine/index.js";

const hosts = [...document.querySelectorAll(".chart")];
const historyLength = 5000;
const visible = 300;
const minute = 60;
const start = 1741435200;
const assert = (condition, detail) => {
  if (!condition) throw new Error(detail);
};

function candle(index, series) {
  const basis = series ? 240 : 100;
  const trend = index * .016;
  const open = basis + trend + 7 * Math.sin((index + series * 13) / 16);
  const close = basis + trend + 6 * Math.sin((index + series * 13) / 15);
  return { time: start + index * minute + Math.floor(index / 411) * minute,
    open, high: Math.max(open, close) + 1.2, low: Math.min(open, close) - .8,
    close, complete: true };
}
const data = hosts.map((_, series) => Array.from({ length: historyLength }, (_, i) => candle(i, series)));
const nextOpen = data[0].at(-1).time + minute;

const nativeRaf = window.requestAnimationFrame.bind(window);
const nextFrame = () => new Promise(resolve => nativeRaf(resolve));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let draws = 0, pending = null, timings = null;
window.requestAnimationFrame = callback => nativeRaf(timestamp => {
  const before = draws, startTime = performance.now();
  try { callback(timestamp); }
  finally {
    if (draws !== before) timings?.push(performance.now() - startTime);
  }
});

function mountPair() {
  return hosts.map((host, id) => createChart(host, {
    key: "Fixture " + id, visibleBars: visible, timeMode: id ? "elapsed" : "ordinal",
    theme: id ? { background: "#f7f9ff", grid: "#e4e8ef", text: "#253551" } : undefined,
    onRender(frame) {
      draws++;
      if (frame && pending && !pending.renders.has(id))
        pending.renders.set(id, performance.now() - pending.end);
    },
  }));
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const round = value => Number(value.toFixed(3));
  const q = fraction => round(sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)]);
  return sorted.length ? { samples: sorted.length, p50: q(.5), p95: q(.95), max: round(sorted.at(-1)) } : { samples: 0 };
}

async function measureBatches(count, apply, spacing = 0) {
  const applyMs = [], renderMs = [], afterRenderOpportunityMs = [], drawMs = [];
  const phaseStart = performance.now();
  timings = drawMs;
  for (let i = 0; i < count; i++) {
    if (spacing) await delay(Math.max(0, phaseStart + spacing * i - performance.now()));
    const startTime = performance.now();
    apply(i);
    const end = performance.now();
    applyMs.push(end - startTime);
    pending = { end, renders: new Map() };
    await nextFrame();
    await nextFrame();
    assert(pending.renders.size === 2, "Both charts must render after each batch.");
    renderMs.push(Math.max(...pending.renders.values()));
    afterRenderOpportunityMs.push(performance.now() - end);
    pending = null;
  }
  timings = null;
  return {
    applyBothMs: stats(applyMs), drawCallbackPerChartMs: stats(drawMs),
    updateEndToBothRenderCallbacksMs: stats(renderMs),
    updateEndToFollowingRafMs: stats(afterRenderOpportunityMs),
  };
}

async function measureInteractions(pair) {
  const intervals = [], drawMs = [], timing = [];
  timings = drawMs;
  // Count actual browser frame scheduling with useful input every iteration.
  let previous = await nextFrame();
  for (let i = 0; i < 90; i++) {
    const started = performance.now();
    for (const chart of pair) {
      chart.pan(i % 30 < 15 ? -3 : 3);
      if (i % 3 === 0) chart.zoom(i % 6 === 0 ? .8 : 1.25, .36);
    }
    const target = hosts[i % hosts.length].querySelector("canvas");
    const rect = target.getBoundingClientRect();
    target.dispatchEvent(new PointerEvent("pointermove", {
      pointerType: "mouse", clientX: rect.left + rect.width * (.2 + i % 10 / 30),
      clientY: rect.top + rect.height * .6,
    }));
    timing.push(performance.now() - started);
    const next = await nextFrame();
    intervals.push(next - previous);
    previous = next;
  }
  timings = null;
  return { rAFIntervalMs: stats(intervals), interactionSubmissionMs: stats(timing),
    drawCallbackPerChartMs: stats(drawMs), intervalsAbove25ms: intervals.filter(ms => ms > 25).length };
}

async function verifyViewport(pair) {
  const [ordinal, elapsed] = pair;
  ordinal.pan(-35);
  const pinned = ordinal.getViewport();
  const tail = ordinal.getBars().at(-1);
  ordinal.pushTick({ time: tail.time + minute, price: tail.close + 1, id: "viewport-check" });
  await nextFrame();
  const after = ordinal.getViewport();
  assert(pinned.from === after.from && pinned.to === after.to && !after.follow,
    "Appending a live candle must preserve the historical viewport.");

  elapsed.setViewport({ from: data[1][4000].time, to: data[1][4250].time });
  await nextFrame();
  const frame = elapsed.getFrame();
  const gap = frame.bars.findIndex((bar, i) => i > 0 && bar.time - frame.bars[i - 1].time > minute);
  assert(gap > 0 && frame.indexAt((frame.xAt(gap - 1) + frame.xAt(gap)) / 2) === -1,
    "The crosshair must leave missing intervals empty in elapsed mode.");
  return { historyPinnedDuringAppend: true, crosshairSkipsMissingIntervals: true };
}

window.runChartBenchmark = async () => {
  async function loadPair(pair) {
    return measureBatches(1, () => pair.forEach((chart, i) => chart.setHistory(data[i], { revision: 1 })));
  }
  const cold = mountPair();
  const coldLoad = await loadPair(cold);
  cold.forEach(chart => chart.destroy());
  const pair = mountPair();
  const warmLoad = await loadPair(pair);
  assert(pair.every(chart => chart.getViewport().total === historyLength), "Both histories must load.");
  const beforeWidth = hosts[0].getBoundingClientRect().width;
  const operationsPerBurst = 16;
  const beats = 12, batches = 90;
  const steady = await measureBatches(beats, i => pair.forEach((chart, series) =>
    chart.pushTick({ time: nextOpen + i, price: 190 + 120 * series + .23 * i, id: i })), 1000);
  assert(pair[0].getBars().at(-1).close !== pair[1].getBars().at(-1).close, "Independent price series must not mix.");

  const burst = await measureBatches(batches, i => {
    for (let n = 0; n < operationsPerBurst; n++) {
      const trail = i * operationsPerBurst + n;
      const barIndex = historyLength + Math.floor(trail / 64);
      pair.forEach((chart, j) => {
        const seed = candle(barIndex, j);
        const close = seed.close + n / 300;
        chart.updateBars([{ ...seed, time: nextOpen + (barIndex - historyLength) * minute,
          close, complete: false }], { revision: 2 + trail });
      });
    }
  });
  assert(pair.every(chart => chart.getViewport().total === historyLength), "Retention must remain bounded.");
  const interaction = await measureInteractions(pair);
  const resize = await measureBatches(6, i => pair.forEach(chart => {
    chart.resize(i % 2 ? undefined : 490, i % 2 ? undefined : 260);
  }));
  assert(hosts[0].getBoundingClientRect().width === beforeWidth, "Returning to responsive sizing must retain layout.");
  const viewport = await verifyViewport(pair);
  pair.forEach(chart => chart.destroy());

  return { historyPerChart: historyLength, initialVisiblePerChart: visible, coldLoad, warmLoad,
    steady: { ticksPerChart: beats, cadenceMs: 1000, ...steady },
    burst: { batches, revisionsPerChartPerBatch: operationsPerBurst, ...burst },
    interaction, resize, viewport };
};

let mobileRun;
window.startChartMobileCheck = async () => {
  const pair = mountPair();
  pair.forEach((chart, i) => chart.setHistory(data[i]));
  await nextFrame();
  const rect = hosts.map(host => host.querySelector("canvas").getBoundingClientRect());
  assert(rect[1].top >= rect[0].bottom, "Compact embeds must stack without overlap.");
  assert(rect.every(box => box.right <= innerWidth && box.width > 0), "Compact embeds must fit the viewport.");
  const view = pair[0].getViewport();
  pair[0].resize(310, 230, 2);
  await nextFrame();
  const canvas = hosts[0].querySelector("canvas");
  assert(canvas.width === 620 && canvas.height === 460, "Explicit resize must update device pixels.");
  assert(view.from === pair[0].getViewport().from && view.to === pair[0].getViewport().to, "Resize must preserve candle anchors.");
  mobileRun = { pair, bars: view.bars };
  return hosts.map(host => {
    const bounds = host.querySelector("canvas").getBoundingClientRect();
    return { x: Math.round(bounds.left + bounds.width * .4), y: Math.round(bounds.top + bounds.height * .4) };
  });
};

window.verifyOtherChartDidNotZoom = () => {
  assert(mobileRun.pair[1].getViewport().bars === mobileRun.bars, "Pinch must affect only the touched chart.");
};

window.finishChartMobileCheck = async () => {
  await nextFrame();
  const { pair, bars } = mobileRun;
  const visibleAfterPinch = pair.map(chart => chart.getViewport().bars);
  assert(visibleAfterPinch.every(count => count > 0 && count < bars), "Two-finger pinch must zoom each chart.");
  pair.forEach(chart => chart.destroy());
  mobileRun = null;
  return { stacked: true, fit: true, resizePreservedAnchors: true, resizedBackingStorePx: [620, 460],
    visibleBeforePinch: bars, visibleAfterPinch };
};

window.runChartLifecycle = async repeats => {
  // Retain disposed API objects until the end of the run to exercise inert methods.
  const disposed = [];
  let lateCallbacks = 0;
  for (let i = 0; i < repeats; i++) {
    let retired = false;
    const pair = hosts.map((host, j) => {
      const chart = createChart(host, { onRender() { if (retired) lateCallbacks++; } });
      chart.setHistory(data[j]);
      return chart;
    });
    if (i % 2 === 0) await nextFrame();
    retired = true;
    pair.forEach(chart => {
      chart.destroy();
      chart.destroy();
      disposed.push(chart);
    });
    window.dispatchEvent(new Event("resize"));
    await nextFrame();
  }
  for (const chart of disposed) {
    chart.invalidate();
    assert(!chart.updateBars([]) && chart.getBars().length === 0, "Destroyed handles must stay inert.");
  }
  await nextFrame();
  assert(lateCallbacks === 0, "A destroyed chart called onRender.");
  assert(hosts.every(host => host.childElementCount === 0), "Mounted nodes leaked after destroy.");
  return { pairs: repeats, destroyedCharts: disposed.length, lateCallbacks, remainingMountedNodes: 0 };
};
