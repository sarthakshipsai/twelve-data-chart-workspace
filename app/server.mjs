import { archivedHistory } from "./archived-market.mjs";
import { instrumentParams } from "./instruments.mjs";
import { planStrategy } from "./strategy-planner.mjs";
import { createStrategyRunStore, runStrategy, getStrategyRun } from "./strategy-service.mjs";
import { askChartModel, askResearchModel, createHostedAnalyst } from "./research-model.mjs";
import { normalizeStudy } from "./technical.mjs";
import { intervals } from "./public/chart-tools.js";
import http from "node:http";
import { chartService } from "./chart-service.mjs";
import { connectionPath, createMcpGateway, mcpPath } from "./mcp-gateway.mjs";
import { createHostedWorkspaces, hostedDataRoutes } from "./hosted-workspaces.mjs";
import {
  account,
  replaceKey,
  catalog,
  prepare,
  reserve,
  eligible,
  explorerOperation,
  fault,
  providerEnvironmentFile,
} from "./provider.mjs";
import { readFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, resolve, extname, sep } from "node:path";
import { parseEnv } from "node:util";

const root = dirname(fileURLToPath(import.meta.url)),
  pub = resolve(root, "public");
const cache = new Map();
const cacheCapacity = 64;
let lastKey;
async function configuredKey() {
  let file = "";
  try {
    file = await readFile(providerEnvironmentFile, "utf8");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  return (
    process.env.TWELVE_DATA_API_KEY ||
    parseEnv(file).TWELVE_DATA_API_KEY ||
    ""
  ).trim();
}
const messages = {
  401: "Twelve Data rejected this key.",
  403: "This key does not include the requested data. Check data access.",
  429: "Twelve Data credit limit reached. Try again after your quota resets.",
};
async function query(key, endpoint, params, charge, format, { cache: useCache = true } = {}) {
  const url = new URL("https://api.twelvedata.com/" + endpoint);
  url.search = new URLSearchParams(params);
  url.searchParams.sort();
  const id = key + "|" + url.href,
    hit = useCache && cache.get(id), now = Date.now();
  if (hit && hit.expires > now) {
    cache.delete(id);
    cache.set(id, hit);
    return hit.task;
  }
  charge?.();
  const task = (async () => {
    const res = await fetch(url, {
      headers: { Authorization: "apikey " + key },
      signal: AbortSignal.timeout(18000),
    });
    const data =
      format === "CSV" &&
      res.ok &&
      !res.headers.get("content-type")?.includes("json")
        ? await res.text()
        : await res.json();
    if (!res.ok || data.status === "error") {
      const code = Number(data.code) || res.status;
      throw Object.assign(
        new Error(
          messages[code] || "Twelve Data could not supply this dataset.",
        ),
        { status: code >= 400 && code < 600 ? code : 502 },
      );
    }
    return data;
  })();
  if (!useCache) return task;
  const entry = { task, expires: Infinity };
  cache.delete(id);
  cache.set(id, entry);
  if (cache.size > cacheCapacity) cache.delete(cache.keys().next().value);
  try {
    const data = await task;
    entry.expires =
      params.interval && Object.values(intervals).includes(params.interval)
        ? (Math.floor(now / 60_000) + 1) * 60_000
        : now + 900_000;
    return data;
  } catch (e) {
    if (cache.get(id)?.task === task) cache.delete(id);
    throw e;
  }
}
const types = {
  ".json": "application/json",
  ".html": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
  ".txt": "text/plain",
};
function json(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
}
const publicMode = process.env.PUBLIC_MODE === "1";
const hostedMode = process.env.HOSTED_WORKSPACES === "1";
if (publicMode && hostedMode) throw Error("Set PUBLIC_MODE=0 when HOSTED_WORKSPACES=1.");
const hostedAnalyst = hostedMode ? createHostedAnalyst() : undefined;
const chartDependencies = {
  getKey: configuredKey,
  getPlan: account,
  limit: reserve,
  query,
  archive: archivedHistory,
};
const localWorkspace = hostedMode ? null : { charts: chartService({ ...chartDependencies, publicMode }), activeView: null };
const hosted = hostedMode ? createHostedWorkspaces({
  origin: process.env.HOSTED_ORIGIN,
  create() {
    const charts = chartService({ ...chartDependencies, snapshotLimit: 16, studyLimit: 16, retainedHistory: 1600 });
    const runStore = createStrategyRunStore({ maxRuns: 12, maxCandles: 16000, maxBytes: 4 * 1024 * 1024 });
    const lifetime = new AbortController();
    return { charts, runStore, activeView: null, signal: lifetime.signal, close() {
      lifetime.abort(fault(409, "This hosted workspace has expired."));
      charts.close();
      runStore.close();
    } };
  },
}) : null;

function requestSignal(res, workspace) {
  const client = new AbortController();
  if (res.destroyed) client.abort();
  else res.once("close", () => client.abort());
  return workspace?.signal ? AbortSignal.any([client.signal, workspace.signal]) : client.signal;
}

function readWorkspace({ activeView, charts }) {
  if (!activeView)
    throw fault(409, "Open the local chart to select a viewport.");
  return activeView.searchParams.has("snapshot")
    ? charts.readSavedView(activeView)
    : charts.read(activeView);
}

const mcp = localWorkspace && createMcpGateway({
  publicMode,
  origin: process.env.MCP_PUBLIC_ORIGIN,
  token: process.env.MCP_BEARER_TOKEN,
  readWorkspace: () => readWorkspace(localWorkspace),
  readSessions: localWorkspace.charts.sessions,
  readSnapshot: localWorkspace.charts.getSnapshot,
  readStrategyRun: getStrategyRun,
});

const server = http.createServer(async (req, res) => {
  let finishWork;
  try {
    const url = new URL(req.url, "http://localhost");
    const dynamic = url.pathname.startsWith("/api/") && url.pathname !== "/api/catalog";
    if (hosted) hosted.validate(req, { originRequired: dynamic && req.method !== "GET" });
    if (url.pathname === mcpPath || url.pathname === connectionPath)
      return mcp ? await mcp(req, res, url.pathname) : json(res, 404, { error: "Not found." });
    const host = req.headers.host || "";
    if (
      !publicMode && !hostedMode &&
      (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) ||
        (req.headers.origin && req.headers.origin !== "http://" + host) ||
        req.headers["sec-fetch-site"] === "cross-site")
    )
      return json(res, 403, { error: "Local workspace access only." });
    if (hosted && url.pathname === "/api/key")
      throw fault(403, "The hosted workspace uses a server-managed connection.");
    const workspace = hosted && dynamic ? hosted.acquire(req, res) : localWorkspace;
    const charts = workspace?.charts;
    const getRun = hosted ? workspace?.runStore?.get : getStrategyRun;
    if (hosted && dynamic) {
      const path = url.pathname;
      const expensive = path === "/api/v1/history" ||
        (req.method === "POST" && path !== "/api/v1/workspace" && path !== "/api/v1/workspace/session" && path !== "/api/v1/snapshot");
      if (path === "/api/v1/stream" && req.method === "GET") hosted.track(workspace, res, "stream");
      else if (expensive) finishWork = hosted.track(workspace, res, "work");
    }
    if (hosted && url.pathname === "/api/v1/workspace/session") {
      if (req.method !== "POST") throw fault(405, "Use POST to open the hosted workspace.");
      return json(res, 200, { ready: true });
    }
    if (url.pathname.startsWith("/api/v1/research/")) {
      if (publicMode) throw fault(403, "Strategy research is available on the local workspace.");
      const runLink = /^\/api\/v1\/research\/runs\/([a-f0-9-]{36})$/.exec(url.pathname);
      if (runLink && req.method === "GET") {
        const run = getRun(runLink[1]);
        if (!run) throw fault(404, "This research run has expired.");
        return json(res, 200, run);
      }
      if (!["/api/v1/research/plan", "/api/v1/research/run", "/api/v1/research/chat", "/api/v1/research/chart"].includes(url.pathname))
        throw fault(404, "Unknown research operation.");
      if (req.method !== "POST") throw fault(405, "Use POST for this research operation.");
      if (req.headers["content-type"]?.split(";")[0] !== "application/json") throw fault(415, "Send JSON.");
      const chartRequest = url.pathname.endsWith("/chart");
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > (chartRequest ? 128000 : 24000)) throw fault(413, "Research message is too large.");
        chunks.push(chunk);
      }
      let input;
      try { input = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw fault(400, "Invalid JSON."); }
      if (!input || typeof input !== "object" || Array.isArray(input)) throw fault(400, "Send a research request.");
      const signal = requestSignal(res, workspace);
      if (url.pathname.endsWith("/run"))
        return json(res, 201, await runStrategy(input, { getKey: configuredKey, getPlan: account, query, reserve, archive: archivedHistory, runStore: workspace.runStore, signal }));
      if (url.pathname.endsWith("/plan")) return json(res, 200, await planStrategy(input, signal, hostedAnalyst));
      if (chartRequest) {
        if (typeof input.snapshotId !== "string" || !/^[a-f0-9-]{36}$/.test(input.snapshotId))
          throw fault(400, "Capture a chart before asking Twelve Analyst.");
        const chart = charts.getSnapshot(input.snapshotId);
        const answer = await askChartModel(input, chart, signal, {
          getKey: configuredKey, getPlan: account, query, reserve, model: hostedAnalyst,
          currentMarket: charts.current()?.symbol === chart?.symbol && input.historical !== true,
          scanPatterns: (symbol, selected, options) => charts.patternScan(symbol, selected, { ...options, snapshot: input.snapshotId }),
        });
        return json(res, 200, answer);
      }
      const run = input.runId ? getRun(input.runId) : null;
      if (input.runId && !run) throw fault(404, "This saved run expired. Run it again to discuss its figures.");
      return json(res, 200, await askResearchModel(input, run, signal, hostedAnalyst));
    }
    if (url.pathname === "/api/v1/sessions" && req.method === "GET")
      return json(res, 200, charts.sessions(url.searchParams.get("symbol")));
    if (url.pathname === "/api/v1/indicators" && req.method === "GET") {
      const list = catalog.filter(
        (s) => s.section === "Technical indicators" && s.method === "GET",
      );
      const { plan } = await account(await configuredKey());
      return json(
        res,
        200,
        list.map((s) => ({
          ...s,
          available: eligible(plan, s.plan),
          managed: publicMode,
        })),
      );
    }
    if (url.pathname.startsWith("/api/v1/studies/") && req.method === "GET") {
      const study = charts.getStudy(url.pathname.split("/").at(-1));
      return json(res, study ? 200 : 404, study || { error: "Study expired." });
    }
    if (url.pathname === "/api/v1/history" && req.method === "GET") {
      const symbol = url.searchParams.get("symbol");
      if (charts.current()?.symbol !== symbol)
        throw fault(409, "Connect the selected instrument first.");
      await charts.ensureInterval(
        symbol,
        Number(url.searchParams.get("interval")),
      );
      return json(res, 200, { symbol });
    }
    if (url.pathname === "/api/v1/chart" && req.method === "GET")
      return json(res, 200, charts.read(url));
    if (url.pathname === "/api/v1/stream" && req.method === "GET")
      return charts.subscribe(url, res);
    if (url.pathname === "/api/v1/feed" && req.method === "GET")
      return json(res, 200, {
        provider: charts.current(),
        managed: publicMode,
        ...(hosted && { hosted: true }),
      });
    if (url.pathname === "/api/v1/pattern-scan") {
      if (publicMode) throw fault(403, "Pattern research is available on the local workspace.");
      if (req.method !== "POST") throw fault(405, "Use POST to scan patterns.");
      const params = url.searchParams;
      const selected = (params.get("intervals") ?? "15,60,240,1440").split(",").map(Number);
      const signal = requestSignal(res, workspace);
      try {
        const scan = await charts.patternScan(params.get("symbol"), selected, {
          lookback: params.has("lookback") ? Number(params.get("lookback")) : undefined,
          name: params.get("name"),
          start: params.has("start") ? Number(params.get("start")) : undefined,
          cutoff: params.has("cutoff") ? Number(params.get("cutoff")) : undefined,
          snapshot: params.get("snapshot"),
          signal,
        });
        return json(res, 200, scan);
      } catch (error) {
        if (!signal.aborted) throw error;
        return;
      }
    }
    if (url.pathname === "/api/v1/compare" && req.method === "POST") {
      const extra = (url.searchParams.get("intervals") || "").split(",").map(Number);
      const before = url.searchParams.has("cutoff") ? Number(url.searchParams.get("cutoff")) : undefined;
      const indicator = url.searchParams.get("indicator") ?? undefined;
      return json(res, 201, await charts.compare(url.searchParams.get("snapshot"), extra, { before, indicator }));
    }
    if (url.pathname.startsWith("/api/v1/snapshots/") && req.method === "GET") {
      const snapshot = charts.getSnapshot(url.pathname.split("/").at(-1));
      return json(
        res,
        snapshot ? 200 : 404,
        snapshot || { error: "Snapshot expired or unknown." },
      );
    }
    if (url.pathname === "/api/v1/snapshot" && req.method === "POST")
      return json(res, 201, charts.snapshot(url));
    if (
      publicMode &&
      ((url.pathname.startsWith("/api/") && url.pathname !== "/api/catalog") ||
        req.method !== "GET" ||
        url.searchParams.has("live"))
    )
      return json(res, 403, {
        error: "Provider administration is local-only.",
      });
    if (url.pathname === "/api/v1/workspace") {
      if (req.method === "POST") {
        if (url.searchParams.has("snapshot")) charts.readSavedView(url);
        else charts.read(url);
        workspace.activeView = new URL(url);
        return json(res, 200, { ok: true });
      }
      if (req.method === "GET") return json(res, 200, readWorkspace(workspace));
    }
    if (url.pathname === "/api/v1/connect" && req.method === "POST") {
      const initial = url.searchParams.get("initialInterval");
      const outcome = await charts.connect(
        url.searchParams.get("symbol"),
        url.searchParams.get("daily") === "true",
        initial == null ? undefined : Number(initial),
      );
      const error = outcome?.interval === Number(initial) ? outcome.error : null;
      return json(res, 200, {
        provider: charts.current(),
        ...(error && { initialIntervalError: {
          interval: outcome.interval,
          status: error.status || 502,
          message: error.status ? error.message : "Data request failed. Check the connection and try again.",
        } }),
      });
    }
    if (url.pathname === "/api/v1/disconnect" && req.method === "POST") {
      charts.disconnect();
      return json(res, 200, { ok: true });
    }
    if (url.pathname === "/api/catalog" && req.method === "GET")
      return json(res, 200, hosted ? catalog.filter((operation) => hostedDataRoutes.has(operation.route)) : catalog);
    if (url.pathname === "/api/account" && req.method === "GET") {
      const state = await account(await configuredKey(), { cachedOnly: !hosted && url.searchParams.get("cached") === "1" });
      return json(res, 200, hosted ? { plan: state.plan, hosted: true } : state);
    }
    if (req.method === "POST") {
      if (req.headers["content-type"] !== "application/json")
        throw fault(415, "JSON required.");
      let text = "";
      for await (const chunk of req) {
        text += chunk;
        if (text.length > 64000) throw fault(413, "Request too large.");
      }
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        throw fault(400, "Invalid JSON.");
      }
      if (url.pathname === "/api/key") {
        if (process.env.TWELVE_DATA_API_KEY)
          throw fault(
            409,
            "Update the configured environment variable instead.",
          );
        return json(res, 200, await replaceKey(body.key));
      }
      if (!["/api/run", "/api/v1/indicator"].includes(url.pathname))
        return json(res, 404, { error: "Not found." });
      if (url.pathname === "/api/run") {
        if (hosted && !hostedDataRoutes.has(body?.route))
          throw fault(403, "This operation is unavailable in hosted workspaces.");
        if (hosted && (Number(body?.params?.outputsize) > 1600 ||
            ["symbol", "figi", "isin", "cusip"].some(field => /[,;\r\n]/.test(String(body?.params?.[field] ?? "")))))
          throw fault(400, "Choose one instrument and up to 1,600 observations.");
        if (body?.route === "/batch") {
          if (!Array.isArray(body.items) || !body.items.length || body.items.length > 20)
            throw fault(400, "Provide 1–20 request items.");
          for (const item of body.items) explorerOperation(item?.route, item?.params);
        } else explorerOperation(body?.route, body?.params);
      }
      const key = await configuredKey(),
        { plan } = await account(key);
      if (url.pathname === "/api/v1/indicator") {
        const spec = catalog.find(
          (s) => s.route === body.route && s.section === "Technical indicators",
        );
        if (
          !spec ||
          !Object.values(intervals).includes(body.params?.interval) ||
          body.params.symbol !== charts.current()?.symbol
        )
          throw fault(400, "Select an indicator for the connected chart.");
        const q = prepare(
          spec.route,
          {
            ...body.params,
            ...instrumentParams(body.params.symbol),
            timezone: "UTC",
            format: "JSON",
            order: "asc",
            outputsize: "5000",
          },
          plan,
        );
        const raw = await query(key, q.endpoint, q.params, () =>
          reserve(key, plan, q.cost),
        );
        return json(
          res,
          200,
          charts.storeStudy(normalizeStudy(raw, spec, { ...q.params, symbol: body.params.symbol })),
        );
      }
      if (body.route === "/batch") {
        const queries = body.items.map((x) => prepare(x.route, x.params, plan));
        reserve(
          key,
          plan,
          queries.reduce((a, q) => a + q.cost, 0),
        );
        const batch = Object.fromEntries(
          queries.map((q, i) => [
            "request_" + (i + 1),
            { url: "/" + q.endpoint + "?" + new URLSearchParams(q.params) },
          ]),
        );
        const upstream = await fetch("https://api.twelvedata.com/batch", {
          method: "POST",
          headers: {
            Authorization: "apikey " + key,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(batch),
          signal: AbortSignal.timeout(25000),
        });
        const data = await upstream.json();
        if (!upstream.ok || data.status === "error")
          throw fault(502, "Provider declined the batch.");
        return json(res, 200, { result: data });
      }
      const q = prepare(body.route, body.params, plan);
      if (lastKey !== key) {
        cache.clear();
        lastKey = key;
      }
      return json(res, 200, {
        result: await query(
          key,
          q.endpoint,
          q.params,
          () => reserve(key, plan, q.cost),
          q.params.format?.toUpperCase(),
        ),
      });
    }
    if (req.method !== "GET")
      return json(res, 405, { error: "Unsupported method." });
    const file = resolve(
      pub,
      "." +
        decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname),
    );
    if (!file.startsWith(pub + sep))
      return json(res, 404, { error: "Not found." });
    const metadata = await stat(file);
    if (!metadata.isFile()) return json(res, 404, { error: "Not found." });
    const htmlMarker = hosted && extname(file) === ".html" ? '<meta name="td-hosted-workspace" content="1">' : "";
    const etag = 'W/"' + metadata.size.toString(16) + '-' + Math.max(metadata.mtimeMs, metadata.ctimeMs).toString(16) + (htmlMarker ? '-hosted' : '') + '"';
    const headers = {
      "Content-Type": types[extname(file)] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-cache",
      ETag: etag,
    };
    if (req.headers["if-none-match"]?.split(",").some(tag => tag.trim() === etag)) {
      res.writeHead(304, headers);
      return res.end();
    }
    const bytes = htmlMarker ? (await readFile(file, "utf8")).replace(/<head(?:\s[^>]*)?>/i, "$&" + htmlMarker) : await readFile(file);
    if (htmlMarker) {
      // Theme initialization runs before first paint. Allow those bundled inline
      // scripts by digest, keeping the other scripts and network reads on-origin.
      const bootstrap = [...bytes.matchAll(/<script>([\s\S]*?)<\/script>/gi)].map(([, code]) =>
        "'sha256-" + createHash("sha256").update(code).digest("base64") + "'");
      headers["Content-Security-Policy"] = [
        "default-src 'self'", "script-src 'self' " + bootstrap.join(" "), "connect-src 'self'",
        "style-src 'self' 'unsafe-inline'", "img-src 'self' data: https:", "font-src 'self'",
        "object-src 'none'", "base-uri 'none'", "form-action 'self'",
      ].join("; ");
      headers["Referrer-Policy"] = "same-origin";
    }
    res.writeHead(200, headers);
    res.end(bytes);
  } catch (e) {
    if (res.headersSent || res.destroyed) return res.end();
    const missing = ["ENOENT", "EISDIR", "ENOTDIR"].includes(e.code);
    if (hosted && (e.status === 429 || e.status === 503)) res.setHeader("Retry-After", "60");
    json(res, missing ? 404 : e.status || 502, {
      error: missing
        ? "Not found."
        : e.status
          ? e.message
          : "Data request failed. Check the connection and try again.",
    });
  } finally {
    finishWork?.();
  }
});
server.listen(
  Number(process.env.PORT) || 4182,
  publicMode ? process.env.HOST || "0.0.0.0" : "127.0.0.1",
  async () => {
    console.log(
      "Twelve Data charts listening on port " + server.address().port,
    );
    if (publicMode && process.env.CHART_SYMBOL) {
      try {
        await localWorkspace.charts.connect(process.env.CHART_SYMBOL);
      } catch {
        console.error("Configured provider stream unavailable.");
      }
    }
  },
);
if (hosted) {
  const stop = () => {
    hosted.close();
    server.close();
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
