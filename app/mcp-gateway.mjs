import { createHash, timingSafeEqual } from "node:crypto";
import { chartAgentTools, maxRequestBytes } from "./chart-agent-tools.mjs";
import { bodyVersion, handleRpc, isRequest, modernVersion, protocolVersions, rpcError } from "./chart-agent-protocol.mjs";

export const mcpPath = "/mcp";
export const connectionPath = "/api/v1/agent-connection";
const bodyTimeoutMs = 5_000;
const localHost = /^(127\.0\.0\.1|localhost)(?::\d+)?$/i;
const digest = (value) => createHash("sha256").update(value).digest();
const utf8 = new TextDecoder("utf-8", { fatal: true });

function publicOrigin(value) {
  const url = URL.parse(value || "");
  if (url?.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash)
    return null;
  return url;
}

function send(res, status, data, headers = {}) {
  res.writeHead(status, {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...(data === undefined ? {} : { "Content-Type": "application/json" }),
    ...headers,
  });
  res.end(data === undefined ? undefined : JSON.stringify(data));
}

function readMessage(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    const timer = setTimeout(() => finish({ status: 408, error: "MCP request body timed out." }), bodyTimeoutMs);
    timer.unref();
    function finish(error) {
      clearTimeout(timer);
      req.off("data", receive);
      req.off("end", finish);
      req.off("close", disconnected);
      if (error) {
        req.resume();
        reject(error);
        return;
      }
      try {
        resolve(JSON.parse(utf8.decode(Buffer.concat(chunks, bytes))));
      } catch {
        reject({ status: 400, error: "Invalid JSON.", code: -32700 });
      }
    }
    function receive(chunk) {
      bytes += chunk.length;
      if (bytes > maxRequestBytes) finish({ status: 413, error: "MCP request body is too large." });
      else chunks.push(chunk);
    }
    function disconnected() {
      finish({ status: 400, error: "MCP request body was interrupted." });
    }
    req.on("data", receive);
    req.once("end", finish);
    req.once("close", disconnected);
  });
}

function acceptsMcp(value) {
  const types = (value || "").toLowerCase().split(",").map((item) => item.split(";", 1)[0].trim());
  return types.includes("application/json") && types.includes("text/event-stream");
}

function headerName(value) {
  const match = /^=\?base64\?([A-Za-z0-9+/]+=*)\?=$/.exec(value || "");
  if (!match) return value;
  const decoded = Buffer.from(match[1], "base64");
  try {
    return decoded.toString("base64") === match[1] ? utf8.decode(decoded) : null;
  } catch {
    return null;
  }
}

export function createMcpGateway({ publicMode, origin, token, ...readers }) {
  const configuredOrigin = publicOrigin(origin);
  const tokenHash = typeof token === "string" && /^[A-Za-z0-9._~+/-]{32,256}=*$/.test(token) ? digest(token) : null;
  const enabled = !publicMode || Boolean(configuredOrigin && tokenHash);

  return async function handleMcp(req, res, pathname) {
    const host = req.headers.host || "";
    const requestOrigin = req.headers.origin;
    const base = publicMode ? configuredOrigin : localHost.test(host) && URL.parse(`http://${host}`);
    if (
      (!publicMode && (!base || !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress))) ||
      (publicMode && configuredOrigin && host.toLowerCase() !== configuredOrigin.host) ||
      (requestOrigin !== undefined && requestOrigin !== base?.origin) ||
      req.headers["sec-fetch-site"] === "cross-site"
    ) return send(res, 403, { error: "Untrusted chart workspace origin." });

    if (pathname === connectionPath) {
      if (req.method !== "GET") return send(res, 405, undefined, { Allow: "GET" });
      return send(res, 200, {
        enabled,
        endpoint: mcpPath,
        transport: "streamable-http",
        scope: publicMode ? "saved-snapshot" : "workspace",
        auth: publicMode ? "bearer" : "none",
        protocolVersions,
      });
    }

    if (!enabled) return send(res, 404, { error: "MCP is disabled on this deployment." });
    if (publicMode) {
      const presented = /^Bearer ([A-Za-z0-9._~+/-]+[=]*)$/i.exec(req.headers.authorization || "");
      if (!presented || !timingSafeEqual(tokenHash, digest(presented[1])))
        return send(res, 401, { error: "Bearer authentication required." }, { "WWW-Authenticate": "Bearer" });
    }
    if (req.method !== "POST") return send(res, 405, undefined, { Allow: "POST" });
    if (!acceptsMcp(req.headers.accept))
      return send(res, 406, { error: "Accept application/json and text/event-stream." });
    if (req.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json")
      return send(res, 415, { error: "Content-Type must be application/json." });
    if (Number(req.headers["content-length"]) > maxRequestBytes)
      return send(res, 413, { error: "MCP request body is too large." }, { Connection: "close" });

    let message;
    try {
      message = await readMessage(req);
    } catch ({ status, error, code }) {
      if (res.destroyed) return;
      return send(res, status, rpcError(null, code ?? -32600, error), { Connection: "close" });
    }
    if (!isRequest(message)) return send(res, 400, rpcError(null, -32600, "Invalid JSON-RPC request."));

    const version = req.headers["mcp-protocol-version"];
    const declared = bodyVersion(message);
    const modern = version === modernVersion || declared !== undefined || message.method === "server/discover";
    if (modern && Object.hasOwn(message, "id")) {
      const name = message.method === "resources/read" ? message.params?.uri : message.params?.name;
      const needsName = ["tools/call", "resources/read", "prompts/get"].includes(message.method);
      if (
        typeof declared !== "string" || version !== declared ||
        req.headers["mcp-method"] !== message.method ||
        (needsName && (typeof name !== "string" || headerName(req.headers["mcp-name"]) !== name))
      ) return send(res, 400, rpcError(message.id, -32020, "MCP request headers must match the request body."));
    } else if (version !== undefined && !protocolVersions.includes(version)) {
      return send(res, 400, rpcError(message.id, -32602, "Unsupported MCP-Protocol-Version.", { supported: protocolVersions }));
    }

    const origins = publicMode ? [base.origin] : [base.origin, `http://${base.hostname === "localhost" ? "127.0.0.1" : "localhost"}${base.port ? ":" + base.port : ""}`];
    const tools = chartAgentTools(publicMode
      ? { readSnapshot: readers.readSnapshot, origins }
      : { ...readers, origins });
    const response = await handleRpc(message, tools, modern);
    if (response === null) return send(res, 202);
    const code = response.error?.code;
    const status = modern && code === -32601 ? 404 : code === -32022 ? 400 : 200;
    return send(res, status, response);
  };
}
