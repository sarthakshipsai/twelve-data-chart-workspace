// Exercise the staged production process without Twelve Data or OpenAI calls.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { buildRelease, runtimeDirectory } from "../scripts/build-release.mjs";
import { startRelease } from "../scripts/start-release.mjs";

const scratch = await mkdtemp(join(tmpdir(), "td-release-check-"));
const release = join(scratch, "runtime");
const envFile = join(scratch, ".env");
const accountFile = join(scratch, "state", "account-cache.json");
const originalKey = "offline-release-fixture-key";
const newKey = "offline-replacement-fixture-key";
const plan = { mode: "backtest", strategy: "channel", symbols: ["BTC/USD"], interval: 1440, bars: 30, feeBps: 0 };
let child;
let busy;

const releaseEntries = async () =>
  (await readdir(release, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => relative(release, join(entry.parentPath, entry.name))).sort();

try {
  const built = await buildRelease(release);
  const manifestPath = join(release, "release.json");
  const manifest = await readFile(manifestPath, "utf8");
  await buildRelease(release);
  assert.equal(await readFile(manifestPath, "utf8"), manifest, "rebuilding preserves the file manifest");
  const entries = await releaseEntries();
  assert.equal(entries.length, built.files);
  assert.deepEqual(entries, [...JSON.parse(manifest).files, "release.json"].sort());
  const stagedUniverse = await import(pathToFileURL(join(release, runtimeDirectory, "nifty500-universe.mjs")).href);
  assert.equal(stagedUniverse.nifty500Universe.count, stagedUniverse.nifty500Universe.members.length);
  assert.ok(entries.includes(runtimeDirectory + "/nifty500-snapshot.json"));
  assert.deepEqual(entries.filter((name) =>
    /(?:^|\/)(?:archive|bench|examples|fixtures|node_modules|previews|scripts|test|\.env[^/]*|[^/]+\.test\.mjs|\.account-cache\.json)(?:\/|$)/.test(name)
  ), []);
  assert.deepEqual(Object.keys(JSON.parse(await readFile(join(release, runtimeDirectory, "package.json"), "utf8")).scripts), ["start"]);

  const preload = join(scratch, "offline-provider.mjs");
  const codex = join(scratch, "codex");
  await writeFile(envFile, "TWELVE_DATA_API_KEY=" + originalKey + "\n", { mode: 0o600 });
  await writeFile(preload, `
    import assert from "node:assert/strict";
    assert.equal(process.env.NODE_ENV, "production");
    assert.equal(process.env.PUBLIC_MODE, "0");
    assert.equal(process.env.TWELVE_DATA_API_KEY, undefined);
    globalThis.fetch = async (input, options) => {
      const url = new URL(input);
      assert.equal(url.hostname, "api.twelvedata.com");
      const auth = new Headers(options.headers).get("authorization");
      assert.ok([${JSON.stringify("apikey " + originalKey)}, ${JSON.stringify("apikey " + newKey)}].includes(auth));
      if (url.pathname === "/api_usage")
        return Response.json({ plan_category: auth.endsWith("${newKey}") ? "grow" : "pro", plan_limit: 610 });
      assert.ok(["/time_series", "/rsi"].includes(url.pathname));
      const symbol = url.searchParams.get("symbol");
      const daily = url.searchParams.get("interval") === "1day";
      const step = daily ? 86400 : 60;
      const until = Math.floor(Date.now() / (step * 1000)) * step;
      const base = symbol === "ETH/USD" ? 250 : 150;
      const values = Array.from({ length: 64 }, (_, index) => ({
        datetime: new Date((until - (64 - index) * step) * 1000).toISOString().slice(0, daily ? 10 : 19),
        open: base + index, high: base + index + 1, low: base + index - 1,
        close: base + index, volume: 10,
        ...(url.pathname === "/rsi" ? { rsi: 49.75 } : {}),
      }));
      return Response.json({
        meta: { symbol, type: "Digital Currency", exchange_timezone: "UTC", currency: "USD" },
        values,
      });
    };
    globalThis.WebSocket = class {
      constructor(input) {
        assert.equal(new URL(input).hostname, "ws.twelvedata.com");
        this.readyState = 1;
        queueMicrotask(() => this.onopen?.());
      }
      send(text) {
        const payload = JSON.parse(text);
        if (payload.action !== "subscribe") return;
        queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ event: "subscribe-status", status: "ok" }) }));
      }
      close() { this.readyState = 3; }
    };
  `);
  await writeFile(codex, `#!${process.execPath}
    let request = "";
    for await (const part of process.stdin) request += part;
    if (request.includes("offline chart verification")) {
      const payload = JSON.parse(request.slice(request.indexOf("\\n\\n") + 2));
      const observations = payload.toolResults?.[0]?.result?.data;
      const decision = observations
        ? { title:"RSI near the midpoint", body:"The last closed reading was 49.75.", facts:[["RSI (14)",49.75]] }
        : { tool:"fetch", route:"/rsi", params:{interval:"1min",time_period:14,outputsize:2} };
      if (observations && (observations.length !== 2 || observations.some(row => row.rsi !== 49.75))) process.exit(1);
      console.log(JSON.stringify({ type:"item.completed", item:{type:"agent_message",text:JSON.stringify(decision)} }));
      process.exit(0);
    }
    if (!request.includes("offline plan")) process.exit(1);
    console.log(JSON.stringify({ type:"item.completed", item:{
      type:"agent_message", text:JSON.stringify({ plan: ${JSON.stringify(plan)} }),
    }}));
  `, { mode: 0o700 });

  busy = createServer();
  busy.listen(0, "127.0.0.1");
  await once(busy, "listening");
  const port = busy.address().port;
  await assert.rejects(startRelease({ release, envFile, accountFile, port }), /already in use on 127\.0\.0\.1/);
  await new Promise((resolve) => busy.close(resolve));
  busy = undefined;
  child = await startRelease({
    release, envFile, accountFile, port, stdio: ["ignore", "pipe", "inherit"],
    env: {
      ...process.env,
      NODE_OPTIONS: "--import " + pathToFileURL(preload).href,
      PATH: scratch + ":" + process.env.PATH,
      TWELVE_DATA_API_KEY: "ignored-inherited-fixture",
      PUBLIC_MODE: "1",
    },
  });
  const [line] = await once(child.stdout, "data", { signal: AbortSignal.timeout(6000) });
  assert.match(String(line), new RegExp("listening on port " + port));
  const base = "http://127.0.0.1:" + port;
  async function request(path, status, body) {
    const options = body
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : {};
    const response = await fetch(base + path, { ...options, signal: AbortSignal.timeout(6000) });
    assert.equal(response.status, status, path);
    return response;
  }

  for (const [path, title] of [
    ["/", /<title>.*Chart workspace/i],
    ["/research-chat.html", /<title>.*Research Chat/i],
    ["/benchmark.html", /<title>.*Benchmark/i],
    ["/data.html", /<title>.*Data tools/i],
    ["/developers.html", /<title>.*(?:API|Developer)/i],
  ]) {
    const html = await (await request(path, 200)).text();
    assert.match(html, title, path);
    assert.doesNotMatch(html, /\/replay\.html|\/examples\/embed\.html/);
    for (const [, asset] of html.matchAll(/(?:src|href)="(\/[\w/.-]+\.(?:js|css|svg))"/g))
      await request(asset, 200);
  }
  for (const path of ["/replay.html", "/api/replay", "/examples/embed.html", "/examples/example-minute.json"])
    await request(path, 404);
  assert.match(await (await request("/agent-workspace.js", 200)).text(), /export function wireAgentWorkspace/);
  assert.match(await (await request("/developer-reference.js", 200)).text(), /export const referenceSections/);
  assert.match(await (await request("/chart-engine/index.d.ts", 200)).text(), /export .*createChart/);
  assert.equal((await (await request("/api/v1/feed", 200)).json()).managed, false);
  assert.equal((await (await request("/api/account", 200)).json()).plan, "pro");

  for (const market of ["BTC/USD", "ETH/USD"]) {
    await request("/api/v1/connect?symbol=" + encodeURIComponent(market), 200, {});
    const query = new URLSearchParams({ symbol: market, source: "provider", interval: "1" });
    const frame = await (await request("/api/v1/chart?" + query, 200)).json();
    assert.equal(frame.symbol, market);
    assert.ok(frame.candles.length >= 30);
  }
  const activeMarket = "/api/v1/chart?symbol=ETH%2FUSD&interval=1";
  const active = await (await request(activeMarket, 200)).json();
  const snapshot = await (await request("/api/v1/snapshot?symbol=ETH%2FUSD&interval=1&revision=" + active.revision, 201, {})).json();
  const patternPath = "/api/v1/pattern-scan?symbol=ETH%2FUSD&intervals=1&lookback=4&name=doji";
  const scan = await (await request(patternPath, 200, {})).json();
  assert.equal(scan.results[0].examined, 4);
  assert.equal(scan.results[0].strongest.name, "Long-legged doji");
  assert.equal((await fetch(base + patternPath, { method: "POST", headers: { Origin: "https://unexpected.example" } })).status, 403);
  const chartReply = await (await request("/api/v1/research/chart", 200, {
    question: "offline chart verification", snapshotId: snapshot.id,
  })).json();
  assert.equal(chartReply.title, "RSI near the midpoint");
  assert.deepEqual(chartReply.facts, [["RSI (14)", "49.75"]]);
  const draft = await (await request("/api/v1/research/plan", 200, { question: "offline plan", zone: "UTC" })).json();
  assert.deepEqual(draft.plan, plan);
  const run = await (await request("/api/v1/research/run", 201, draft.plan)).json();
  assert.equal(run.rows[0].symbol, "BTC/USD");
  assert.ok(run.rows[0].series.length > 0, JSON.stringify(run.rows));
  assert.equal((await (await request("/api/v1/research/runs/" + run.id, 200)).json()).id, run.id);

  const replaced = await (await request("/api/key", 200, { key: newKey })).json();
  assert.equal(replaced.plan, "grow");
  assert.equal(await readFile(envFile, "utf8"), "TWELVE_DATA_API_KEY=" + newKey + "\n");
  assert.equal((await (await request("/api/account", 200)).json()).plan, "grow");
  assert.equal(JSON.parse(await readFile(accountFile, "utf8")).plan, "grow");
  assert.deepEqual(await releaseEntries(), entries, "runtime state stays outside the release");
  console.log(JSON.stringify({ runtimeFiles: built.files, portCollision: true, localProduction: true,
    verifiedMarkets: ["BTC/USD", "ETH/USD"], strategyPlanning: true, strategyRun: true, patternScan: true, chartAnalystLookup: true,
    originalEnvKeyReplacement: true, upstreamRequests: 0 }));
} finally {
  if (busy?.listening) busy.close();
  if (child && child.exitCode === null && !child.signalCode) {
    child.kill();
    await once(child, "exit");
  }
  await rm(scratch, { recursive: true, force: true });
}
