import { isRecord, rpcFault } from "./chart-agent-tools.mjs";

export const modernVersion = "2026-07-28";
export const legacyVersions = ["2025-11-25", "2025-06-18", "2025-03-26"];
export const protocolVersions = [modernVersion, ...legacyVersions];

const serverInfo = { name: "twelve-data-chart-workspace", version: "1.0.0" };
const capabilities = { tools: {} };
const protocolKey = "io.modelcontextprotocol/protocolVersion";

export function bodyVersion(message) {
  return message?.params?._meta?.[protocolKey];
}

export function isRequest(message) {
  return isRecord(message) && message.jsonrpc === "2.0" && typeof message.method === "string" &&
    (!Object.hasOwn(message, "id") || typeof message.id === "string" || Number.isSafeInteger(message.id));
}

export function rpcError(id, code, message, data) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message, data } };
}

async function dispatch(message, tools, modern) {
  if (message.params !== undefined && !isRecord(message.params))
    throw rpcFault(-32602, "Request parameters must be an object.");
  if (modern) {
    const requested = bodyVersion(message);
    if (requested !== modernVersion)
      throw rpcFault(-32022, "Unsupported protocol version", { supported: protocolVersions, requested });
    if (!isRecord(message.params?._meta?.["io.modelcontextprotocol/clientCapabilities"]))
      throw rpcFault(-32602, "Client capabilities must be supplied in the request metadata.");
  }

  switch (message.method) {
    case "server/discover":
      if (modern) return { supportedVersions: protocolVersions, capabilities };
      break;
    case "initialize":
      if (!modern) {
        const requested = message.params?.protocolVersion;
        return {
          protocolVersion: legacyVersions.includes(requested) ? requested : legacyVersions[0],
          capabilities,
          serverInfo,
        };
      }
      break;
    case "ping":
      if (!modern) return {};
      break;
    case "tools/list": return { tools: tools.list() };
    case "tools/call": return tools.call(message.params);
  }
  throw rpcFault(-32601, "Method not found.");
}

export async function handleRpc(message, tools, modern = bodyVersion(message) !== undefined) {
  if (!isRequest(message)) return rpcError(null, -32600, "Invalid JSON-RPC request.");
  if (!Object.hasOwn(message, "id")) return null;
  try {
    const result = await dispatch(message, tools, modern);
    if (modern) {
      result.resultType = "complete";
      result._meta = { "io.modelcontextprotocol/serverInfo": serverInfo };
    }
    return { jsonrpc: "2.0", id: message.id, result };
  } catch (error) {
    return Number.isInteger(error.code)
      ? rpcError(message.id, error.code, error.message, error.data)
      : rpcError(message.id, -32603, "Could not read the requested chart context.");
  }
}
