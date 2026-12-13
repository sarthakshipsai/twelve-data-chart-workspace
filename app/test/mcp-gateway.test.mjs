import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { once } from "node:events";
import { connectionPath, createMcpGateway, mcpPath } from "../mcp-gateway.mjs";
import { maxRequestBytes } from "../chart-agent-tools.mjs";

const id = "11111111-1111-4111-8111-111111111111";
const candle = { time: 60, close: 7 };
const snapshot = { candles: [candle], intervalMinutes: 1, displayZone: "Asia/Dubai" };
const hostedOrigin = "https://workspace.example.test";
const token = "fixture-token".repeat(3);
const accept = "application/json, text/event-stream";
const rpc = (method, params, id = 1) => ({ jsonrpc: "2.0", id, method, params });
const decode = (body) => JSON.parse(body.result.content[0].text);

function sendRaw(url, options = {}) {
  return new Promise((resolve, reject) => {
    const req = request(url, options, async (res) => {
      try {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve(new Response(chunks.length ? Buffer.concat(chunks) : null, {
          status: res.statusCode, headers: res.headers,
        }));
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
    req.end(options.body);
  });
}

async function serve(t, options = {}) {
  const reads = [];
  const gateway = createMcpGateway({
    readWorkspace() { reads.push("workspace"); return snapshot; },
    readSessions(symbol) { reads.push(symbol); return { symbol }; },
    readSnapshot(calledId) { reads.push(calledId); return calledId === id ? snapshot : undefined; },
    readStrategyRun(calledId) { reads.push(calledId); return calledId === id ? { id, kind: "backtest" } : null; },
    ...options,
  });
  const server = createServer((req, res) => gateway(req, res, req.url));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (message, headers = {}) => (headers.Host ? sendRaw : fetch)(base + mcpPath, {
    method: "POST",
    headers: { Accept: accept, "Content-Type": "application/json", ...headers },
    body: JSON.stringify(message),
  });
  return { base, call, reads };
}

test("loopback MCP completes the legacy HTTP handshake and serves all four read-only tools", async (t) => {
  const { base, call, reads } = await serve(t);
  const connection = await fetch(base + connectionPath);
  assert.equal(connection.headers.get("cache-control"), "no-store");
  assert.deepEqual(await connection.json(), {
    enabled: true, endpoint: mcpPath, transport: "streamable-http", scope: "workspace", auth: "none",
    protocolVersions: ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"],
  });
  const init = await call(rpc("initialize", {
    protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "fixture", version: "1" },
  }));
  assert.equal(init.status, 200);
  assert.equal(init.headers.has("mcp-session-id"), false);
  assert.equal((await init.json()).result.protocolVersion, "2025-11-25");
  const version = { "MCP-Protocol-Version": "2025-11-25" };
  const initialized = await call({ jsonrpc: "2.0", method: "notifications/initialized" }, version);
  assert.equal(initialized.status, 202);
  assert.equal(await initialized.text(), "");
  const listed = await (await call(rpc("tools/list"), version)).json();
  assert.deepEqual(listed.result.tools.map(({ name }) => name), [
    "read_visible_chart", "read_market_sessions", "read_chart_snapshot", "read_strategy_run",
  ]);
  assert.ok(listed.result.tools.every(({ annotations }) => annotations.readOnlyHint));
  const invoke = async (name, args) => (await call(rpc("tools/call", { name, arguments: args }), version)).json();
  assert.deepEqual(decode(await invoke("read_visible_chart")), snapshot);
  assert.deepEqual(decode(await invoke("read_market_sessions", { symbol: "BTC/USD" })), { symbol: "BTC/USD" });
  assert.deepEqual(decode(await invoke("read_strategy_run", { id })), { id, kind: "backtest" });
  const link = `/?snapshot=${id}&reading=note&anchor=60&note=Retest`;
  assert.equal(decode(await invoke("read_chart_snapshot", { url: base + link })).analystDrawing.callout.title, "Retest");
  assert.deepEqual(snapshot, { candles: [candle], intervalMinutes: 1, displayZone: "Asia/Dubai" });
  assert.equal((await invoke("read_chart_snapshot", { url: hostedOrigin + link })).error.code, -32602);
  assert.deepEqual(reads, ["workspace", "BTC/USD", id, id]);
  assert.equal((await fetch(base + mcpPath, { headers: { Accept: "text/event-stream" } })).status, 405);
});

test("modern MCP discovery, calls, and version/header errors stay stateless", async (t) => {
  const { call } = await serve(t);
  async function modern(method, params = {}, version = "2026-07-28", headers = {}) {
    return call(rpc(method, {
      ...params,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": version,
        "io.modelcontextprotocol/clientCapabilities": {},
      },
    }), { "MCP-Protocol-Version": version, "Mcp-Method": method, ...headers });
  }
  const discovered = await (await modern("server/discover")).json();
  assert.equal(discovered.result.resultType, "complete");
  assert.equal(discovered.result.supportedVersions[0], "2026-07-28");
  assert.equal(discovered.result._meta["io.modelcontextprotocol/serverInfo"].name, "twelve-data-chart-workspace");
  const params = { name: "read_chart_snapshot", arguments: { id } };
  const called = await modern("tools/call", params, "2026-07-28", { "Mcp-Name": params.name });
  assert.equal(called.status, 200);
  assert.deepEqual(decode(await called.json()), snapshot);
  const mismatch = await modern("tools/call", params, "2026-07-28", { "Mcp-Name": "read_visible_chart" });
  assert.equal(mismatch.status, 400);
  assert.equal((await mismatch.json()).error.code, -32020);
  const unsupported = await modern("tools/list", {}, "2099-01-01");
  assert.equal(unsupported.status, 400);
  assert.equal((await unsupported.json()).error.code, -32022);
  const unknown = await modern("resources/list");
  assert.equal(unknown.status, 404);
  assert.equal((await unknown.json()).error.code, -32601);
});

test("bad local origins, MIME types, payloads and versions do not invoke chart reads", async (t) => {
  const { base, call, reads } = await serve(t);
  const tool = rpc("tools/call", { name: "read_visible_chart" });
  assert.equal((await call(tool, { Origin: hostedOrigin })).status, 403);
  assert.equal((await call(tool, { Host: "workspace.example.test" })).status, 403);
  assert.equal((await call(tool, { "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.equal((await call(tool, { Accept: "application/json" })).status, 406);
  assert.equal((await call(tool, { "Content-Type": "text/plain" })).status, 415);
  assert.equal((await call([tool])).status, 400);
  assert.equal((await call(tool, { "MCP-Protocol-Version": "invalid" })).status, 400);
  assert.equal((await call({ ...tool, padding: "0".repeat(maxRequestBytes) })).status, 413);
  assert.equal((await fetch(base + mcpPath, {
    method: "POST", headers: { Accept: accept, "Content-Type": "application/json" }, body: "{",
  })).status, 400);
  const streamed = await new Promise((resolve, reject) => {
    const req = request(base + mcpPath, {
      method: "POST", headers: { Accept: accept, "Content-Type": "application/json" },
    }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    });
    req.on("error", reject);
    req.write("0".repeat(maxRequestBytes));
    req.end("0");
  });
  assert.equal(streamed, 413);
  assert.deepEqual(reads, []);
});

test("hosted MCP requires opt-in, authorizes the configured origin and exposes only named snapshots", async (t) => {
  const disabled = await serve(t, { publicMode: true, origin: hostedOrigin });
  const host = new URL(hostedOrigin).host;
  const disabledStatus = await sendRaw(disabled.base + connectionPath, { headers: { Host: host } });
  assert.equal((await disabledStatus.json()).enabled, false);
  assert.equal((await disabled.call(rpc("tools/list"), { Host: host })).status, 404);

  const { base, call, reads } = await serve(t, { publicMode: true, origin: hostedOrigin, token });
  const connection = await sendRaw(base + connectionPath, { headers: { Host: host, Origin: hostedOrigin } });
  const meta = await connection.json();
  assert.equal(meta.enabled, true);
  assert.equal(meta.scope, "saved-snapshot");
  assert.equal(meta.auth, "bearer");
  assert.equal(JSON.stringify(meta).includes(token), false);
  const denied = await call(rpc("tools/list"), { Host: host });
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get("www-authenticate"), "Bearer");
  const authorized = { Host: host, Authorization: "Bearer " + token };
  assert.equal((await call(rpc("tools/list"), { ...authorized, Origin: "https://other.example.test" })).status, 403);
  assert.equal((await call(rpc("tools/list"), { ...authorized, Host: "other.example.test" })).status, 403);
  const listed = await (await call(rpc("tools/list"), authorized)).json();
  assert.deepEqual(listed.result.tools.map(({ name }) => name), ["read_chart_snapshot"]);
  for (const name of ["read_visible_chart", "read_market_sessions", "read_strategy_run"]) {
    const blocked = await call(rpc("tools/call", { name, arguments: { id } }), authorized);
    assert.equal((await blocked.json()).error.code, -32602);
  }
  const saved = await call(rpc("tools/call", {
    name: "read_chart_snapshot", arguments: { url: hostedOrigin + "/?snapshot=" + id },
  }), authorized);
  assert.deepEqual(decode(await saved.json()), snapshot);
  assert.deepEqual(reads, [id]);
});
