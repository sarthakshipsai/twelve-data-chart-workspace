import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { once } from "node:events";
import { cpus, totalmem, arch, release } from "node:os";

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright"));
} catch (error) {
  throw new Error("Install Playwright externally or provide its module directory in PLAYWRIGHT_PATH.", { cause: error });
}

const html = `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Chart performance harness</title>
<style>
  body {margin:0;padding:12px;background:#14171e;display:grid;grid-template-columns:1fr 1fr;gap:10px}
  .chart {min-width:0;height:410px}
  @media(max-width:650px){body{grid-template-columns:1fr}.chart{height:250px}}
</style>
<section class="chart" aria-label="Fixture one"></section>
<section class="chart" aria-label="Fixture two"></section>
<script type="module" src="/workload.js"></script>`;

const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (path === "/") {
    res.writeHead(200, { "Content-Type": "text/html" }).end(html);
    return;
  }
  const file = path === "/workload.js" ? new URL("./workload.js", import.meta.url)
    : /^\/chart-engine\/[a-z-]+\.js$/.test(path) ? new URL("../public" + path, import.meta.url) : null;
  if (file) {
    try {
      const body = await readFile(file);
      res.writeHead(200, { "Content-Type": "text/javascript" }).end(body);
      return;
    } catch (error) {
      if (error.code !== "ENOENT") console.error(error);
    }
  }
  res.writeHead(404).end();
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
let browser;
try {
  const channel = process.env.PLAYWRIGHT_CHANNEL || "chrome";
  const headless = process.env.BENCH_HEADED !== "1";
  browser = await chromium.launch({ channel, headless });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(String(error)));
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.waitForFunction(() => typeof window.runChartBenchmark === "function");
  const workload = await page.evaluate(() => window.runChartBenchmark());
  await page.setViewportSize({ width: 390, height: 844 });
  const client = await context.newCDPSession(page);
  await client.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
  const touchTargets = await page.evaluate(() => window.startChartMobileCheck());
  for (const [index, touch] of touchTargets.entries()) {
    const touchPoints = radius => [-1, 1].map((side, id) => ({
      x: touch.x + side * radius, y: touch.y, id,
    }));
    await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: touchPoints(35) });
    for (const radius of [45, 55, 70])
      await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: touchPoints(radius) });
    await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    if (index === 0) await page.evaluate(() => window.verifyOtherChartDidNotZoom());
  }
  const mobile = await page.evaluate(() => window.finishChartMobileCheck());
  async function heap() {
    await client.send("HeapProfiler.collectGarbage");
    const javascript = await client.send("Runtime.getHeapUsage");
    const dom = await client.send("Memory.getDOMCounters");
    return { usedHeapBytes: javascript.usedSize, ...dom };
  }

  await page.evaluate(() => window.runChartLifecycle(2));
  const memoryBefore = await heap();
  const lifecycle = await page.evaluate(() => window.runChartLifecycle(25));
  const memoryAfter = await heap();

  if (errors.length) throw new Error(errors.join("\n"));
  console.log(JSON.stringify({
    environment: {
      channel, headless, browser: browser.version(), product: process.platform,
      release: release(), architecture: arch(), cpu: cpus()[0]?.model,
      memoryGiB: totalmem() / 1024 ** 3, node: process.version,
      viewport: "1440x900 CSS px at DPR 2, then 390x844 CSS px at DPR 2",
    },
    workload, mobile, lifecycle, memoryBefore, memoryAfter,
  }, null, 2));
} finally {
  await browser?.close();
  server.close();
}
