// Read-only MCP stdio bridge for the running local chart desk.
import { createInterface } from "node:readline";
import { chartAgentTools, maxRequestBytes } from "./chart-agent-tools.mjs";
import { handleRpc, rpcError } from "./chart-agent-protocol.mjs";

const port = Number(process.env.PORT) || 4182;
const endpoint = new URL(`http://127.0.0.1:${port}`).origin;
const ports = process.env.PORT ? [port] : [4182, 4183, 4184];
const origins = [...new Set([
  endpoint,
  ...ports.flatMap((p) => ["127.0.0.1", "localhost"].map((host) => new URL(`http://${host}:${p}`).origin)),
])];

async function read(path, origin = endpoint) {
  // Only a validated saved link can choose a different supported loopback port.
  const response = await fetch(origin.replace("http://localhost", "http://127.0.0.1") + path, {
    signal: AbortSignal.timeout(5_000),
    redirect: "error",
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(Error(data.error || "Chart context is unavailable."), { status: response.status });
  return data;
}

const tools = chartAgentTools({
  origins,
  readWorkspace: () => read("/api/v1/workspace"),
  readSessions: (symbol) => read("/api/v1/sessions?symbol=" + encodeURIComponent(symbol)),
  readSnapshot: (id, origin) => read("/api/v1/snapshots/" + id, origin),
  readStrategyRun: (id) => read("/api/v1/research/runs/" + id),
});

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let response;
  if (Buffer.byteLength(line) > maxRequestBytes) {
    response = rpcError(null, -32600, "MCP request body is too large.");
  } else {
    try {
      response = await handleRpc(JSON.parse(line), tools);
    } catch {
      response = rpcError(null, -32700, "Invalid JSON.");
    }
  }
  if (response) process.stdout.write(JSON.stringify(response) + "\n");
}
