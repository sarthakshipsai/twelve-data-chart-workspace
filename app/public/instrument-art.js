import { coinMarks, currencyFlags, issuerMarks } from "./instrument-catalog.js";

const defaultIssuers = new Set(["AAPL", "MSFT", "NVDA", "GOOGL"]);
const metals = new Set(["XAU", "XAG", "XPD", "XPT"]);
const unflaggedCurrencies = new Set(["XAF", "XCD", "XDR", "XOF", "XPF"]);
const nasdaq = new Set(["XNAS", "XNGS", "XNMS", "XNCM"]);
const failedImages = new Set();
let cachedLogos;
const pendingLogos = new Map();
const unavailable = new Map();
const logoBudgetKey = "td-instrument-logo-requests";
const minute = 60_000;
const day = 86_400_000;
const artworkStorageKey = "td-instrument-art-v2";
let logoRequests = [];
let retryAfter = 0;

const clean = (value) =>
  String(value ?? "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

function listing(row) {
  const id = String(row.id ?? row.ticker ?? "");
  const [bareTicker, separator, venue] = id.split(/([@:])/);
  return {
    id,
    symbol: String(row.ticker || bareTicker).trim().toUpperCase(),
    mic: String(separator === "@" ? venue : row.mic || "").toUpperCase(),
    exchange: String(separator === ":" ? venue : row.exchange || ""),
  };
}

const venueCodes = {
  nasdaq: "XNAS", nasdaqgs: "XNAS", nasdaqgm: "XNMS", nasdaqcm: "XNCM",
  nyse: "XNYS", nysearca: "ARCX", nyseamerican: "XASE",
  xetra: "XETR", lse: "XLON", tsx: "XTSE", asx: "XASX", hkex: "XHKG",
  coinbasepro: "coinbase",
};
function venueKey(mic, exchange) {
  if (nasdaq.has(mic)) return "XNAS";
  const name = clean(exchange);
  const matched = Object.hasOwn(venueCodes, name) ? venueCodes[name] : "";
  return mic || (nasdaq.has(matched) ? "XNAS" : matched) || name;
}

function artworkId({ symbol, mic, exchange }, kind) {
  return JSON.stringify([kind, symbol, venueKey(mic, exchange)]);
}

function hasCurrency(code) {
  return Object.hasOwn(currencyFlags, code) || unflaggedCurrencies.has(code);
}

function kindFor(row, symbol) {
  const type = String(row.type || "");
  if (/crypto|digital currency/i.test(type)) return "crypto";
  if (/forex|physical currency/i.test(type)) return "forex";
  if (/stock|share|equity|etf|fund|reit|receipt/i.test(type)) return "equity";
  if (/index|commodit|metal|future|option|bond/i.test(type)) return "other";
  const [base, quote] = symbol.split("/");
  if (!quote) return "equity";
  if (hasCurrency(base) && hasCurrency(quote)) return "forex";
  if (metals.has(base) || metals.has(quote)) return "other";
  return "crypto";
}

function iconURL(value, kind) {
  if (typeof value !== "string") return "";
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return "";
    }
    const directCompany =
      kind !== "forex" && kind !== "crypto" &&
      url.hostname === "api.twelvedata.com" &&
      /^\/logo\/[a-z0-9][a-z0-9.-]+$/i.test(url.pathname);
    const pair = url.pathname.match(/^\/(crypto|forex)\/[a-z0-9_-]+\.(?:png|svg|webp)$/i);
    const directPair =
      url.hostname === "logo.twelvedata.com" && pair &&
      (!kind || pair[1].toLowerCase() === kind);
    return directCompany || directPair ? url.href : "";
  } catch {
    return "";
  }
}

function artworkCache() {
  if (!cachedLogos) {
    cachedLogos = {};
    try {
      const stored = JSON.parse(localStorage.getItem(artworkStorageKey));
      if (stored && typeof stored === "object" && !Array.isArray(stored))
        cachedLogos = stored;
    } catch {}
  }
  return cachedLogos;
}

function coinArtwork(row, base, quote) {
  if (!Object.hasOwn(coinMarks, base)) return "";
  const { path, names, quotes } = coinMarks[base];
  const displayName = clean(row.baseName || row.name?.split(" / ")[0]);
  if (
    displayName &&
    displayName !== clean(row.ticker) &&
    displayName !== clean(row.id)
  ) {
    return names.includes(displayName) ? path : "";
  }
  return quotes.includes(quote) ? path : "";
}

function issuerArtwork(row, { symbol, mic, exchange }) {
  if (!Object.hasOwn(issuerMarks, symbol)) return "";
  const name = clean(row.name);
  const identified = name && name !== clean(symbol) && name !== clean(row.id);
  const viable = issuerMarks[symbol].filter(({ names, venues }) => {
    if (identified && !names.includes(name)) return false;
    if (mic) return venues.includes(mic);
    if (exchange) return venues.includes(clean(exchange));
    return identified || defaultIssuers.has(symbol);
  });
  return viable.length === 1 ? viable[0].path : "";
}

function part(code, url, providerURL) {
  const source = [url, iconURL(providerURL)].find(
    (image) => image && !failedImages.has(image),
  );
  return { code, url: source || "" };
}

function flagArtwork(code) {
  return Object.hasOwn(currencyFlags, code)
    ? "/logos/flags/" + currencyFlags[code] + ".svg"
    : "";
}

export function instrumentArtwork(row) {
  const identity = listing(row);
  const [base, quote] = identity.symbol.split("/");
  const coin = quote && coinArtwork(row, base, quote);
  const kind = kindFor(row, identity.symbol);
  const id = artworkId(identity, kind);
  const cached = artworkCache()[id] || {};
  if (kind === "forex") {
    return {
      id,
      kind,
      name: "",
      parts: [
        part(base, flagArtwork(base), cached.base),
        part(quote || "", flagArtwork(quote), cached.quote),
      ],
    };
  }
  let path = "";
  if (kind === "crypto") path = coin;
  if (kind === "equity") path = issuerArtwork(row, identity);
  const pairedTicker = quote && kind !== "equity";
  const source = part(
    pairedTicker ? base : identity.symbol,
    path,
    pairedTicker ? cached.base : cached.single,
  );
  const name = source.url.match(/^\/logos\/([a-z]+)\.svg$/)?.[1] || "";
  return { id, kind, name, parts: [source] };
}

export function hasInstrumentArtwork(row) {
  return instrumentArtwork(row).parts.every((slot) => slot.url);
}

if (typeof document !== "undefined") {
  document.addEventListener("load", imageState, true);
  document.addEventListener("error", imageState, true);
  window.addEventListener("storage", ({ key }) => {
    if (key === artworkStorageKey || key === null) cachedLogos = undefined;
  });
}

function imageState(event) {
  const image = event.target;
  if (image?.tagName !== "IMG" || !image.hasAttribute("data-instrument-image")) {
    return;
  }
  if (event.type === "load" && image.naturalWidth) {
    image.setAttribute("data-loaded", "");
  } else {
    failedImages.add(image.getAttribute("src"));
  }
}

function checkImage(url) {
  if (!url || failedImages.has(url)) return Promise.resolve("");
  const image = new Image();
  image.referrerPolicy = "no-referrer";
  image.src = url;
  let deadline;
  const timeout = new Promise((resolve) => {
    deadline = setTimeout(() => resolve(""), 8000);
  });
  return Promise.race([image.decode().then(() => url, () => ""), timeout])
    .finally(() => clearTimeout(deadline));
}

export async function cacheProviderLogo(row, result) {
  const { symbol, mic, exchange } = listing(row);
  const returned = result?.meta;
  const returnedMic = String(returned?.mic_code || "").toUpperCase();
  const requestedVenue = venueKey(mic, exchange);
  const returnedVenue = venueKey(returnedMic, returned?.exchange);
  if (
    String(returned?.symbol || "").toUpperCase() !== symbol ||
    (requestedVenue && returnedVenue && requestedVenue !== returnedVenue)
  ) {
    return false;
  }
  const { id, kind, parts } = instrumentArtwork(row);
  const urls = {};
  if (!parts[0].url) {
    if (kind === "equity") urls.single = iconURL(result.url, "equity");
    else if (symbol.includes("/")) urls.base = iconURL(result.logo_base, kind);
  }
  if (kind === "forex" && !parts[1].url)
    urls.quote = iconURL(result.logo_quote, "forex");
  const artwork = {};
  await Promise.all(
    Object.entries(urls).map(async ([key, value]) => {
      const image = await checkImage(value);
      if (image) artwork[key] = image;
    }),
  );
  if (!Object.keys(artwork).length) return false;
  const cache = artworkCache();
  const saved = { ...cache[id], ...artwork };
  delete cache[id];
  cache[id] = saved;
  const keys = Object.keys(cache);
  if (keys.length > 100) delete cache[keys[0]];
  try {
    localStorage.setItem(artworkStorageKey, JSON.stringify(cache));
  } catch {}
  return true;
}

function spendLogoCredit(now) {
  let stored;
  try {
    stored = JSON.parse(localStorage.getItem(logoBudgetKey));
  } catch {}
  const recent = [...new Set([...logoRequests, ...(Array.isArray(stored) ? stored : [])])]
    .filter((time) => Number.isFinite(time) && now - day < time && time <= now);
  if (recent.length >= 4 || recent.some((time) => now - time < minute)) return false;
  logoRequests = [...recent, now];
  try {
    localStorage.setItem(logoBudgetKey, JSON.stringify(logoRequests));
  } catch {}
  return true;
}

// Automatic artwork is optional. The existing API applies plan eligibility and
// credit limits, and a separate allowance keeps this from competing with charts.
export function loadInstrumentArtwork(row, request) {
  const { id, kind, parts } = instrumentArtwork(row);
  if (kind === "other" || parts.every((slot) => slot.url)) return Promise.resolve(false);
  const { symbol, mic, exchange } = listing(row);
  if (!/^[A-Z0-9][A-Z0-9.-]*(?:\/[A-Z0-9][A-Z0-9.-]*)?$/.test(symbol) ||
      (kind === "equity" && !mic && !exchange)) return Promise.resolve(false);
  if (pendingLogos.has(id)) return pendingLogos.get(id);
  const now = Date.now();
  if (now < retryAfter || now < (unavailable.get(id) || 0) ||
      pendingLogos.size || !spendLogoCredit(now)) return Promise.resolve(false);
  const params = { symbol };
  if (mic) params.mic_code = mic;
  else if (exchange) params.exchange = exchange;
  if (row.country) params.country = row.country;
  const task = Promise.resolve()
    .then(() => request(params))
    .then((result) => cacheProviderLogo(row, result))
    .then((updated) => {
      if (!updated) unavailable.set(id, Date.now() + day);
      return updated;
    })
    .catch((error) => {
      if (error?.status === 429) retryAfter = Date.now() + 2 * minute;
      else if (error?.status === 401) retryAfter = Date.now() + 10 * minute;
      else unavailable.set(id, Date.now() + (error?.status === 403 ? day : 10 * minute));
      return false;
    })
    .finally(() => pendingLogos.delete(id));
  pendingLogos.set(id, task);
  return task;
}
