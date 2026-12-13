import { amchartsCandles, d3Candles, highchartsStock } from "/reference-charts.js";
import { workload } from "/config.js";

const harnessStarted = performance.now();
const color = {
  bg: "#151a22",
  grid: "#303645",
  text: "#b9c3d6",
  up: "#46b7a2",
  down: "#eb6472",
};
const startTime = 1741435200;
const { candlesPerChart: points, visibleOnOpen } = workload;
const hosts = [...document.querySelectorAll(".chart")];
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const decimal = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
});
const label = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  hour12: false,
  hour: "numeric",
  minute: "numeric",
});
const formatTime = (timestamp) => label.format(timestamp * 1000);
let createChart;
function candle(index, series) {
  const basis = series ? 240 : 100;
  const trend = index * 0.016;
  const open = basis + trend + 7 * Math.sin((index + series * 13) / 16);
  const close = basis + trend + 6 * Math.sin((index + series * 13) / 15);
  return {
    time: startTime + index * 60,
    open,
    high: Math.max(open, close) + 1.2,
    low: Math.min(open, close) - 0.8,
    close,
  };
}
function uCandles(plot) {
  const [first, last] = plot.series[0].idxs;
  const { ctx, bbox, data } = plot;
  const bodyWidth = Math.max(
    1,
    Math.min(18, Math.round((bbox.width / (last - first + 1)) * 0.7)),
  );
  ctx.save();
  ctx.beginPath();
  ctx.rect(bbox.left, bbox.top, bbox.width, bbox.height);
  ctx.clip();
  for (let i = first; i <= last; i++) {
    const x = Math.round(plot.valToPos(data[0][i], "x", true)),
      o = plot.valToPos(data[1][i], "y", true),
      h = plot.valToPos(data[2][i], "y", true),
      l = plot.valToPos(data[3][i], "y", true),
      c = plot.valToPos(data[4][i], "y", true);
    ctx.fillStyle = data[1][i] <= data[4][i] ? color.up : color.down;
    ctx.fillRect(x - 1, Math.round(h), 2, Math.max(1, Math.round(l - h)));
    ctx.fillRect(
      x - bodyWidth / 2,
      Math.min(o, c),
      bodyWidth,
      Math.max(1, Math.abs(o - c)),
    );
  }
  ctx.restore();
}
function mount(name, host, initial, onDraw) {
  if (name === "highcharts") return highchartsStock(host, initial, color, formatTime, onDraw);
  if (name === "amcharts") return amchartsCandles(host, initial, color);
  if (name === "d3") return d3Candles(host, initial, color, formatTime, onDraw);
  const { width, height } = host.getBoundingClientRect();
  if (name === "local") {
    const chart = createChart(host, {
      visibleBars: visibleOnOpen,
      maxBars: points,
      showLastPrice: false,
      formatPrice: (n) => decimal.format(n),
      formatTime,
      theme: {
        background: color.bg,
        grid: color.grid,
        text: color.text,
        axis: color.text,
        up: color.up,
        down: color.down,
      },
    });
    return {
      load: () => chart.setHistory(initial, { revision: 1 }),
      update: (batch) => {
        for (const entry of batch)
          chart.updateBars([entry.bar], { revision: entry.rev });
      },
      view: (from, to) =>
        chart.setViewport({ from: initial[from].time, to: initial[to].time }),
      ready(from, to) {
        const view = chart.getViewport();
        return view.startIndex === from && view.endIndex === to + 1;
      },
      lastClose: () => chart.getBars().at(-1)?.close,
      close: () => chart.destroy(),
    };
  }
  if (name === "lwc") {
    const chart = LightweightCharts.createChart(host, {
      width,
      height,
      layout: {
        background: { type: "solid", color: color.bg },
        textColor: color.text,
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: color.grid },
        horzLines: { color: color.grid },
      },
      timeScale: {
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 0,
        fixLeftEdge: true,
        fixRightEdge: true,
      },
    });
    const candles = chart.addSeries(LightweightCharts.CandlestickSeries, {
      upColor: color.up,
      downColor: color.down,
      borderVisible: false,
      wickUpColor: color.up,
      wickDownColor: color.down,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    return {
      load: () => candles.setData(initial),
      update: (batch) => {
        for (const entry of batch) candles.update(entry.bar);
      },
      view: (from, to) =>
        chart
          .timeScale()
          .setVisibleLogicalRange({ from: from - 0.5, to: to + 0.5 }),
      ready(from, to) {
        const range = chart.timeScale().getVisibleLogicalRange();
        return range && Math.abs(range.from - from) <= 1 && Math.abs(range.to - to) <= 1;
      },
      lastClose: () => candles.dataByIndex(points - 1)?.close,
      close: () => chart.remove(),
    };
  }
  if (name === "uplot") {
    let data, chart;
    function load() {
      data = ["time", "open", "high", "low", "close"].map((key) =>
        initial.map((bar) => bar[key]),
      );
      chart = new uPlot(
        {
          width,
          height,
          padding: [8, 8, 0, 8],
          legend: { show: false },
          cursor: { points: { show: false } },
          hooks: { draw: [uCandles] },
          axes: [
            { stroke: color.text, grid: { stroke: color.grid } },
            { side: 1, stroke: color.text, grid: { stroke: color.grid } },
          ],
          series: [
            {},
            ...Array.from({ length: 4 }, () => ({
              paths: () => null,
              points: { show: false },
            })),
          ],
        },
        data,
        host,
      );
    }
    return {
      load,
      update: (batch) => {
        for (const { bar } of batch) {
          const i = data[0].length - 1;
          data[1][i] = bar.open;
          data[2][i] = bar.high;
          data[3][i] = bar.low;
          data[4][i] = bar.close;
        }
        chart.setData(data, false);
        chart.redraw(true, true);
      },
      view: (from, to) =>
        chart.setScale("x", {
          min: initial[from].time - 30,
          max: initial[to].time + 30,
        }),
      ready: (from, to) => chart.scales.x.min === initial[from].time - 30 && chart.scales.x.max === initial[to].time + 30,
      lastClose: () => chart.data[4].at(-1),
      close: () => chart.destroy(),
    };
  }
  if (name === "echarts") {
    const chart = echarts.init(host, null, {
      width,
      height,
      renderer: "canvas",
    });
    const row = (b) => [b.open, b.close, b.low, b.high];
    let data;
    return {
      load: () => {
        data = initial.map(row);
        chart.setOption({
          animation: false,
          backgroundColor: color.bg,
          grid: { left: 12, right: 65, top: 12, bottom: 28 },
          xAxis: {
            type: "category",
            boundaryGap: true,
            data: initial.map((b) => String(b.time)),
            axisLabel: {
              color: color.text,
              formatter: (v) => formatTime(Number(v)),
            },
            axisLine: { lineStyle: { color: color.grid } },
          },
          yAxis: {
            scale: true,
            position: "right",
            axisLabel: { color: color.text },
            splitLine: { lineStyle: { color: color.grid } },
          },
          dataZoom: [
            {
              type: "inside",
              startValue: points - visibleOnOpen,
              endValue: points - 1,
              filterMode: "filter",
            },
          ],
          series: [
            {
              id: "prices",
              type: "candlestick",
              data,
              itemStyle: {
                color: color.up,
                color0: color.down,
                borderColor: color.up,
                borderColor0: color.down,
              },
            },
          ],
        });
      },
      update: (batch) => {
        for (const { bar } of batch) data[data.length - 1] = row(bar);
        chart.setOption(
          { series: [{ id: "prices", data }] },
          { lazyUpdate: true },
        );
      },
      view: (from, to) =>
        chart.dispatchAction({
          type: "dataZoom",
          startValue: from,
          endValue: to,
        }),
      ready(from, to) {
        const zoom = chart.getOption().dataZoom[0];
        return zoom.startValue === from && zoom.endValue === to;
      },
      lastClose: () => chart.getOption().series[0].data.at(-1)[1],
      close: () => chart.dispose(),
    };
  }
  throw new Error("Unknown library");
}

const ctx = CanvasRenderingContext2D.prototype;
const clear = ctx.clearRect;
let active = null;
function noteDraw(index) {
  if (active && index !== undefined && active.rendered[index] === null)
    active.rendered[index] = performance.now() - active.start;
}
ctx.clearRect = function (...args) {
  if (active) noteDraw(active.indices.get(this.canvas));
  return clear.apply(this, args);
};

const svgMarkers = { d3: ".bench-candle", highcharts: ".highcharts-candlestick-series .highcharts-point" };
const candleColors = [color.up, color.down].map((hex) => hex.slice(1).match(/../g).map((channel) => parseInt(channel, 16)));
function hasCandles(host, name) {
  if (svgMarkers[name]) {
    const marks = host.querySelectorAll(svgMarkers[name]);
    if (marks.length < visibleOnOpen - 4 || marks.length > visibleOnOpen + 4) return false;
    const { width, height } = marks[Math.floor(marks.length / 2)].getBoundingClientRect();
    return width > 0 && height > 0;
  }
  return [...host.querySelectorAll("canvas")].some((canvas) => {
    const { width, height } = canvas;
    if (width < 120 || height < 120) return false;
    const pixels = canvas.getContext("2d")?.getImageData(0, 0, width, height).data;
    if (!pixels) return false;
    const columns = new Set();
    for (let y = 12; y < height - 36; y += 2) {
      for (let x = 12; x < width - 72; x += 2) {
        const offset = (y * width + x) * 4;
        if (pixels[offset + 3] > 175 && candleColors.some((rgb) =>
          rgb.every((channel, i) => Math.abs(channel - pixels[offset + i]) <= 24))) {
          columns.add(Math.floor(x / 50));
          if (columns.size >= 6) return true;
        }
      }
    }
    return false;
  });
}

const bothRendered = () => active.rendered.every((ms) => ms !== null);
async function waitForRender(timestamp) {
  for (let i = 0; !bothRendered() && i < 12; i++) timestamp = await frame();
  return bothRendered() ? timestamp : null;
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p) =>
    Number(sorted[Math.ceil(sorted.length * p) - 1]?.toFixed(2));
  return { n: sorted.length, p50: at(0.5), p95: at(0.95), max: at(1) };
}
function assert(value, msg) {
  if (!value) throw Error(msg);
}

async function closeCharts(charts) {
  const cleanupAt = performance.now();
  charts.forEach((chart) => chart.close());
  const cleanupSyncMs = performance.now() - cleanupAt;
  await frame();
  assert(hosts.every((host) => host.children.length === 0), "Destroy left chart output mounted");
  return Number(cleanupSyncMs.toFixed(2));
}

async function measure(name, openingOnly) {
  if (name === "local") ({ createChart } = await import("/engine/index.js"));
  const fixtureStarted = performance.now();
  const prepared = hosts.map((_, series) =>
    Array.from({ length: points }, (_, i) => candle(i, series)),
  );
  const from = points - visibleOnOpen, to = points - 1;
  const started = performance.now();
  const charts = hosts.map((host, i) => mount(name, host, prepared[i], () => noteDraw(i)));
  const mounted = performance.now();
  for (const chart of charts) {
    chart.load();
    chart.view(from, to);
  }
  const submitted = performance.now();
  let verifiedFrame;
  const verified = hosts.map(() => false);
  for (let attempt = 0; attempt < 30; attempt++) {
    await frame();
    const elapsed = performance.now();
    hosts.forEach((host, i) => {
      if (!verified[i]) verified[i] = charts[i].ready(from, to) && hasCandles(host, name);
    });
    if (verified.every(Boolean)) {
      verifiedFrame = elapsed;
      break;
    }
  }
  assert(verifiedFrame !== undefined, "Initial output failed range or candlestick-mark verification");
  assert(charts.every((chart, i) => chart.lastClose() === prepared[i].at(-1).close), "Initial OHLC did not reach both charts");
  const canvases = hosts.map((host) =>
    [...host.querySelectorAll("canvas")].map((c) => [
      c.width,
      c.height,
      c.clientWidth,
      c.clientHeight,
    ]),
  );
  const ms = (duration) => Number(duration.toFixed(2));
  const opening = {
    canvases,
    loadSyncMs: ms(submitted - started),
    openFrameMs: ms(verifiedFrame - started),
    openPageMs: ms(verifiedFrame),
    openingPhases: {
      beforeHarnessMs: ms(harnessStarted),
      harnessToFixtureMs: ms(fixtureStarted - harnessStarted),
      fixtureMs: ms(started - fixtureStarted),
      mountMs: ms(mounted - started),
      loadAndViewportMs: ms(submitted - mounted),
      afterSubmitToFrameMs: ms(verifiedFrame - submitted),
    },
  };
  if (openingOnly) return { ...opening, cleanupSyncMs: await closeCharts(charts) };

  const indices = new WeakMap();
  hosts.forEach((host, i) =>
    host.querySelectorAll("canvas").forEach((canvas) => indices.set(canvas, i)),
  );
  const barBatches = (n) => (i, chartId) => {
    const original = prepared[chartId].at(-1);
    return Array.from({ length: n }, (_, j) => ({
      bar: {
        ...original,
        close: original.close + ((i * n + j + 1) % 417) / 1000,
      },
      rev: 2 + (i * n + j),
    }));
  };
  const single = barBatches(1),
    burst = barBatches(workload.burstRevisions);
  const runUpdate = async (count, getBatch, ms = 0) => {
    const submit = [],
      firstDraw = [],
      followingRAF = [];
    let drawn = 0;
    const t = performance.now();
    let finalBatches;
    for (let i = 0; i < count; i++) {
      if (ms) await pause(Math.max(0, t + ms * i - performance.now()));
      const batches = charts.map((_, chartId) => getBatch(i + 400, chartId));
      finalBatches = batches;
      const started = performance.now();
      active = { indices, start: started, rendered: hosts.map(() => null) };
      charts.forEach((chart, j) => chart.update(batches[j]));
      submit.push(performance.now() - started);
      await frame();
      if (await waitForRender(await frame()) !== null) {
        drawn++;
        firstDraw.push(Math.max(...active.rendered));
      }
      followingRAF.push(performance.now() - started);
      active = null;
    }
    assert(
      charts.every(
        (chart, j) => chart.lastClose() === finalBatches[j].at(-1).bar.close,
      ),
      "Latest close differs from the last accepted revision",
    );
    assert(drawn === count, "A chart did not redraw for each data batch");
    return {
      submit: stats(submit),
      firstDraw: stats(firstDraw),
      followingRAF: stats(followingRAF),
      drawn,
    };
  };
  const warmedRev = burst(401, 0).at(-1).rev;
  await runUpdate(workload.warmupBatches, burst);
  const singleUp = await runUpdate(
    workload.singleBatches,
    (i, j) => single(i + 9000 + warmedRev, j),
    workload.singleCadenceMs,
  );
  const burstUp = await runUpdate(workload.burstBatches, (i, j) =>
    burst(i + 11000 + warmedRev, j),
  );
  const interaction = [],
    panSubmit = [];
  let drew = 0;
  let previous = await frame();
  let end, visible;
  for (let i = 0; i < workload.panFrames; i++) {
    end = points - 2 - (i % 40) * 3;
    visible = Math.round(290 + 45 * Math.sin(i / 5));
    const started = performance.now();
    active = { indices, start: started, rendered: hosts.map(() => null) };
    for (const chart of charts) chart.view(end - visible + 1, end);
    panSubmit.push(performance.now() - started);
    const next = await waitForRender(await frame());
    assert(next !== null, "A chart did not redraw for viewport change " + (i + 1));
    drew++;
    interaction.push(next - previous);
    previous = next;
    active = null;
  }
  assert(drew === workload.panFrames, "A chart did not redraw for each viewport change");
  assert(charts.every((chart) => chart.ready(end - visible + 1, end)), "Final viewport differs from the requested range");
  return {
    ...opening,
    cleanupSyncMs: await closeCharts(charts),
    singleUp,
    burstUp,
    interaction: {
      rAF: stats(interaction),
      submit: stats(panSubmit),
      above25ms: interaction.filter((t) => t > 25).length,
      drew,
    },
  };
}
const query = new URLSearchParams(location.search);
window.benchmarkResult = measure(query.get("engine") || "local", query.get("mode") === "opening");
