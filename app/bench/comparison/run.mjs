import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { once } from "node:events";
import { arch, cpus, platform, release, totalmem } from "node:os";
import { libraries, referenceAssets } from "./assets.mjs";
import { workload } from "./config.js";

const require = createRequire(import.meta.url);
const openingOnly = process.argv.includes("--opening");
const selected = process.argv.find((arg) => arg.startsWith("--only="))?.slice(7).split(",");
if (selected?.some((name) => !Object.hasOwn(libraries, name))) throw new Error("Unknown engine in --only");
const names = selected || Object.keys(libraries);
const rounds = selected ? [names] : openingOnly
  ? [names, names.toReversed()].flatMap((order) => order.map((_, position) =>
    [...order.slice(position), ...order.slice(0, position)]))
  : [names, names.toReversed()];
let chromium;
try {
  ({ chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright"));
} catch (error) {
  throw new Error(
    "Install Playwright externally or provide its module directory in PLAYWRIGHT_PATH.",
    { cause: error },
  );
}
const assets = await referenceAssets(process.argv.includes("--fetch-assets"));
const engineFiles = ["index.js", "core.js", "input.js", "renderer.js", "scale.js", "series.js"];
const engineModules = engineFiles.map((file) => "engine/" + file);
const files = new Map([
  ["page.html", new URL("./page.html", import.meta.url)],
  ["config.js", new URL("./config.js", import.meta.url)],
  ["workload.js", new URL("./workload.js", import.meta.url)],
  ["reference-charts.js", new URL("./reference-charts.js", import.meta.url)],
]);
for (const file of engineFiles)
  files.set("engine/" + file, new URL("../../public/chart-engine/" + file, import.meta.url));
const localEngine = createHash("sha256");
for (const name of engineModules) {
  localEngine.update(name + "\0").update(await readFile(files.get(name))).update("\0");
}

const server = createServer(async (req, res) => {
  if (req.method !== "GET") return res.writeHead(405).end();
  const url = new URL(req.url, "http://127.0.0.1");
  const route = url.pathname.slice(1) || "page.html";
  try {
    let bytes =
      assets.get(route) ??
      (files.has(route) ? await readFile(files.get(route)) : null);
    if (!bytes) return res.writeHead(404).end();
    if (route === "page.html") {
      const name = url.searchParams.get("engine") || "local";
      if (!Object.hasOwn(libraries, name)) return res.writeHead(404).end();
      const { scripts, style } = libraries[name];
      const preloads = name === "local"
        ? engineModules.map((filename) => `<link rel="modulepreload" href="/${filename}">`)
        : scripts.map((filename) => `<link rel="preload" as="script" href="/${filename}">`);
      bytes = bytes.toString("utf8")
        .replace("<!-- engine stylesheet -->", style ? `<link rel="stylesheet" href="/${style}">` : "")
        .replace("<!-- engine preloads -->", preloads.join("\n"))
        .replace("<!-- engine scripts -->", scripts.map((filename) => `<script src="/${filename}"></script>`).join("\n"));
    }
    const type = route.endsWith(".js")
      ? "text/javascript"
      : route.endsWith(".css")
        ? "text/css"
        : "text/html";
    res.writeHead(200, {
      "Content-Type": type,
      ...(openingOnly ? { "Cache-Control": "no-store" } : {}),
    }).end(bytes);
  } catch {
    res.writeHead(500).end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
let browser;
try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  console.log(
    JSON.stringify({
      startedAt: new Date().toISOString(),
      browser: browser.version(),
      platform: platform(),
      release: release(),
      architecture: arch(),
      cpu: cpus()[0].model,
      memoryGiB: totalmem() / 1024 ** 3,
      node: process.version,
      viewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
      libraries: Object.fromEntries(Object.entries(libraries).map(([name, { version }]) => [name, version])),
      localEngineSha256: localEngine.digest("hex"),
      workload: openingOnly
        ? { charts: workload.charts, candlesPerChart: workload.candlesPerChart, visibleOnOpen: workload.visibleOnOpen }
        : workload,
      ...(openingOnly ? {
        mode: "opening",
        order: selected ? "selected" : "rotated-forward-reverse",
        repetitions: rounds.length,
      } : {}),
    }),
  );
  const schedule = rounds.flatMap((order, round) => order.map((name, position) => ({ name, round: round + 1, position: position + 1 })));
  for (const { name, round, position } of schedule) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
    });
    try {
      const page = await context.newPage();
      const errors = [];
      const blockedRequests = [];
      const requestedModules = new Set();
      const referenceBundles = new Set();
      page.on("pageerror", (error) => errors.push(String(error)));
      const base = "http://127.0.0.1:" + server.address().port;
      await page.route("**/*", (route) => {
        const { href, origin, pathname } = new URL(route.request().url());
        if (origin === base) {
          if (pathname.startsWith("/engine/")) requestedModules.add(pathname.slice(1));
          const filename = pathname.slice(1);
          if (assets.has(filename)) referenceBundles.add(filename);
          return route.continue();
        }
        blockedRequests.push(href);
        return route.abort();
      });
      const query = new URLSearchParams({ engine: name });
      if (openingOnly) query.set("mode", "opening");
      await page.goto(base + "/?" + query, { waitUntil: "domcontentloaded" });
      const result = await page.evaluate(() => window.benchmarkResult).catch((error) => {
        throw new Error("Benchmark failed for " + name, { cause: error });
      });
      if (!result) throw new Error("Benchmark script did not run for " + name);
      if (errors.length) throw new Error(errors.join("\n"));
      if (blockedRequests.length) throw new Error("Unexpected network request: " + blockedRequests.join(", "));
      const expectedModules = name === "local" ? engineModules.toSorted() : [];
      const expected = [...libraries[name].scripts, libraries[name].style].filter(Boolean).sort();
      const fetched = [...referenceBundles].sort();
      if (JSON.stringify([...requestedModules].sort()) !== JSON.stringify(expectedModules) ||
          JSON.stringify(fetched) !== JSON.stringify(expected))
        throw new Error("Unexpected engine modules or reference bundles requested for " + name);
      console.log(JSON.stringify({
        name, result, errors, blockedRequests, engineModules: requestedModules.size, referenceBundles: fetched,
        ...(openingOnly ? { round, position } : {}),
      }));
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  server.close();
}
