import { instrumentArtwork, loadInstrumentArtwork } from "./instrument-art.js";

const $ = (id) => document.getElementById(id);
const paths = {
  send: "M12 20V4m-7 7 7-7 7 7",
  microphone:
    "M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM6 11v1a6 6 0 0 0 12 0v-1M12 18v3m-3 0h6",
  ruler: "m3 16 13-13 5 5L8 21z M7 13l2 2m1-5 2 2m1-5 2 2",
  star: "m12 3 2.8 5.7 6.3.9-4.6 4.5 1.1 6.3-5.6-3-5.6 3 1.1-6.3L3 9.6l6.2-.9z",
  sidebar: "M3 4h18v16H3z M9 4v16",
  down: "m6 9 6 6 6-6",
  search: "M16 16l5 5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
  share: "M12 15V3m-4 4 4-4 4 4 M6 11H4v10h16V11h-2",
  chat: "M3 4h18v13H9l-6 4z M7 9h10m-10 4h6",
  table: "M3 4h18v16H3z M3 9h18M3 14h18M10 9v11",
  hollow: "M6 2v4m0 9v6M3 6h6v9H3zM17 4v6m0 6v6m-3-12h6v6h-6z",
  heikin: "M5 14V6m-2 4h4v6H3zM12 13V3m-2 4h4v6h-4zM19 11V1m-2 3h4v6h-4z",
  bars: "M6 4v16m-4-9h4m0 3h4M17 2v17m-4-10h4m0-3h4",
  hlc: "M5 5v15m0-7h4M12 3v13m0-6h4M19 5v13m0-8h3",
  area: "m2 16 6-7 5 4 8-10v17H2z",
  chart: "M3 4v16h18 M7 14l4-5 4 3 5-7",
  bookmark: "M6 4h12v17l-6-4-6 4z",
  data: "M4 5c0-4 16-4 16 0s-16 4-16 0zm0 0v13c0 4 16 4 16 0V5 M4 11c0 4 16 4 16 0",
  info: "M12 10v6 M12 7h.01 M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0",
  sun: "M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5 M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0",
  moon: "M20 14a8.5 8.5 0 0 1-10-11 9 9 0 1 0 10 11z",
  calendar: "M4 5h16v16H4z M8 3v5m8-5v5M4 10h16",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z M12 7v5l3 2",
  play: "M7 4l13 8-13 8z",
  pause: "M8 5v14m8-14v14",
  chev: "m9 5 7 7-7 7",
  close: "m6 6 12 12M18 6 6 18",
  candles: "M6 2v4m0 8v6M4 6h4v8H4zM16 4v5m0 7v6m-2-13h4v7h-4z",
  line: "m2 16 5-7 5 4 8-10",
  check: "m4 12 5 5L20 6",
  lock: "M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3",
  code: "m8 7-5 5 5 5m8-10 5 5-5 5m-3-13-3 16",
  settings:
    "M4 7h5m5 0h6M4 17h10m5 0h1 M14 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zm5 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z",
};
export const icon = (k) =>
  '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="' +
  paths[k] +
  (k === "candles" ? '" fill="currentColor"/></svg>' : '"/></svg>');
export const esc = (x) =>
  String(x ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
// The chart remains usable in an embedded or private browser that denies storage.
const sessionPreferences = new Map();
export const browserPrefs = {
  getItem(key) {
    if (sessionPreferences.has(key)) return sessionPreferences.get(key);
    try { return localStorage.getItem(key); } catch { return null; }
  },
  setItem(key, value) {
    try {
      localStorage.setItem(key, value);
      sessionPreferences.delete(key);
    } catch {
      sessionPreferences.set(key, String(value));
    }
  },
};

export function isGreeting(text) {
  return /^(?:(?:hi|hello|hey|hiya|yo)(?:[\s,]+(?:there|twelve analyst))?|good (?:morning|afternoon|evening))[\s,.!?👋]*$/iu.test(text.trim());
}

const agentRequestKey = "td-agent-requests";
const agentRequestLimit = 12;
const agentRoutes = new Set([
  "GET /api/v1/chart",
  "GET /api/v1/workspace",
  "GET /api/v1/sessions",
  "GET /api/v1/snapshots/{id}",
  "GET /api/v1/research/runs/{id}",
  "POST /api/v1/snapshot",
  "POST /api/v1/compare",
  "POST /api/v1/pattern-scan",
  "POST /api/v1/research/run",
  "POST /api/v1/research/chart",
  "POST /api/v1/research/plan",
  "POST /api/v1/research/chat",
]);
const networkError = "Network error";
const aborted = "Aborted";
let unsavedAgentRequests;

function agentRoute(path, method) {
  if (typeof path !== "string") return;
  const route = path.split(/[?#]/, 1)[0]
    .replace(/^(\/api\/v1\/(?:snapshots|research\/runs))\/[^/]+$/, "$1/{id}");
  if (agentRoutes.has(`${method} ${route}`)) return route;
}

export function readAgentRequests() {
  let requests;
  try { requests = unsavedAgentRequests ?? JSON.parse(sessionStorage.getItem(agentRequestKey)); } catch {}
  if (!Array.isArray(requests)) return [];
  return requests.slice(0, agentRequestLimit).flatMap((entry) => {
    const { method, path, status, durationMs } = entry ?? {};
    if (typeof method !== "string" || typeof path !== "string" || !agentRoutes.has(`${method} ${path}`) ||
        !Number.isFinite(durationMs) || durationMs < 0 ||
        !(Number.isInteger(status) || status === networkError || status === aborted)) return [];
    return [{ method, path, status, durationMs }];
  });
}

function recordAgentRequest(method, path, status, startedAt) {
  const durationMs = Math.round(performance.now() - startedAt);
  const requests = [{ method, path, status, durationMs }, ...readAgentRequests()].slice(0, agentRequestLimit);
  try {
    sessionStorage.setItem(agentRequestKey, JSON.stringify(requests));
    unsavedAgentRequests = undefined;
  } catch {
    unsavedAgentRequests = requests;
  }
}

let hostedReady;
const hosted = typeof document === "object" && document.querySelector?.('meta[name="td-hosted-workspace"]');
function ensureHostedWorkspace() {
  if (hostedReady) return hostedReady;
  const signal = AbortSignal.timeout(15000);
  const bootstrap = async () => {
    const response = await fetch("/api/v1/workspace/session", { method: "POST", signal });
    if (!response.ok) {
      const { error } = await response.json().catch(() => ({}));
      throw Object.assign(Error(error || "The hosted workspace is unavailable."), { status: response.status });
    }
  };
  const pending = navigator.locks
    ? navigator.locks.request("td-hosted-workspace", { signal }, bootstrap)
    : bootstrap();
  hostedReady = pending.catch((error) => {
    hostedReady = null;
    throw error;
  });
  return hostedReady;
}

export async function api(path, body, signal) {
  if (hosted && path.startsWith("/api/") && path !== "/api/catalog") await ensureHostedWorkspace();
  const method = body ? "POST" : "GET";
  const request = body
    ? { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal }
    : { signal };
  const route = agentRoute(path, method);
  const startedAt = route ? performance.now() : 0;
  let r;
  try {
    r = await fetch(path, request);
  } catch (error) {
    if (route) recordAgentRequest(method, route, signal?.aborted || error?.name === "AbortError" ? aborted : networkError, startedAt);
    throw error;
  }
  if (route) recordAgentRequest(method, route, r.status, startedAt);
  if (!r.ok) {
    let message = "Request failed.";
    try { message = (await r.json()).error || message; } catch {}
    throw Object.assign(Error(message), { status: r.status });
  }
  return r.json();
}

// Only present known recovery advice. Provider responses can contain request
// parameters or diagnostics that have no place in the market workspace.
export function marketDataMessage(error, fallback = "This information is unavailable. Try again.") {
  const message = typeof error === "string" ? error : String(error?.message ?? "");
  const status = error?.status;
  if (/analyst['’]s queue is full/i.test(message))
    return "Twelve Analyst’s waiting queue is full. Try again in a moment.";
  if (/analyst is still busy.*did not start/i.test(message))
    return "Your question timed out while waiting for Twelve Analyst. Try again.";
  if (/finishing another reply|analyst is busy/i.test(message))
    return "Another answer is in progress. Try again in a moment.";
  if (/quota|credit limit|allowance|rate limit/i.test(message) || status === 429)
    return "The data limit has been reached. Try again after it resets.";
  if (/expired|unknown snapshot|run is no longer available/i.test(message))
    return "This saved view has expired. Open a new one to continue.";
  if (/daily or longer/i.test(message))
    return "Choose a daily, weekly or monthly chart for this market.";
  if (/capital cannot fund/i.test(message))
    return "Choose a smaller position or increase the starting capital.";
  if (/end date is in the future/i.test(message))
    return "Choose today or an earlier end date.";
  if (/exceed available warm-up|1,000-bar test window/i.test(message))
    return "Choose a shorter date range for this test.";
  if (/too few completed|insufficient history/i.test(message))
    return "There are too few completed candles for this rule. Try a longer period.";
  if (/no completed candles fell inside/i.test(message))
    return "There are no completed candles in this period.";
  if (/does not include|not included|not available on .*plan|entitlement/i.test(message) || status === 403)
    return "This data is unavailable with the current access.";
  if (/rejected this key|configure a twelve data key|sign-in error|connect a twelve data feed/i.test(message) || status === 401)
    return "Check the data connection in Settings, then try again.";
  if (/timed? ?out|timeout|did not respond in time/i.test(message))
    return "The connection timed out. Try again.";
  if (/chart advanced|instrument changed/i.test(message))
    return "The chart has changed. Try again on the current view.";
  if (/could not supply|could not provide|no chart history|history unavailable/i.test(message))
    return "Price history is unavailable for this market.";
  return fallback;
}
export function modal(title, content) {
  $("dialogTitle").textContent = title;
  $("dialogBody").innerHTML = content;
  if (!$("drawer").open) $("drawer").showModal();
}
export function logo(value, listing = value) {
  const row = typeof value === "string" ? { ticker: value, id: listing } : value;
  const { kind, name, parts } = instrumentArtwork(row);
  const classes = [
    "assetLogo",
    kind === "forex" ? "assetLogo--pair" : "assetLogo--single",
    name ? "asset-" + name : "",
  ].filter(Boolean);
  const artwork = parts.map(({ code, url }) => {
    const image = url
      ? '<img src="' + esc(url) + '" data-instrument-image alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">'
      : "";
    const label = esc(Array.from(code).slice(0, 4).join(""));
    return `<span class="assetLogoPart">${image}<span class="assetLogoText">${label}</span></span>`;
  }).join("");
  return `<span class="${classes.join(" ")}" aria-hidden="true">${artwork}</span>`;
}

const artworkTimers = new WeakMap();

export function hydrateLogo(container, row) {
  if (!["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) return;
  clearTimeout(artworkTimers.get(container));
  const original = container.querySelector(".assetLogo");
  if (!original || instrumentArtwork(row).parts.every(({ url }) => url)) return;
  const sources = [...original.querySelectorAll("img")].map(image => image.getAttribute("src"));
  artworkTimers.set(container, setTimeout(async () => {
    artworkTimers.delete(container);
    const current = () => original.isConnected &&
      container.querySelector(".assetLogo") === original;
    if (!current() || document.hidden || !original.getClientRects().length) return;
    const bounds = original.getBoundingClientRect();
    if (bounds.bottom <= 0 || bounds.right <= 0 ||
        bounds.top >= innerHeight || bounds.left >= innerWidth) return;
    await loadInstrumentArtwork(row, async (params) => {
      const { result } = await api("/api/run", { route: "/logo", params });
      return result;
    });
    if (!current()) return;
    const resolved = instrumentArtwork(row).parts.map(({ url }) => url).filter(Boolean);
    if (resolved.length !== sources.length || resolved.some((url, i) => url !== sources[i]))
      original.outerHTML = logo(row);
  }, 450));
}
