import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { createHostedWorkspaces } from "../hosted-workspaces.mjs";

const origin = "https://market-workspace.example";
const host = new URL(origin).host;

function hostRequest(cookie) {
  return { headers: { host, origin, ...(cookie ? { cookie } : {}) }, socket: { remoteAddress: "127.0.0.1" } };
}

function response() {
  const res = new EventEmitter();
  res.headers = {};
  res.setHeader = (key, value) => { res.headers[key] = value; };
  return res;
}

test("hosted sessions rate limit stream and work concurrency, and expire without recycling a token", () => {
  let clock = 0, closed = 0;
  const hosted = createHostedWorkspaces({ origin, maxSessions: 2, idleMs: 1000, now: () => clock,
    create: () => ({ close() { closed++; } }) });
  try {
    const a = response(), first = hosted.acquire(hostRequest(), a);
    const token = a.headers["Set-Cookie"].split(";")[0];
    assert.match(a.headers["Set-Cookie"], /^__Host-td-workspace=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax;/);
    assert.equal(hosted.acquire(hostRequest(token), response()), first);
    const streams = [response(), response(), response()];
    streams.forEach((res) => hosted.track(first, res, "stream"));
    assert.throws(() => hosted.track(first, response(), "stream"), { status: 429 });
    streams[0].emit("close");
    hosted.track(first, response(), "stream");
    const requests = [response(), response(), response()];
    const finish = requests.map((res) => hosted.track(first, res, "work"));
    assert.throws(() => hosted.track(first, response(), "work"), { status: 429 });
    requests[0].emit("close");
    assert.throws(() => hosted.track(first, response(), "work"), { status: 429 });
    finish[0]();
    finish[0]();
    const replacement = hosted.track(first, response(), "work");
    assert.throws(() => hosted.track(first, response(), "work"), { status: 429 });
    replacement();
    finish.slice(1).forEach((release) => release());
    assert.notEqual(hosted.acquire(hostRequest(), response()), first);
    assert.throws(() => hosted.acquire(hostRequest(), response()), { status: 503 });
    assert.throws(() => hosted.validate({ headers: { host, origin: "https://elsewhere.example" } }), { status: 403 });
    assert.throws(() => hosted.validate({ headers: { host } }, { originRequired: true }), { status: 403 });
    assert.throws(() => createHostedWorkspaces({ origin: "http://invalid.example" }));
    clock = 1001;
    const next = response();
    assert.notEqual(hosted.acquire(hostRequest(token), next), first);
    assert.notEqual(next.headers["Set-Cookie"].split(";")[0], token);
    assert.equal(closed, 2);
  } finally { hosted.close(); }
  assert.equal(closed, 3);
});

test("expiring hosted sessions closes their services without prematurely freeing shared work", () => {
  let clock = 0, closed = 0;
  const hosted = createHostedWorkspaces({ origin, maxSessions: 7, idleMs: 1000, now: () => clock,
    create: () => ({ close() { closed++; } }) });
  try {
    const sessions = Array.from({ length: 6 }, () => hosted.acquire(hostRequest(), response()));
    const held = sessions.flatMap((workspace) => Array.from({ length: 3 }, () => hosted.track(workspace, response(), "work")));
    clock = 1001;
    const fresh = hosted.acquire(hostRequest(), response());
    assert.equal(closed, 6);
    assert.throws(() => hosted.track(fresh, response(), "work"), { status: 503 });
    held[0]();
    hosted.track(fresh, response(), "work")();
    held.slice(1).forEach((finish) => finish());
  } finally { hosted.close(); }
  assert.equal(closed, 7);
});

async function freePort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  return port;
}

test("actual hosted server isolates feeds, workspace, studies, snapshots and report IDs", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "td-hosted-test-"));
  const port = await freePort();
  const started = join(dir, "chart-model-started");
  const released = join(dir, "chart-model-released");
  await writeFile(join(dir, "codex"), `#!/usr/bin/env node
const { access, writeFile } = await import("node:fs/promises");
const { setTimeout: delay } = await import("node:timers/promises");
let input = "";
for await (const chunk of process.stdin) input += chunk;
const { question, evidence, request: draft } = JSON.parse(input.split("\\n\\n").at(-1));
let text = draft ? JSON.stringify({ question: "Which holding period should I use?" }) : question;
if (evidence?.symbol) {
  await writeFile(${JSON.stringify(started)}, "");
  let unblocked = false;
  for (let attempt = 0; attempt < 500 && !unblocked; attempt++) {
    unblocked = await access(${JSON.stringify(released)}).then(() => true, () => false);
    if (!unblocked) await delay(10);
  }
  if (!unblocked) process.exit(1);
  text = JSON.stringify({ title: evidence.symbol, body: question, facts: [] });
}
console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text } }));
`, { mode: 0o700 });
  const child = spawn(process.execPath, ["--import", new URL("./fixtures/hosted-provider.mjs", import.meta.url).href, "server.mjs"], {
    cwd: new URL("../", import.meta.url), stdio: ["ignore", "pipe", "pipe", "ipc"], env: { ...process.env, HOSTED_WORKSPACES: "1", PUBLIC_MODE: "0",
      PATH: [dir, dirname(process.execPath)].join(delimiter),
      HOSTED_ORIGIN: origin, PORT: String(port), TWELVE_DATA_API_KEY: "hosted-fixture-key", TWELVE_DATA_ENV_FILE: join(dir, ".env"), TWELVE_DATA_ACCOUNT_CACHE_FILE: join(dir, "account.json") },
  });
  let diagnostics = "";
  child.stderr.on("data", (chunk) => { diagnostics += chunk; });
  t.after(async () => {
    if (child.exitCode == null && !child.signalCode) { child.kill(); await once(child, "exit"); }
    await rm(dir, { recursive: true, force: true });
  });
  await Promise.race([once(child.stdout, "data"), once(child, "exit").then(() => { throw Error(diagnostics || "Server did not start."); })]);
  const visitor = () => {
    let cookie;
    return async (path, body, options = {}) => {
      const { response, text } = await new Promise((resolve, reject) => {
        const headers = { host, ...(cookie && { cookie }), ...(body !== undefined && { origin, "content-type": "application/json" }), ...options.headers };
        const claim = request({ hostname: "127.0.0.1", port, path, method: body === undefined ? "GET" : "POST", headers }, (response) => {
          let text = "";
          response.setEncoding("utf8");
          response.on("data", (chunk) => { text += chunk; });
          response.on("end", () => resolve({ response, text }));
          response.on("error", reject);
        });
        claim.on("error", reject);
        claim.end(body !== undefined ? JSON.stringify(body) : undefined);
      });
      const next = response.headers["set-cookie"]?.[0];
      if (next) cookie = next.split(";")[0];
      const data = response.headers["content-type"]?.includes("application/json") ? JSON.parse(text) : text;
      return { status: response.statusCode, data, cookie, headers: response.headers };
    };
  };
  const a = visitor(), b = visitor();
  const html = await a("/");
  assert.match(html.data, /td-hosted-workspace/);
  assert.equal(html.cookie, undefined);
  assert.equal((await a("/app.css")).cookie, undefined);
  assert.equal((await a("/api/catalog")).data.some(({ route }) => ["/batch", "/api_usage"].includes(route)), false);
  const [aa, bb] = await Promise.all([a("/api/v1/workspace/session", {}), b("/api/v1/workspace/session", {})]);
  assert.notEqual(aa.cookie, bb.cookie);
  assert.match(aa.headers["set-cookie"][0], /Secure; HttpOnly; SameSite=Lax/);
  assert.equal((await a("/api/v1/connect?symbol=BTC%2FUSD", {})).data.provider.symbol, "BTC/USD");
  assert.equal((await b("/api/v1/connect?symbol=ETH%2FUSD", {})).data.provider.symbol, "ETH/USD");
  const btc = "symbol=BTC%2FUSD&interval=1";
  const eth = "symbol=ETH%2FUSD&interval=1";
  const chart = (await a("/api/v1/chart?" + btc)).data;
  assert.equal(chart.symbol, "BTC/USD");
  assert.equal((await b("/api/v1/chart?" + btc)).status, 409);
  assert.equal((await b("/api/v1/feed")).data.provider.symbol, "ETH/USD");
  assert.equal((await a("/api/v1/workspace?" + btc, {})).status, 200);
  assert.equal((await b("/api/v1/workspace")).status, 409);
  assert.equal((await b("/api/v1/workspace?" + eth, {})).status, 200);
  assert.equal((await b("/api/v1/workspace")).data.symbol, "ETH/USD");
  assert.equal((await a("/api/v1/workspace")).data.symbol, "BTC/USD");
  const snap = await a("/api/v1/snapshot?" + btc + "&revision=" + chart.revision, {});
  assert.equal(snap.status, 201);
  const snapshot = snap.data.id;
  assert.equal((await a("/api/v1/snapshots/" + snapshot)).status, 200);
  assert.equal((await b("/api/v1/snapshots/" + snapshot)).status, 404);
  assert.equal((await b("/api/v1/compare?snapshot=" + snapshot + "&intervals=15", {})).status, 404);
  assert.equal((await b("/api/v1/research/chart", { snapshotId: snapshot, question: "Unknown snapshot" })).status, 404);
  let chartSettled;
  const chartReply = a("/api/v1/research/chart", { snapshotId: snapshot, question: "Read the first visitor’s chart" })
    .then(reply => { chartSettled = reply; return reply; });
  let modelStarted = false;
  for (let attempt = 0; attempt < 500 && !modelStarted && !chartSettled; attempt++) {
    modelStarted = await access(started).then(() => true, () => false);
    if (!modelStarted) await delay(10);
  }
  assert.ok(modelStarted, "The first visitor should start the native runner. " + (chartSettled?.data?.error || ""));
  let secondFinished = false;
  const chatReply = b("/api/v1/research/chat", { consent: true, question: "Explain risk to the second visitor" })
    .then(reply => { secondFinished = true; return reply; });
  let planningFinished = false;
  const planReply = b("/api/v1/research/plan", { question: "Help prepare a custom Apple backtest" })
    .then(reply => { planningFinished = true; return reply; });
  await delay(125);
  assert.equal(secondFinished, false, "The second visitor should wait behind the chart question");
  assert.equal(planningFinished, false, "Fallback planning should share the same model queue");
  await writeFile(released, "");
  const [answeredChart, answeredChat, answeredPlan] = await Promise.all([chartReply, chatReply, planReply]);
  assert.equal(answeredChart.status, 200);
  assert.equal(answeredChart.data.title, "BTC/USD");
  assert.equal(answeredChart.data.body, "Read the first visitor’s chart");
  assert.equal(answeredChat.status, 200);
  assert.equal(answeredChat.data.text, "Explain risk to the second visitor");
  assert.equal(answeredPlan.status, 200);
  assert.equal(answeredPlan.data.question, "Which holding period should I use?");
  const study = await a("/api/v1/indicator", { route: "/rsi", params: { symbol: "BTC/USD", interval: "1min" } });
  assert.equal(study.status, 200);
  assert.equal((await a("/api/v1/studies/" + study.data.id)).status, 200);
  assert.equal((await b("/api/v1/studies/" + study.data.id)).status, 404);
  const marketPlan = (symbol) => ({ mode: "backtest", strategy: "channel", symbols: [symbol], interval: 1440, bars: 30, feeBps: 0 });
  const [runA, runB] = await Promise.all([a("/api/v1/research/run", marketPlan("BTC/USD")), b("/api/v1/research/run", marketPlan("ETH/USD"))]);
  assert.equal(runA.status, 201);
  assert.equal(runB.status, 201);
  assert.notEqual(runA.data.id, runB.data.id);
  assert.equal((await a("/api/v1/research/runs/" + runA.data.id)).data.rows[0].symbol, "BTC/USD");
  assert.equal((await b("/api/v1/research/runs/" + runB.data.id)).data.rows[0].symbol, "ETH/USD");
  assert.equal((await b("/api/v1/research/runs/" + runA.data.id)).status, 404);
  assert.equal((await a("/api/v1/research/runs/" + runB.data.id)).status, 404);
  assert.equal((await b("/api/v1/research/chat", { question: "Read that result", runId: runA.data.id })).status, 404);
  assert.equal((await b("/api/v1/agent-connection")).status, 404);
  assert.equal((await a("/mcp", {})).status, 404);
  assert.equal((await b("/api/key", { key: "remote-change" })).status, 403);
  assert.equal((await b("/api/run", { route: "/batch", items: [{}] })).status, 403);
  assert.equal((await b("/api/run", { route: "/api_usage", params: {} })).status, 403);
  assert.deepEqual((await a("/api/account")).data, { plan: "pro", hosted: true });

  const known = ["HOLDA", "HOLDB", "HOLDC"];
  const heldSymbols = new Set();
  const heldReady = Promise.withResolvers();
  const unexpected = [];
  child.on("message", ({ heldHistory, unexpectedHistory }) => {
    if (heldHistory) heldSymbols.add(heldHistory);
    if (unexpectedHistory) unexpected.push(unexpectedHistory);
    if (heldSymbols.size === known.length) heldReady.resolve();
  });
  const inFlight = known.map((symbol) => {
    const req = request({ hostname: "127.0.0.1", port, path: "/api/v1/research/run", method: "POST",
      headers: { host, origin, cookie: aa.cookie, "content-type": "application/json" } });
    req.on("error", () => {});
    req.end(JSON.stringify({ ...marketPlan(symbol), symbols: [symbol, "NEVER"] }));
    return req;
  });
  const readinessTimer = setTimeout(() => heldReady.reject(Error("Held provider requests did not start.")), 5000);
  try { await heldReady.promise; } finally { clearTimeout(readinessTimer); }
  const disconnected = inFlight.map((req) => once(req, "close").catch(() => {}));
  inFlight.forEach((req) => req.destroy());
  await Promise.all(disconnected);
  // Wait for the server to observe the client closes. A read entitlement still
  // belongs to each request until its shared provider promise actually settles.
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal((await a("/api/v1/research/run", marketPlan("BTC/USD"))).status, 429);
  known.forEach((symbol) => child.send({ release: symbol }));
  let recovered;
  for (let attempt = 0; attempt < 8; attempt++) {
    recovered = await a("/api/v1/research/run", marketPlan("BTC/USD"));
    if (recovered.status === 201) break;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  assert.equal(recovered.status, 201);
  assert.deepEqual(unexpected, []);
  assert.equal((await a("/api/v1/disconnect", {}, { headers: { origin: "https://elsewhere.example" } })).status, 403);
  assert.equal((await a("/api/v1/disconnect", {}, { headers: { origin: "" } })).status, 403);
  assert.equal((await a("/api/v1/disconnect", {})).status, 200);
  assert.equal((await b("/api/v1/feed")).data.provider.symbol, "ETH/USD");
});
