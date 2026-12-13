// Verify displayed evidence against the downloadable report without contacting a vendor.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname } from "node:path";

const publicRoot = new URL("../public/", import.meta.url);
const origin = "http://127.0.0.1:4289";
const report = JSON.parse(await readFile(new URL("benchmark-results.json", publicRoot), "utf8"));
const { chromium, webkit } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || "playwright");
const browser = process.env.QA_BROWSER === "webkit" ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".ttf": "font/ttf" };
const metricValue = {
  "Open chart": result => result.openPageMs,
  "Price update": result => result.singleUp.followingRAF.p95,
  "Update burst": result => result.burstUp.followingRAF.p95,
  "Pan & zoom": result => result.interaction.rAF.p95,
  "Cleanup": result => result.cleanupSyncMs,
};
const fmt = value => value.toLocaleString("en-US", {minimumFractionDigits:1, maximumFractionDigits:1});
const errors = [], outside = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" });
  page.setDefaultTimeout(5000);
  page.on("pageerror", e => errors.push(e.message));
  let reportRequests = 0, pageLoads = 0;
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || url.pathname.startsWith("/api/")) { outside.push(url.pathname); return route.abort(); }
    if (url.pathname === "/benchmark.html") pageLoads++;
    if (url.pathname === "/benchmark-results.json") {
      reportRequests++;
      if (reportRequests === 1) return route.abort("internetdisconnected");
      if (reportRequests === 2) {
        const incomplete = structuredClone(report);
        delete incomplete.comparison.runs[0].result.singleUp;
        return route.fulfill({ json: incomplete });
      }
    }
    const file = new URL(url.pathname.slice(1), publicRoot);
    assert.ok(file.href.startsWith(publicRoot.href));
    try { return await route.fulfill({ contentType: types[extname(file.pathname)], body: await readFile(file) }); }
    catch { return route.fulfill({ status: 404 }); }
  });
  await page.goto(origin + "/benchmark.html");
  const retry = page.getByRole("button", {name:"Retry"});
  await retry.click();
  await retry.waitFor();
  assert.equal(await page.locator("#measurements").isHidden(), true, "Incomplete data must show recovery before opening a tab");
  await retry.click();
  const metrics = page.getByRole("group", { name:"Comparison metric" });
  await metrics.waitFor();
  assert.equal(pageLoads, 1, "Retry fetches measurements in place");
  for (const [label, read] of Object.entries(metricValue)) {
    const button = metrics.getByRole("button", { name: label, exact:true });
    await button.focus();
    await button.press("Enter");
    assert.equal(await button.getAttribute("aria-pressed"), "true");
    const opening = label === "Open chart";
    const series = opening ? report.comparison.opening : report.comparison;
    assert.equal(await page.locator("#openingSummary").isVisible(), opening);
    const rows = page.locator("#engineRows tr");
    assert.equal(await rows.count(), 7);
    const names = ["local", "lwc", "uplot", "echarts", "highcharts", "amcharts", "d3"];
    for (const name of names) {
      const values = series.runs.filter(run => run.name === name).map(run => read(run.result)).sort((a,b) => a - b);
      assert.ok(values.length >= 2);
      const low = fmt(values[0]), high = fmt(values.at(-1));
      const mid = (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2;
      const expected = opening ? fmt(mid) : (low === high ? high : low + "–" + high);
      assert.equal(await page.locator('[data-engine="' + name + '"] td:last-child > span').innerText(), expected);
    }
  }
  for (const [label, rate] of [["4× slowdown","4x"], ["Normal CPU","1x"]]) {
    await page.getByRole("button", { name: label }).click();
    assert.ok((await page.locator("#workspaceMeasures dd").first().innerText()).startsWith(fmt(report.workspace.runs[rate].load.median) + " ms"));
  }
  assert.equal(await page.getByRole("link", { name:/Download results/ }).getAttribute("href"), "/benchmark-results.json");
  await page.getByRole("button", {name:"Switch to light theme"}).click();
  for (const width of [320,390,560,768,1440]) {
    await page.setViewportSize({width, height:800});
    const overflow = await page.evaluate(() => [...document.querySelectorAll("body *")]
      .filter(node => node.getBoundingClientRect().right > innerWidth + 1)
      .slice(0, 8).map(node => node.tagName + "." + node.className));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, "Overflow from " + overflow.join(", "));
    assert.ok(await page.getByRole("heading", {name:"How to read the results"}).isVisible());
    assert.equal(await page.getByRole("heading", {name:"Hackathon checks"}).count(), 0);
  }
  assert.deepEqual(outside, []);
  assert.deepEqual(errors, []);
  console.log(browser.browserType().name() + ": seven engines, five metrics, CPU toggles, download, retry and five responsive widths passed; zero API requests.");
} finally { await browser.close(); }
