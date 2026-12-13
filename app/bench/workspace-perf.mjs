// Measure the production workspace in Chrome using the public loopback fixture.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { arch, cpus, release, totalmem } from "node:os";
import { extname } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");
const root = new URL("../public/", import.meta.url);
const recording = JSON.parse(await readFile(new URL("examples/example-minute.json", root)));
const candles = recording.candles.map((bar) => ({ ...bar, complete: true }));
const snapshotId = "01111111-1111-4111-8111-111111111111";
const captureId = "01111111-1111-4111-8111-111111111112";
const snapshot = {
  candles,
  symbol: recording.symbol,
  name: "Demo instrument",
  source: "provider",
  revision: 1,
  streamId: "workspace-perf",
  intervalMinutes: 1,
  instrument: { symbol: recording.symbol, type: "Digital Currency", exchange_timezone: "UTC" },
  quoteTime: candles.at(-1).time,
  quotePrice: candles.at(-1).close,
  asOf: candles.at(-1).time + 60,
  priceCurrency: "USD",
  displayZone: "Asia/Dubai",
  chartType: "candles",
  indicators: ["sma20"],
};
const mime = {
  ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json",
  ".svg": "image/svg+xml", ".ttf": "font/ttf", ".png": "image/png", ".webp": "image/webp",
};
const viewport = { width: 1280, height: 850 };
const loadsPerRate = 7;
const inputsPerRate = 40;
const upstream = [];
const errors = [];
const server = createServer(async (request, response) => {
  const { pathname, searchParams } = new URL(request.url, "http://127.0.0.1");
  const json = (value) => response.writeHead(200, {
    "Content-Type": mime[".json"], "Cache-Control": "no-store",
  }).end(JSON.stringify(value));
  try {
    if (pathname === "/api/v1/snapshots/" + snapshotId) return json(snapshot);
    if (pathname === "/api/v1/snapshot") {
      assert.equal(searchParams.get("snapshot"), snapshotId);
      const from = Number(searchParams.get("from"));
      const to = Number(searchParams.get("to"));
      const visible = candles.filter(({ time }) => time >= from && time <= to);
      assert.equal(visible[0]?.time, from);
      assert.equal(visible.at(-1)?.time, to);
      return json({ id: captureId, chart: { ...snapshot, candles: visible, visibleRange: { from, to } } });
    }
    if (pathname === "/api/v1/feed") return json({ managed: false });
    if (pathname === "/api/v1/workspace") return json({ ok: true });
    if (["/api/catalog", "/api/v1/indicators"].includes(pathname)) return json([]);
    if (pathname.startsWith("/api/")) throw new Error("Unexpected fixture route " + pathname);
    const target = new URL(pathname === "/" ? "index.html" : pathname.slice(1), root);
    assert.ok(target.href.startsWith(root.href));
    const content = await readFile(target);
    return response.writeHead(200, { "Content-Type": mime[extname(target.pathname)] || "application/octet-stream" }).end(content);
  } catch (error) {
    errors.push(String(error));
    return response.writeHead(500).end();
  }
});

function installProbe() {
  const state = { ready: 0, loadTime: 0, last: null, sample: null };
  window.workspacePerf = state;
  let axisLabels = 0;
  const drawText = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function (...args) {
    if (this.canvas.id === "canvas") axisLabels++;
    return drawText.apply(this, args);
  };
  function nextFrame(start, sample, value) {
    requestAnimationFrame(() => {
      if (sample) {
        if (sample === state.sample) state.last = { ms: performance.now() - start, value };
      } else {
        state.loadTime = performance.now();
      }
    });
  }
  const clear = CanvasRenderingContext2D.prototype.clearRect;
  CanvasRenderingContext2D.prototype.clearRect = function (...args) {
    if (this.canvas.id === "canvas") {
      axisLabels = 0;
      const sample = state.sample;
      queueMicrotask(() => {
        if (axisLabels < 2) return;
        if (!state.ready) {
          state.ready = performance.now();
          nextFrame(0, null);
        }
        if (sample?.start != null && sample.type !== "click" && !sample.completed) {
          sample.completed = true;
          const value = sample.type === "wheel" ? document.getElementById("historyPan").max :
            document.getElementById("candleRead").textContent;
          nextFrame(sample.start, sample, value);
        }
      });
    }
    return clear.apply(this, args);
  };
  for (const type of ["pointermove", "wheel", "click"])
    document.addEventListener(type, (event) => {
      const targeted = type === "click"
        ? event.target.closest("#sendQuestion")
        : event.target.id === "canvas";
      if (targeted && event.isTrusted && state.sample?.type === type && state.sample.start == null)
        state.sample.start = event.timeStamp;
    }, { capture: true, passive: true });
  document.addEventListener("DOMContentLoaded", () => {
    new MutationObserver(() => {
      const sample = state.sample;
      if (sample?.type !== "click" || sample.start == null || sample.completed) return;
      const heading = document.querySelector("#answers .answerReading h3");
      if (heading) {
        sample.completed = true;
        nextFrame(sample.start, sample, heading.textContent);
      }
    }).observe(document.getElementById("chartAnalyst"), { childList: true, subtree: true });
  }, { once: true });
}

function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const round = (value) => Number(value.toFixed(1));
  const middle = (sorted.length - 1) / 2;
  return {
    n: sorted.length,
    median: round((sorted[Math.floor(middle)] + sorted[Math.ceil(middle)]) / 2),
    p95: round(sorted[Math.ceil(sorted.length * 0.95) - 1]),
    min: round(sorted[0]),
    max: round(sorted.at(-1)),
  };
}

async function measure(page, type, act) {
  await page.evaluate((type) => {
    window.workspacePerf.last = null;
    window.workspacePerf.sample = { type };
  }, type);
  await act();
  const handle = await page.waitForFunction(() => window.workspacePerf.last);
  return handle.jsonValue();
}

async function interact(page) {
  const canvas = await page.locator("#canvas").boundingBox();
  assert.ok(canvas);
  const x = (fraction) => Math.round(canvas.x + canvas.width * fraction);
  const y = Math.round(canvas.y + canvas.height * 0.42);
  const hover = [], zoom = [], answer = [];

  // Warm input paths, then record single event to rendered-frame samples.
  for (let i = 0; i < inputsPerRate + 4; i++) {
    const sample = await measure(page, "pointermove", () => page.mouse.move(x(0.16 + ((i * 11) % 40) * 0.016), y));
    if (i >= 4) hover.push(sample);
  }
  assert.ok(new Set(hover.map(({ value }) => value)).size >= 30, "Hover moved through distinct candle readouts");

  await page.mouse.move(x(0.5), y);
  for (let i = 0; i < inputsPerRate + 4; i++) {
    const sample = await measure(page, "wheel", () => page.mouse.wheel(0, i % 2 === 0 ? -144 : 144));
    if (i >= 4) zoom.push(sample);
  }
  assert.ok(new Set(zoom.map(({ value }) => value)).size > 1, "Wheel changed the visible candle range");

  for (let i = 0; i < inputsPerRate + 4; i++) {
    await page.locator("#question").fill("Was there a fake breakout?");
    const sample = await measure(page, "click", () => page.locator("#sendQuestion").click());
    assert.match(sample.value, /failed breakout|two-sided sweep/i);
    if (i >= 4) answer.push(sample);
    await page.locator("#refreshAnalysis").click();
  }

  return Object.fromEntries(Object.entries({ hover, zoom, answer }).map(([name, samples]) =>
    [name, summarize(samples.map(({ ms }) => ms))]));
}

server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;
const channel = process.env.PLAYWRIGHT_CHANNEL || "chrome";
let browser;
try {
  browser = await chromium.launch({ channel });
  const runs = { "1x": { load: [] }, "4x": { load: [] } };
  for (let repeat = 0; repeat < loadsPerRate; repeat++) {
    // Reverse the CPU order every other run to balance first-run effects.
    for (const rate of repeat % 2 ? [4, 1] : [1, 4]) {
      const context = await browser.newContext({ viewport, deviceScaleFactor: 2, serviceWorkers: "block" });
      const run = runs[rate + "x"];
      try {
        context.setDefaultTimeout(7000);
        await context.route("**/*", (route) => {
          const requested = new URL(route.request().url());
          if (requested.origin === origin) return route.continue();
          upstream.push(requested.origin);
          return route.abort();
        });
        await context.addInitScript(installProbe);
        const page = await context.newPage();
        page.on("pageerror", (error) => errors.push(error.message));
        const cdp = await context.newCDPSession(page);
        await cdp.send("Emulation.setCPUThrottlingRate", { rate });
        await page.goto(origin + "/?snapshot=" + snapshotId, { waitUntil: "domcontentloaded" });
        const firstChartFrame = await page.waitForFunction(() => window.workspacePerf.loadTime);
        run.load.push(await firstChartFrame.jsonValue());
        await page.getByText("Saved chart view", { exact: true }).waitFor();
        if (repeat === loadsPerRate - 1) Object.assign(run, await interact(page));
      } finally {
        await context.close();
      }
    }
  }
  assert.deepEqual(upstream, []);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({
    environment: {
      browser: channel + " " + browser.version(),
      host: [process.platform, release(), arch(), cpus()[0]?.model].join(" "),
      memoryGiB: totalmem() / 1024 ** 3,
      node: process.version,
      viewport: "1280 × 850 CSS px at DPR 2",
      fixture: recording.source + " · " + candles.length + " 1m candles · SMA 20",
    },
    metric: "Milliseconds to the next animation-frame callback after the nonempty chart draw or answer DOM update. Load starts at navigation; interaction starts at the trusted event timestamp. p95 uses nearest rank.",
    runs: Object.fromEntries(Object.entries(runs).map(([key, { load, ...other }]) =>
      [key, { load: summarize(load), ...other }])),
    upstreamRequests: upstream.length,
  }, null, 2));
} finally {
  await browser?.close();
  server.close();
}
