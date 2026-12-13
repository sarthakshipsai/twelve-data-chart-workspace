import { savedSymbols, toggleSavedSymbol } from "./watchlist.js";
import { api, esc, icon, logo, marketDataMessage, modal } from "./shared.js";
import { syncSelects } from "./select-menu.js";

const directories = {
  Crypto: "/cryptocurrencies",
  Stocks: "/stocks",
  Forex: "/forex_pairs",
  ETFs: "/etfs",
  Funds: "/funds",
  Commodities: "/commodities",
  Bonds: "/bonds",
  "Money market funds": "/money_market_funds/list",
};
const major = [
  "BTC",
  "ETH",
  "SOL",
  "XRP",
  "BNB",
  "DOGE",
  "ADA",
  "AVAX",
  "LINK",
  "LTC",
];
const day = 86400000;
// First-use shortcuts contain listing metadata only. Prices come from the selected feed.
const shortcuts = [
  {
    id: "SOL/USD",
    ticker: "SOL/USD",
    name: "Solana",
    type: "Crypto spot",
    currency: "USD",
  },
  {
    id: "NVDA@XNAS",
    ticker: "NVDA",
    name: "NVIDIA Corporation",
    type: "Common Stock",
    mic: "XNAS",
    exchange: "NASDAQ",
    currency: "USD",
  },
  {
    id: "EUR/USD",
    ticker: "EUR/USD",
    name: "Euro / US Dollar",
    type: "Forex",
    currency: "USD",
  },
  {
    id: "SPY@ARCX",
    ticker: "SPY",
    name: "SPDR S&P 500 ETF Trust",
    type: "ETF",
    mic: "ARCX",
    exchange: "NYSE Arca",
    currency: "USD",
  },
];
const memory = new Map();
const directoryCacheName = "td-symbol-directories-v1";
const completeRoutes = new Set(["/cryptocurrencies", "/forex_pairs"]);
const directoryLifetime = 15 * 60 * 1000;
const directoryCacheCapacity = 64;
const pairBackupLimit = 650_000;
const pairStorageReads = new Map();
let directoryStore, bundledPairRequest;
const directoryPageSize = 100;
const visiblePageSize = 32;
const moversMarket = {
  Stocks: { market: "stocks", country: "USA", label: "US stocks", volume: true },
  ETFs: { market: "etf", country: "USA", label: "US ETFs", volume: true },
  Funds: { market: "mutual_funds", country: "USA", label: "US mutual funds" },
  Forex: { market: "forex", label: "Forex pairs" },
  Crypto: { market: "crypto", label: "Crypto pairs" },
};
const rankings = [
  ["all", "All", "M4 6h16M4 12h16M4 18h16"],
  ["gainers", "Gainers", "m3 17 6-6 4 4 8-8M15 7h6v6"],
  ["losers", "Losers", "m3 7 6 6 4-4 8 8M15 17h6v-6"],
  ["volume", "Volume", "M5 20v-5m7 5V9m7 11V4"],
];
const moversCache = new Map();
const moversLifetime = 10 * 60 * 1000;
const changeFormat = new Intl.NumberFormat(undefined, {
  maximumFractionDigits: 3,
  signDisplay: "exceptZero",
});
const volumeFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const aggregateVenue = /^(?:forex|crypto(?:[ -]?currenc(?:y|ies))?|global|composite|consolidated|aggregate(?:d)?|default(?: feed)?|n\/?a|none|unknown|[-—])$/i;

function reportedNumber(value) {
  if (typeof value !== "number" && !(typeof value === "string" && value.trim()))
    return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeMover(item, category, country) {
  const listing = { ...item, country: item.country || country };
  const pair = category === "Crypto" || category === "Forex";
  if (!pair) return normalize(listing, category);
  listing.symbol = listing.symbol.trim().toUpperCase();
  const exchange = typeof item.exchange === "string" ? item.exchange.trim() : "";
  listing.exchange = aggregateVenue.test(exchange) ? "" : exchange;
  const mic = typeof item.mic_code === "string" ? item.mic_code.trim().toUpperCase() : "";
  listing.mic_code = /^[A-Z0-9]{4}$/.test(mic) && mic !== "XXXX" ? mic : "";
  const row = normalize(listing, category);
  // Crypto catalogs identify venues by exchange name, including when the
  // movers payload also has an ISO market identifier.
  if (category === "Crypto" && row.exchange) row.id = row.ticker + ":" + row.exchange;
  return row;
}

function marketSnapshot(category, direction) {
  const { market, country } = moversMarket[category];
  const params = { market, direction, outputsize: 30, ...(country ? { country } : {}) };
  const key = market + "|" + (country || "") + "|" + direction;
  const cached = moversCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.pending;
  const snapshot = { expires: Date.now() + moversLifetime };
  snapshot.pending = api("/api/run", { route: "/market_movers/{market}", params })
    .then(({ result }) => {
      if (!Array.isArray(result?.values)) throw Error("The ranking response is unavailable.");
      return result.values.flatMap((item) => {
        const change = reportedNumber(item?.percent_change);
        if (typeof item?.symbol !== "string" || !item.symbol.trim() || !change ||
            (direction === "gainers" ? change < 0 : change > 0)) return [];
        return [{
          ...normalizeMover(item, category, country),
          mover: { change, volume: reportedNumber(item.volume) },
        }];
      });
    }).catch((error) => {
      if (moversCache.get(key) === snapshot) moversCache.delete(key);
      throw error;
    });
  moversCache.set(key, snapshot);
  return snapshot.pending;
}

async function rankingRows(category, ranking) {
  if (ranking !== "volume") {
    const sign = ranking === "gainers" ? -1 : 1;
    const rows = await marketSnapshot(category, ranking);
    return mergeRows(rows).sort((a, b) => sign * (a.mover.change - b.mover.change));
  }
  const snapshots = await Promise.all([
    marketSnapshot(category, "gainers"),
    marketSnapshot(category, "losers"),
  ]);
  const sorted = snapshots.flat().filter((row) => row.mover.volume > 0)
    .sort((a, b) => b.mover.volume - a.mover.volume);
  return mergeRows(sorted);
}

function moverMetric(row, ranking) {
  if (!row.mover || ranking === "all") return "";
  const { change, volume } = row.mover;
  if (ranking === "volume")
    return `<span class="listingMetric" data-direction="volume"><strong>${volumeFormat.format(volume)}</strong></span>`;
  const percent = Math.abs(change) < 0.001
    ? (change > 0 ? "+" : "−") + "<0.001"
    : changeFormat.format(change);
  return `<span class="listingMetric" data-direction="${change > 0 ? "up" : "down"}"><strong>${esc(percent)}%</strong></span>`;
}

function group(row) {
  const type = row.type || "";
  if (/crypto|digital currency/i.test(type)) return "Crypto";
  if (/forex|physical currency/i.test(type)) return "Forex";
  if (/money market/i.test(type)) return "Money market funds";
  if (/etf|exchange traded/i.test(type)) return "ETFs";
  if (/fund/i.test(type)) return "Funds";
  if (/bond/i.test(type)) return "Bonds";
  if (/commodity|commodities|metal/i.test(type)) return "Commodities";
  if (
    /stock|share|equity|reit|receipt|warrant|unit|preferred|right/i.test(type)
  )
    return "Stocks";
  return "All";
}
function normalize(item, market) {
  const ticker = item.symbol.trim();
  const type = item.instrument_type || item.type || (market === "Crypto" ? "Crypto spot" : market);
  const crypto = /crypto|digital currency/i.test(type), forex = /forex|physical currency/i.test(type);
  const exchange = (crypto || forex) && aggregateVenue.test(item.exchange || "") ? "" : item.exchange || "";
  const mic = item.mic_code || "";
  const suffix = crypto && exchange ? ":" + exchange : mic ? "@" + mic : exchange ? ":" + exchange : "";
  return {
    id: ticker + suffix,
    ticker,
    exchange,
    mic,
    country: item.country || "",
    name: item.instrument_name || item.name ||
      (forex && item.currency_base && item.currency_quote ? item.currency_base + " / " + item.currency_quote : item.currency_base) || ticker,
    baseName: crypto ? item.currency_base || "" : "",
    type,
    currency: item.currency || ticker.split("/")[1] || "",
    venues: Array.isArray(item.available_exchanges)
      ? [
          ...new Set(
            item.available_exchanges.filter((v) => typeof v === "string" && v),
          ),
        ].sort()
      : [],
    plan: item.access?.plan || "",
  };
}
const compact = (value) => value.toUpperCase().replace(/[\s/.-]+/g, "");

function parseQuery(raw) {
  const text = raw.trim().toUpperCase();
  const at = text.indexOf("@");
  const colon = text.indexOf(":");
  if (at > 0)
    return { term: text.slice(0, at).trim(), venue: text.slice(at + 1).trim() };
  if (colon > 0) {
    const before = text.slice(0, colon).trim(),
      after = text.slice(colon + 1).trim();
    return before.includes("/")
      ? { term: before, venue: after }
      : { term: after, venue: before };
  }
  return { term: text, venue: "" };
}

function aliases(row) {
  return [
    row.exchange,
    row.mic || row.id.split("@")[1],
    ...(row.venues || []),
  ].filter(Boolean);
}

const searchFields = new WeakMap();
function indexedListing(row) {
  let entry = searchFields.get(row);
  if (!entry) {
    const ticker = row.ticker.toUpperCase();
    entry = {
      ticker, base: ticker.split("/")[0], compact: compact(ticker), name: row.name?.toUpperCase(),
      text: [row.ticker, row.name, row.id, row.exchange, row.country].filter(Boolean).join("\u0000").toUpperCase(),
    };
    searchFields.set(row, entry);
  }
  return entry;
}
function exact(row, term) {
  return Boolean(term) && indexedListing(row).compact === compact(term);
}

function matchesText(row, search) {
  const { term, venue } = search;
  if (venue && !aliases(row).some((v) => v.toUpperCase() === venue))
    return false;
  if (!term) return true;
  const item = indexedListing(row);
  return item.text.includes(term) || Boolean(search.compact && item.compact.includes(search.compact));
}

function qualify(row, venue) {
  if (!venue || row.exchange) return row;
  const listing = row.venues?.find(
    (v) => v.toUpperCase() === venue.toUpperCase(),
  );
  return listing && !row.exchange
    ? { ...row, exchange: listing, id: row.ticker + ":" + listing }
    : row;
}

// Resolve an exact chart listing through the same identities used by the picker.
// A provider search is necessary only after the local listings have no exact match.
export async function analystListing(ticker, venue, recent) {
  const target = ticker.toUpperCase();
  const at = venue?.toUpperCase();
  const select = (rows) => {
    const matches = mergeRows(rows.filter(row => row.ticker.toUpperCase() === target &&
      (!at || aliases(row).some(name => name.toUpperCase() === at)))
      .map(row => qualify(row, venue)));
    if (!matches.length) return null;
    const composite = matches.find(row => row.id.toUpperCase() === target);
    if (!at && composite) return { row: composite };
    if (matches.length === 1) return { row: matches[0] };
    return { message: "Twelve Data lists " + ticker + " on several venues. Specify a listing such as " +
      matches.slice(0, 3).map(row => row.id).join(" or ") + "." };
  };
  const local = select([...recent, ...shortcuts]);
  if (local) return local;
  if (target.includes("/")) {
    const pairs = await warmPairDirectory();
    const bundled = select([...(pairs?.Forex || []), ...(pairs?.Crypto || [])]);
    if (bundled) return bundled;
  }
  const results = await fetchDirectory("/symbol_search", { symbol: ticker, outputsize: 120, show_plan: true }, "All");
  return select(results) || { message: "Twelve Data returned no exact listing for " + ticker + (venue ? " on " + venue : "") + ". Check the symbol or exchange." };
}

function preservePairIdentities(rows, market) {
  if (market !== "Crypto") return rows;
  const groups = new Map();
  for (const row of rows) {
    const sameTicker = groups.get(row.id) || [];
    sameTicker.push(row);
    groups.set(row.id, sameTicker);
  }
  return rows.flatMap((row) => {
    const otherAssets = groups.get(row.id).filter((other) => other.baseName !== row.baseName);
    if (!otherAssets.length) return [row];
    // A bare ticker can refer to different coins. Keep only the venues that
    // distinguish each asset, rather than assigning either coin to that ticker.
    return row.venues.filter((venue) => !otherAssets.some((other) => other.venues.includes(venue)))
      .map((venue) => qualify(row, venue));
  });
}

function rank(row, search) {
  const { term } = search;
  const { ticker, base, compact: code, name } = indexedListing(row);
  if (term && code === search.compact) return -400;
  if (base === term) return ticker.endsWith("/USD") ? -350 : -300;
  if (search.compact && code.startsWith(search.compact)) return -250;
  if (term && name === term) return -200;
  const majorIndex = major.indexOf(base);
  if (ticker.endsWith("/USD") && majorIndex !== -1) return -100 + majorIndex;
  return ticker.endsWith("/USD") ? -1 : 0;
}

function mergeRows(...sources) {
  const rows = new Map();
  for (const source of sources) {
    for (const row of source) {
      const previous = rows.get(row.id);
      if (!previous || (!previous.venues?.length && row.venues?.length))
        rows.set(row.id, row);
    }
  }
  return [...rows.values()];
}

const directoryKey = (route) =>
  new URL("/__symbols" + route, location.origin).href;
const pairBackupKey = (route) => directoryCacheName + route;

function openDirectoryStore() {
  directoryStore ??= Promise.resolve().then(() => caches.open(directoryCacheName)).catch(() => null);
  return directoryStore;
}

function readPairDirectory(route) {
  const hit = pairStorageReads.get(route);
  if (hit?.capturedAt + day > Date.now() || hit?.capturedAt === null) return hit.pending;
  const entry = { capturedAt: null };
  entry.pending = (async () => {
    try {
      let record;
      try {
        const store = await openDirectoryStore();
        const stored = await store?.match(directoryKey(route));
        if (stored) {
          const payload = await stored.json();
          record = Array.isArray(payload) ? { capturedAt: Number(stored.headers.get("X-Captured-At")), rows: payload } : payload;
        }
      } catch {}
      const valid = (item) => Number.isSafeInteger(item?.capturedAt) && Array.isArray(item.rows) &&
        Date.now() - item.capturedAt >= 0 && Date.now() - item.capturedAt < day;
      if (!valid(record)) record = JSON.parse(localStorage.getItem(pairBackupKey(route)));
      if (!valid(record)) return null;
      entry.capturedAt = record.capturedAt;
      return preservePairIdentities(record.rows, route === directories.Crypto ? "Crypto" : "Forex");
    } catch {
      return null;
    } finally {
      if (entry.capturedAt === null) entry.capturedAt = 0;
    }
  })();
  pairStorageReads.set(route, entry);
  return entry.pending;
}

function rememberPairDirectory(route, rows, capturedAt) {
  pairStorageReads.set(route, { capturedAt, pending: Promise.resolve(rows) });
  // Present the result before persisting it. Some WebKit contexts only keep
  // Cache Storage entries until navigation, so keep a small per-market backup.
  window.setTimeout(async () => {
    const payload = JSON.stringify({ capturedAt, rows });
    if (payload.length <= pairBackupLimit) {
      try { localStorage.setItem(pairBackupKey(route), payload); } catch {}
    }
    try {
      const store = await openDirectoryStore();
      await store?.put(directoryKey(route), new Response(payload, {
        headers: { "X-Captured-At": String(capturedAt) },
      }));
    } catch {
      // The in-memory result remains available when browser storage is disabled.
    }
  }, 0);
}

export function warmPairDirectory() {
  bundledPairRequest ??= api("/pair-directory.json").then(({ data }) => {
    const rows = {};
    for (const market of ["Crypto", "Forex"])
      rows[market] = preservePairIdentities(data[market].map(([symbol, currency_base, currency_quote, available_exchanges]) =>
        normalize({ symbol, currency_base, currency_quote, available_exchanges }, market)), market);
    return rows;
  }).catch(() => {
    bundledPairRequest = undefined;
    return {};
  });
  return bundledPairRequest;
}

function pruneDirectoryCache() {
  for (const [key, entry] of memory) {
    if (memory.size <= directoryCacheCapacity) break;
    if (Number.isFinite(entry.expires)) memory.delete(key);
  }
}

async function fetchDirectory(route, params, market) {
  const key = JSON.stringify([route, params]);
  const hit = memory.get(key);
  if (hit?.expires > Date.now()) {
    memory.delete(key);
    memory.set(key, hit);
    return hit.pending;
  }
  const complete = completeRoutes.has(route) && !Object.keys(params).length;
  const entry = { expires: Infinity };
  entry.pending = (async () => {
    if (complete) {
      const cached = await readPairDirectory(route);
      if (cached) {
        entry.expires = pairStorageReads.get(route).capturedAt + day;
        return cached;
      }
    }
    const { result } = await api("/api/run", { route, params });
    const list =
      result?.data || result?.result?.list || result?.result || result?.list;
    if (!Array.isArray(list))
      throw Error("This directory returned no instrument list.");
    const rows = preservePairIdentities(list
      .filter((r) => typeof r?.symbol === "string" && r.symbol.trim())
      .map((r) => normalize(r, market)), market);
    const now = Date.now();
    entry.expires = now + (complete ? day : directoryLifetime);
    if (complete) rememberPairDirectory(route, rows, now);
    return rows;
  })().catch((error) => {
    if (memory.get(key) === entry) memory.delete(key);
    throw error;
  }).finally(pruneDirectoryCache);
  memory.set(key, entry);
  pruneDirectoryCache();
  return entry.pending;
}
export function marketPicker(onPick, instruments, current) {
  const primary = ["All", "Crypto", "Stocks", "Forex", "ETFs", "Watchlist"];
  const recent = mergeRows([current], [...instruments].reverse());
  let market = "All",
    ranking = "all",
    page = 1,
    limit = visiblePageSize;
  let sequence = 0,
    records = [],
    movers = [],
    shown = [];
  const cached = {};
  let bundled = {}, venueKey = "", busyKind = "", pendingLookup = null;
  let saved = savedSymbols(),
    venue = "",
    expanded = "",
    submitted = null;
  let lookupRows = [], lookupIds = new Set();
  let directoryHasMore = false,
    eligibleCount = 0,
    busy = false,
    failure = "";

  modal(
    "Find a symbol",
    `
    <div class="instrumentFinder">
      <form id="symbolForm" role="search">
        <div class="symbolInput">
          ${icon("search")}
          <input id="symbolQuery" type="search" aria-label="Search instruments" aria-controls="symbolResults" placeholder="Symbol or name" autocomplete="off" spellcheck="false">
          <button id="runSearch" type="submit" aria-label="Search the full catalog">Search all</button>
        </div>
      </form>
      <div class="marketFilters" role="group" aria-label="Market and exchange filters">
        <div class="marketTypes"></div>
        <select id="symbolVenue" aria-label="Exchange filter" hidden></select>
      </div>
      <div class="marketRankings" role="group" aria-label="Market rankings">
        ${rankings.map(([value, label, path]) => `<button type="button" data-ranking="${value}" aria-pressed="${value === "all"}"><svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="${path}"/></svg>${label}</button>`).join("")}
      </div>
      <div class="resultSummary">
        <span id="symbolCount" role="status"></span>
        <button id="retryRanking" type="button" hidden>Try again</button>
      </div>
      <div id="symbolResults" role="group" aria-label="Symbol results"></div>
      <button id="moreSymbols" type="button" hidden>Show more</button>
      <footer class="finderKeys" aria-hidden="true"><span>↑ ↓ Navigate</span><span>↵ Open</span><span>Esc Close</span></footer>
    </div>`,
  );
  const $ = (id) => document.getElementById(id);
  const query = $("symbolQuery"),
    host = $("symbolResults"),
    count = $("symbolCount");
  const more = $("moreSymbols"),
    venueFilter = $("symbolVenue"),
    searchButton = $("runSearch"),
    retryRanking = $("retryRanking");
  const finder = host.closest(".instrumentFinder");
  const filters = finder.querySelector(".marketTypes"),
    rankFilters = finder.querySelector(".marketRankings");
  const full = () => market === "Crypto" || market === "Forex";
  const ranked = () => ranking !== "all";
  const category = () => market === "All" ? "Stocks" : market;
  const rankedMarket = () => moversMarket[category()];
  const alive = (token) =>
    token === sequence && host.isConnected && $("drawer").open;

  function tabs() {
    const additional = Object.keys(directories).filter(
      (name) => !primary.includes(name),
    );
    filters.innerHTML =
      primary
        .map(
          (name) =>
            '<button type="button" data-market="' +
            esc(name) +
            '" aria-pressed="' +
            (market === name) +
            '">' +
            esc(name === "All" ? "All markets" : name) +
            "</button>",
        )
        .join("") +
      '<select aria-label="More markets"><option value="">More</option>' +
      additional
        .map(
          (name) =>
            "<option" +
            (market === name ? " selected" : "") +
            ">" +
            esc(name) +
            "</option>",
        )
        .join("") +
      "</select>";
    syncSelects(filters);
  }

  function rankingTabs() {
    const data = rankedMarket();
    for (const button of rankFilters.querySelectorAll("[data-ranking]")) {
      const value = button.dataset.ranking;
      button.setAttribute("aria-pressed", String(value === ranking));
      button.disabled = value !== "all" && (!data || (value === "volume" && !data.volume));
      button.title = button.disabled
        ? value === "volume"
          ? "Comparable volume is available for stocks and ETFs."
          : "Daily rankings are unavailable for this market."
        : "";
    }
    searchButton.hidden = ranked() || full() || market === "Watchlist";
  }

  let universe;
  function source(search) {
    if (ranked()) return movers;
    if (market === "Watchlist") return saved;
    const quick = mergeRows(recent, saved, shortcuts);
    if (full()) {
      if (cached[market]) return cached[market];
      return mergeRows(quick.filter((row) => group(row) === market), bundled[market] || []);
    }
    const useLookup = submitted === search.term;
    if (market !== "All") {
      if (useLookup)
        return mergeRows(
          lookupRows.filter((row) => group(row) === market),
          records,
          quick.filter((row) => group(row) === market),
        );
      return records;
    }
    if (!query.value.trim()) return quick;
    const crypto = cached.Crypto || bundled.Crypto, forex = cached.Forex || bundled.Forex;
    if (!universe || universe.crypto !== crypto || universe.forex !== forex || universe.saved !== saved) {
      universe = { crypto, forex, saved, rows: mergeRows(crypto || [], forex || [], quick) };
    }
    return useLookup && lookupRows.length ? mergeRows(lookupRows, universe.rows) : universe.rows;
  }

  function setVenues(rows) {
    const listed = rows.flatMap((row) =>
      row.exchange ? [row.exchange] : row.venues || [],
    );
    const exchanges = [...new Set(listed)].sort();
    const nextKey = JSON.stringify([exchanges, venue, market, ranked()]);
    if (nextKey === venueKey) return;
    venueKey = nextKey;
    const choices = exchanges
      .map((name) => "<option>" + esc(name) + "</option>")
      .join("");
    if (venue && !exchanges.includes(venue)) {
      venueFilter.innerHTML =
        '<option value="">All exchanges</option>' +
        choices +
        "<option>" +
        esc(venue) +
        "</option>";
    } else
      venueFilter.innerHTML =
        '<option value="">All exchanges</option>' + choices;
    venueFilter.hidden = (!venue && exchanges.length < 2) || (market === "Forex" && !ranked());
    venueFilter.value = venue;
    syncSelects(venueFilter);
  }

  function rowMarkup(row, index) {
    const pinned = saved.some((entry) => entry.id === row.id);
    const currentListing = row.id === current.id;
    const choices = row.exchange ? [] : row.venues || [];
    const exchange =
      row.exchange || (choices.length ? "Default feed" : row.type);
    const details = [
      exchange === row.type ? "" : row.type,
      row.country,
      row.currency,
      row.plan && row.plan.toLowerCase() !== "basic"
        ? row.plan + " access"
        : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const artwork = logo(row);
    return `
      <div class="listing" data-active="${currentListing}">
        <button type="button" class="listingPick" data-pick="${index}" ${currentListing ? ' aria-current="true"' : ""}>
          ${artwork}<span class="listingName"><b>${esc(row.ticker)}</b><small>${esc(row.name)}</small>
            ${row.exchange ? `<small class="listingMobileIdentity">${esc(row.exchange)} · ${esc(row.name)}</small>` : ""}
          </span>
          <span class="listingVenue"><strong>${esc(exchange)}</strong><small>${esc(details)}</small></span>
          ${moverMetric(row, ranking)}
        </button>
        ${choices.length ? `<button type="button" class="listingSources" data-sources="${index}" aria-expanded="${expanded === row.id}" aria-label="Choose exchange for ${esc(row.ticker)}">${choices.length}<span> venues</span>${icon("down")}</button>` : ""}
        <button type="button" class="starSymbol" data-star="${index}" aria-label="${pinned ? "Unsave" : "Save"} ${esc([row.ticker, row.exchange].filter(Boolean).join(" · "))}" aria-pressed="${pinned}">${icon("star")}</button>
      </div>
      ${
        expanded === row.id && choices.length
          ? `<div class="listingChoices" aria-label="Exchanges for ${esc(row.ticker)}">
        ${choices.map((name, venueIndex) => `<button type="button" data-choose-row="${index}" data-choose-venue="${venueIndex}">${esc(name)}</button>`).join("")}
      </div>`
          : ""
      }`;
  }

  function draw({ refreshVenues = true } = {}) {
    const raw = query.value.trim();
    const search = parseQuery(raw);
    search.compact = compact(search.term);
    const rows = source(search);
    const sameLookup = !ranked() && submitted === search.term && Boolean(search.term);
    const textMatches = rows.filter((row) => (sameLookup && !search.venue && lookupIds.has(row.id)) || matchesText(row, search));
    if (refreshVenues) setVenues(textMatches);
    let matches = venue ? textMatches.filter((row) => aliases(row).includes(venue)) : textMatches;
    if (!ranked() && (market === "Crypto" || search.term)) {
      const buckets = new Map();
      for (const row of matches) {
        const key = rank(row, search);
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(row);
      }
      matches = [...buckets.keys()].sort((a, b) => a - b).flatMap(key => buckets.get(key));
    }
    const qualified = mergeRows(
      matches.map((row) => qualify(row, venue || search.venue)),
    );
    eligibleCount = qualified.length;
    shown = qualified.slice(0, limit);
    count.textContent = ranked()
      ? rankingSummary()
      : busy && !eligibleCount
      ? "Loading instruments…"
      : failure ||
        (eligibleCount
          ? market === "All" && !raw
            ? "Quick access"
            : eligibleCount.toLocaleString() + (eligibleCount === 1 ? " symbol" : " symbols")
          : "No matches");
    retryRanking.hidden = !ranked() || !failure;
    host.innerHTML = shown.map(rowMarkup).join("");
    if (!shown.length) {
      let message;
      if (ranked()) {
        if (busy) message = "Fetching the daily snapshot…";
        else if (failure) message = "Choose All to browse the symbol directory.";
        else if (raw || venue) message = "No ranked listings match these filters.";
        else if (ranking === "volume") message = "No share volume was reported for these movers.";
        else message = "No " + ranking + " appeared in the latest snapshot.";
      } else if (busy) message = "Searching available listings…";
      else if (failure)
        message = "Try again, clear the filters, or choose a different market.";
      else if (market === "Watchlist")
        message = raw
          ? "No saved instruments match."
          : "Star an instrument to find it here.";
      else if (!full() && raw && submitted !== search.term)
        message = "Search all listings by pressing Enter.";
      else
        message =
          raw || venue
            ? "No listings match. Try a different ticker or exchange."
            : "No listings available.";
      const paragraph = document.createElement("p");
      paragraph.className = "finderEmpty";
      paragraph.textContent = message;
      host.append(paragraph);
    }
    searchButton.disabled = busyKind === "lookup" && pendingLookup === search.term;
    more.hidden = eligibleCount <= limit && (busy || ranked() || !directoryHasMore);
    more.textContent =
      eligibleCount > limit ? "Show more" : "Load more listings";
  }

  function redrawResults() {
    const focus = document.activeElement;
    const controls = ["pick", "star", "sources", "chooseRow"];
    const control = host.contains(focus) && controls.find((name) => focus.dataset[name] !== undefined);
    const previous = control && shown[Number(focus.dataset[control])];
    const exchange = control === "chooseRow" && previous?.venues[Number(focus.dataset.chooseVenue)];
    draw();
    if (!previous) return;
    const index = shown.findIndex((row) => row.id === previous.id);
    const replacement = control === "chooseRow"
      ? host.querySelector(`[data-choose-row="${index}"][data-choose-venue="${shown[index]?.venues?.indexOf(exchange)}"]`)
      : host.querySelector(`[data-${control}="${index}"]`);
    (replacement || query).focus({ preventScroll: true });
  }

  function rankingSummary() {
    const { label } = rankedMarket();
    if (failure) return failure;
    if (busy) return label + " · Loading rankings";
    if (ranking === "volume") return label + " · Volume among top gainers and losers";
    return label + " · Change from previous close";
  }

  function pick(row) {
    if (!row) return;
    const { mover, ...listing } = row;
    $("drawer").close();
    onPick(listing);
  }

  async function loadRanking() {
    const token = ++sequence;
    busyKind = "ranking";
    busy = true;
    movers = [];
    failure = "";
    draw();
    try {
      const rows = await rankingRows(category(), ranking);
      if (alive(token)) movers = rows;
    } catch (error) {
      if (alive(token)) failure = marketDataMessage(error, "Daily rankings are unavailable. Try again.");
    } finally {
      if (alive(token)) {
        busyKind = "";
        busy = false;
        redrawResults();
      }
    }
  }

  async function load(kind = "directory") {
    const token = ++sequence,
      category = market;
    const lookup = kind === "lookup",
      append = kind === "next";
    const search = parseQuery(query.value);
    failure = "";
    if (
      !lookup &&
      (category === "All" ||
        category === "Watchlist" ||
        (category !== "Crypto" &&
          category !== "Forex" &&
          submitted === search.term &&
          search.term))
    ) {
      busyKind = "";
      busy = false;
      draw();
      return;
    }
    if (lookup && !search.term) return;
    const route = lookup ? "/symbol_search" : directories[category];
    const params = lookup
      ? { symbol: search.term, outputsize: 120, show_plan: true }
      : full()
        ? {}
        : { page, outputsize: directoryPageSize };
    busyKind = kind;
    pendingLookup = lookup ? search.term : null;
    busy = true;
    if (!append && !lookup && !records.length)
      records = mergeRows(recent, saved, shortcuts).filter((row) => group(row) === category);
    draw();
    try {
      const list = await fetchDirectory(
        route,
        params,
        lookup ? "All" : category,
      );
      if (completeRoutes.has(route)) cached[category] = list;
      if (!alive(token)) return;
      if (lookup) {
        lookupRows = list;
        lookupIds = new Set(list.map((row) => row.id));
        submitted = search.term;
      } else {
        records = append ? mergeRows(records, list) : list;
        directoryHasMore = !full() && list.length === directoryPageSize;
      }
    } catch (error) {
      if (!alive(token)) return;
      failure = marketDataMessage(error, "Live listings are unavailable. Try again.");
      if (!lookup) directoryHasMore = false;
    } finally {
      if (alive(token)) {
        busyKind = "";
        busy = false;
        redrawResults();
      }
    }
  }

  function switchMarket(next) {
    if (!next || next === market) return;
    market = next;
    ranking = "all";
    venue = expanded = "";
    records = [];
    directoryHasMore = false;
    page = 1;
    limit = visiblePageSize;
    host.scrollTop = 0;
    tabs();
    rankingTabs();
    void load();
    query.focus({ preventScroll: true });
  }

  filters.onclick = (event) => {
    const button = event.target.closest("[data-market]");
    if (button) switchMarket(button.dataset.market);
  };
  filters.onchange = (event) => switchMarket(event.target.value);
  rankFilters.onclick = (event) => {
    const button = event.target.closest("[data-ranking]");
    if (!button || button.disabled || button.dataset.ranking === ranking) return;
    ranking = button.dataset.ranking;
    venue = expanded = "";
    page = 1;
    limit = visiblePageSize;
    host.scrollTop = 0;
    rankingTabs();
    if (ranked()) void loadRanking();
    else void load();
  };
  retryRanking.onclick = () => {
    rankFilters.querySelector('[aria-pressed="true"]')?.focus();
    void loadRanking();
  };
  venueFilter.onchange = () => {
    venue = venueFilter.value;
    expanded = "";
    limit = visiblePageSize;
    draw({ refreshVenues: false });
  };
  query.oninput = () => {
    limit = visiblePageSize;
    expanded = "";
    host.scrollTop = 0;
    if (!ranked()) failure = "";
    draw({ refreshVenues: !ranked() });
  };
  $("symbolForm").onsubmit = (event) => {
    event.preventDefault();
    if (event.isComposing) return;
    const { term } = parseQuery(query.value);
    if (!term || (busyKind === "lookup" && pendingLookup === term)) return;
    if (ranked() || full() || market === "Watchlist" || submitted === term) {
      host.querySelector("[data-pick]")?.focus();
      return;
    }
    page = 1;
    limit = visiblePageSize;
    void load("lookup");
  };
  more.onclick = () => {
    if (eligibleCount > limit) {
      const previous = shown.length - 1;
      limit += visiblePageSize;
      draw();
      host.querySelector('[data-pick="' + (previous + 1) + '"]')?.focus();
    } else if (!ranked() && directoryHasMore) {
      page++;
      limit += directoryPageSize;
      void load("next");
    }
  };

  host.onclick = (event) => {
    const action = event.target.closest("button");
    if (!action) return;
    if (action.dataset.pick !== undefined)
      return pick(shown[Number(action.dataset.pick)]);
    if (action.dataset.chooseVenue !== undefined) {
      const row = shown[Number(action.dataset.chooseRow)];
      return pick(qualify(row, row.venues[Number(action.dataset.chooseVenue)]));
    }
    if (action.dataset.sources !== undefined) {
      const index = Number(action.dataset.sources),
        row = shown[index];
      expanded = expanded === row.id ? "" : row.id;
      draw({ refreshVenues: false });
      if (expanded)
        host.querySelector('[data-choose-row="' + index + '"]')?.focus();
      else host.querySelector('[data-sources="' + index + '"]')?.focus();
      return;
    }
    if (action.dataset.star !== undefined) {
      const { mover, ...row } = shown[Number(action.dataset.star)];
      saved = toggleSavedSymbol(row);
      draw({ refreshVenues: false });
      const replacement = shown.findIndex((item) => item.id === row.id);
      (host.querySelector('[data-star="' + replacement + '"]') || query).focus({
        preventScroll: true,
      });
    }
  };
  query.onkeydown = (event) => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      const search = parseQuery(query.value.trim());
      const exactRows = shown.filter((row) => exact(row, search.term));
      if (exactRows.length === 1) pick(exactRows[0]);
      else $("symbolForm").requestSubmit();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      host.querySelector("[data-pick]")?.focus();
    }
  };
  host.onkeydown = (event) => {
    const index = Number(event.target.dataset.pick);
    if (Number.isNaN(index)) return;
    const next = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      Home: 0,
      End: shown.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    (next < 0
      ? query
      : host.querySelector('[data-pick="' + next + '"]')
    )?.focus();
  };

  tabs();
  rankingTabs();
  draw();
  query.focus({ preventScroll: true });
  function showLocalPairs() {
    if (host.isConnected && $("drawer").open && !ranked() &&
      (full() || (market === "All" && query.value.trim()))) redrawResults();
  }
  void warmPairDirectory().then((rows) => {
    bundled = rows;
    showLocalPairs();
  });
  for (const category of ["Crypto", "Forex"]) {
    void readPairDirectory(directories[category]).then((rows) => {
      if (rows && !cached[category]) {
        cached[category] = rows;
        if (market === "All" || market === category) showLocalPairs();
      }
    });
  }
}
