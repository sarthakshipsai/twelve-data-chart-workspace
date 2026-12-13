// Two real browser contexts use separate secure cookies through a local TLS proxy.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { request } from "node:http";
import { createServer as httpsServer } from "node:https";
import { createRequire } from "node:module";
import { createServer as portProbe } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { chromium, webkit } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || "playwright");
const scratch = await mkdtemp(join(tmpdir(), "td-hosted-browser-"));
const probe = portProbe();
probe.listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
await new Promise(resolve => probe.close(resolve));
const keyFile = join(scratch, "tls.key"), certFile = join(scratch, "tls.crt");
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1", "-keyout", keyFile, "-out", certFile], { stdio: "ignore" });
const proxy = httpsServer({ key: await readFile(keyFile), cert: await readFile(certFile) }, (incoming, outgoing) => {
  const headers = { ...incoming.headers, "x-real-ip": incoming.socket.remoteAddress };
  const upstream = request({ hostname: "127.0.0.1", port, path: incoming.url, method: incoming.method, headers }, (response) => {
    outgoing.writeHead(response.statusCode, response.headers);
    response.pipe(outgoing);
  });
  upstream.on("error", () => { if (!outgoing.headersSent) outgoing.writeHead(502); outgoing.end(); });
  outgoing.on("close", () => upstream.destroy());
  incoming.pipe(upstream);
});
proxy.listen(0, "127.0.0.1");
await once(proxy, "listening");
const origin = "https://127.0.0.1:" + proxy.address().port;
const child = spawn(process.execPath, ["--import", new URL("../test/fixtures/hosted-provider.mjs", import.meta.url).href, "server.mjs"], {
  cwd: new URL("../", import.meta.url), stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, HOSTED_WORKSPACES: "1", PUBLIC_MODE: "0",
    HOSTED_ORIGIN: origin, PORT: String(port), TWELVE_DATA_API_KEY: "hosted-fixture-key", TWELVE_DATA_ENV_FILE: join(scratch, ".env"), TWELVE_DATA_ACCOUNT_CACHE_FILE: join(scratch, "account.json") },
});
let browsers = [];
try {
  await Promise.race([once(child.stdout, "data"), once(child, "exit").then(() => { throw Error("Hosted server stopped."); })]);
  const launch = () => process.env.QA_BROWSER === "webkit" ? webkit.launch() : chromium.launch({ channel: "chrome" });
  browsers = await Promise.all([launch(), launch()]);
  const boot = async (symbol, browser) => {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 850 } });
    await context.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await context.addInitScript((ticker) => {
      localStorage.setItem("td-active-instrument", ticker);
      localStorage.setItem("td-interval", "5");
    }, symbol);
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(origin);
    await page.waitForFunction(() => !document.querySelector("#snapshot").disabled);
    const cookies = await context.cookies(origin);
    assert.equal(cookies.length, 1);
    assert.equal(cookies[0].name, "__Host-td-workspace");
    assert.ok(cookies[0].secure && cookies[0].httpOnly);
    assert.equal(await page.evaluate(() => document.cookie), "");
    return { context, page, cookie: cookies[0].value };
  };
  const [a, b] = await Promise.all([boot("BTC/USD", browsers[0]), boot("ETH/USD", browsers[1])]);
  assert.notEqual(a.cookie, b.cookie);
  const call = (visitor, path, body) => visitor.page.evaluate(async ([path, body]) => {
    const response = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
    return { status: response.status, data: await response.json() };
  }, [path, body]);
  assert.equal((await call(a, "/api/v1/feed")).data.provider.symbol, "BTC/USD");
  assert.equal((await call(b, "/api/v1/feed")).data.provider.symbol, "ETH/USD");
  const share = a.page.locator("#drawer");
  async function saveView() {
    const response = a.page.waitForResponse(response =>
      new URL(response.url()).pathname === "/api/v1/snapshot" && response.status() === 201);
    await a.page.locator("#agentNav").click();
    return (await response).json();
  }


  await saveView();
  const chartURL = await share.getByRole("link", { name: /Open saved chart/ }).getAttribute("href");
  await a.page.goto(chartURL);
  await a.page.getByText("Saved chart view", { exact: true }).waitFor();
  const saved = await saveView();
  const raw = share.getByRole("link", { name: /Saved chart JSON/ });
  assert.equal(await raw.getAttribute("href"), saved.url);
  assert.equal(await raw.getAttribute("target"), "_blank");
  const snapshot = await call(a, saved.url);
  assert.equal(snapshot.status, 200);
  assert.deepEqual(snapshot.data, saved.chart);
  assert.ok(snapshot.data.candles.length > 0);
  assert.equal((await call(b, saved.url)).status, 404);

  async function openReference(navigate) {
    const reads = [];
    const record = request => {
      const path = new URL(request.url()).pathname;
      if (request.method() === "GET" && (path === "/api/v1/workspace" || path.startsWith("/api/v1/snapshots/")))
        reads.push(path);
    };
    a.page.on("request", record);
    try {
      await navigate();
      await a.page.waitForURL(origin + "/developers.html");
      await a.page.getByRole("heading", { name: "Agent API reference", exact: true }).waitFor();
      await a.page.waitForLoadState();
      await a.page.setViewportSize({ width: 390, height: 844 });
      assert.equal(await a.page.getByRole("dialog").count(), 0);
      assert.deepEqual(reads, [], "Opening documentation does not read active or saved chart data");
    } finally {
      a.page.off("request", record);
    }
    await a.page.goBack();
    await a.page.waitForURL(chartURL);
  }

  const reference = share.getByRole("link", { name: "Agent API", exact: true });
  assert.equal(await reference.getAttribute("href"), "/developers.html");
  await openReference(() => reference.click());
  for (const query of ["", "?snapshot=" + saved.id])
    await openReference(() => a.page.goto(origin + "/data.html" + query + "#agent-api"));
  assert.equal((await a.context.request.get(origin + "/agent-api.json")).status(), 200);
  const plan = (symbol) => ({ mode: "backtest", strategy: "channel", symbols: [symbol], interval: 1440, bars: 30, feeBps: 0 });
  const [first, second] = await Promise.all([call(a, "/api/v1/research/run", plan("BTC/USD")), call(b, "/api/v1/research/run", plan("ETH/USD"))]);
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.notEqual(first.data.id, second.data.id);
  assert.equal((await call(b, "/api/v1/research/runs/" + first.data.id)).status, 404);
  assert.equal((await call(a, "/api/v1/research/runs/" + second.data.id)).status, 404);
  assert.equal((await call(a, "/api/v1/disconnect", {})).status, 200);
  assert.equal((await call(b, "/api/v1/feed")).data.provider.symbol, "ETH/USD");
  console.log("Hosted HTTPS cookie, chart feed and report isolation passed across two " + browsers[0].browserType().name() + " browsers");
} finally {
  await Promise.all(browsers.map((browser) => browser.close()));
  proxy.closeAllConnections();
  proxy.close();
  if (child.exitCode == null && !child.signalCode) { child.kill(); await once(child, "exit"); }
  await rm(scratch, { recursive: true, force: true });
}
