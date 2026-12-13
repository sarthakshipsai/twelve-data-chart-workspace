import { api, esc, icon, logo, modal, marketDataMessage, readAgentRequests } from "./shared.js";
import { wireProvider } from "./explorer.js";
import { chartViewRange, intervalLabel, tradingDates } from "./chart-tools.js";
import { candleShape, candlePattern, candleSchedule, isNamedCandleShape } from "./candle-shape.js";
import { syncSelects } from "./select-menu.js";

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const assets = [
  ["stock", "Stocks", ["AAPL@XNAS", "NVDA@XNAS", "MSFT@XNAS"]],
  ["forex", "Forex", ["EUR/USD", "AUD/USD", "USD/JPY", "GBP/USD"]],
  ["crypto", "Crypto", ["BTC/USD", "ETH/USD", "SOL/USD"]],
  ["etf", "ETFs", ["SPY@ARCX", "IVV@ARCX", "QQQ@XNAS"]],
  ["fund", "Mutual funds", ["VFIAX", "VTSAX"]],
  ["money", "Money market funds", ["IE00BK8M8M59"]],
  ["other", "Indices and other markets", []],
];
const pricedAssets = ["stock", "forex", "crypto", "etf", "fund", "other"];
const datasetGroups = [
  ["Prices and rates", [
    ["/quote", "Market overview", "Latest reported price, change and trading range.", pricedAssets],
    ["/time_series", "Daily prices", "Up to 30 daily candles with open, high, low, close and reported volume.", pricedAssets],
    ["/eod", "Closing price", "Most recent reported end-of-day price.", pricedAssets],
    ["/exchange_rate", "Exchange rate", "Latest reported rate for the selected pair.", ["forex", "crypto"]],
    ["/currency_conversion", "Currency conversion", "Convert an amount in the first currency to the second using the latest reported rate.", ["forex", "crypto"]],
  ]],
  ["Company fundamentals", [
    ["/profile", "Company profile", "Company, sector and industry reference data.", ["stock"]],
    ["/income_statement", "Income statement", "Reported revenue, expenses and income by period.", ["stock"]],
    ["/dividends", "Dividends", "Reported dividend amounts and dates.", ["stock", "etf"]],
    ["/revenue_estimate", "Revenue estimates", "Analyst revenue estimates by reporting period.", ["stock"]],
    ["/edgar_filings/archive", "Company filings", "Company filings from the SEC’s EDGAR archive.", ["stock"]],
  ]],
  ["Fund research", [
    ["/etfs/world/summary", "ETF overview", "Fund profile and key statistics.", ["etf"]],
    ["/etfs/world/composition", "ETF holdings", "Reported holdings and exposure breakdowns.", ["etf"]],
    ["/etfs/world/performance", "ETF performance", "Reported historical fund performance.", ["etf"]],
    ["/etfs/world/risk", "ETF risk", "Reported fund risk measures.", ["etf"]],
    ["/mutual_funds/world/summary", "Fund overview", "Fund type, objective and summary statistics.", ["fund"]],
    ["/mutual_funds/world/composition", "Fund holdings", "Reported holdings and allocations.", ["fund"]],
    ["/mutual_funds/world/ratings", "Fund ratings", "Available third-party fund ratings.", ["fund"]],
    ["/money_market_funds/world", "Fund details", "Reported yield, liquidity, maturity and risk.", ["money"]],
  ]],
];
const datasets = new Map(datasetGroups.flatMap(([, entries]) => entries.map(row => [row[0], row])));
const presetAssets = new Map(assets.flatMap(([id, , presets]) => presets.map(symbol => [symbol, id])));
const assetSelect = $("assetClass");
const symbolInput = $("marketSymbol");
const datasetSelect = $("datasetRoute");
const form = $("datasetForm");
const loadButton = $("loadDataset");
const resultNode = $("datasetResult");
const status = $("datasetStatus");
let catalog = null;
let catalogFailed = false;
let requestId = 0;
let awaitingData = false;

function firstAsset(type) {
  if (/money market/i.test(type)) return "money";
  if (/etf|exchange.traded/i.test(type)) return "etf";
  if (/fund/i.test(type)) return "fund";
  if (/forex|physical currency/i.test(type)) return "forex";
  if (/crypto|digital currency/i.test(type)) return "crypto";
  if (/stock|share|equity|receipt|reit/i.test(type)) return "stock";
  return assets.some(([id]) => id === type) ? type : "other";
}

function listing(value) {
  const match = /^([^\s,;@:]+)(?:([@:])\s*([^,;@:]+))?$/u.exec(value.trim());
  if (!match || (match[2] && !match[3].trim())) return null;
  const [, ticker, separator = "", venue = ""] = match;
  const code = separator === "@" ? venue.trim().toUpperCase() : venue.trim();
  return { ticker: ticker.toUpperCase(), separator, code };
}

function titleCase(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function themeButton() {
  const dark = document.documentElement.dataset.theme === "dark";
  $("theme").innerHTML = icon(dark ? "sun" : "moon");
  $("theme").setAttribute("aria-label", "Switch to " + (dark ? "light" : "dark") + " theme");
}
$("theme").onclick = () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("er-theme", next); } catch {}
  themeButton();
};
themeButton();
$("dismiss").innerHTML = icon("close");
$("dismiss").onclick = () => $("drawer").close();

const agentRequestLabels = new Map([
  ["/api/v1/workspace", "Read visible chart"],
  ["/api/v1/chart", "Read chart"],
  ["/api/v1/snapshot", "Save chart view"],
  ["/api/v1/snapshots/{id}", "Read saved chart"],
  ["/api/v1/sessions", "Read market sessions"],
  ["/api/v1/compare", "Compare timeframes"],
  ["/api/v1/pattern-scan", "Scan chart patterns"],
  ["/api/v1/research/chart", "Chart Analyst request"],
  ["/api/v1/research/plan", "Plan a strategy"],
  ["/api/v1/research/chat", "Research Chat request"],
  ["/api/v1/research/run", "Run a screen or backtest"],
  ["/api/v1/research/runs/{id}", "Read saved strategy run"],
]);

function renderAgentRequests() {
  const list = $("agentRequests");
  if (!$("drawer").open || !list) return;
  const entries = readAgentRequests().slice(0, 8);
  $("agentRequestsEmpty").hidden = entries.length > 0;
  list.innerHTML = entries.map(({ method, path, status, durationMs }) => {
    const outcome = typeof status === "number" ? "HTTP " + status : status;
    return `<li><div><strong>${esc(agentRequestLabels.get(path) || "Workspace API request")}</strong>
      <code>${esc(method)} ${esc(path)}</code></div>
      <span class="agentRequestOutcome">${esc(outcome)} · ${esc(durationMs)} ms</span></li>`;
  }).join("");
}

function openAgentApi() {
  const candidate = new URLSearchParams(location.search).get("snapshot");
  const snapshot = /^[a-f0-9-]{36}$/i.test(candidate || "") ? candidate : null;
  const chartPath = snapshot ? "/api/v1/snapshots/" + encodeURIComponent(snapshot) : "/api/v1/workspace";
  modal("Agent API", `
    <p>Read the chart and research evidence agents use.</p>
    <nav class="actions" aria-label="Agent API reference">
      <a class="raised" href="/agent-api.json" target="_blank" rel="noopener">OpenAPI JSON ↗</a>
      <a class="raised" href="https://github.com/sarthakshipsai/twelve-data-chart-workspace/blob/main/app/AGENT-API.md" target="_blank" rel="noopener">Developer guide ↗</a>
    </nav>
    <section class="agentApiSection" aria-labelledby="agentChartTitle">
      <h3 id="agentChartTitle">${snapshot ? "Saved chart" : "Current chart"}</h3>
      <p>${snapshot ? "Read the exact revision captured by this chart link." : "Read the most recent chart view in this browser workspace."}</p>
      <button class="primary" id="readAgentChart" type="button">Read chart JSON</button>
      <p id="agentChartStatus" class="subtle" role="status"></p>
      <p id="agentChartRange" class="subtle" hidden></p>
      <details id="agentChartResponse" hidden><summary>View JSON response</summary><pre tabindex="0"></pre></details>
    </section>
    <section class="agentApiSection" aria-labelledby="agentActivityTitle">
      <h3 id="agentActivityTitle">Recent requests</h3>
      <p>Requests this tab sent to the workspace API.</p>
      <p id="agentRequestsEmpty">No requests recorded yet.</p>
      <ul id="agentRequests" class="agentRequests"></ul>
    </section>
    <details class="agentApiSection"><summary>Common API operations</summary>
      <dl class="agentOperations">
        <div><dt>Read the visible chart</dt><dd><code>GET /api/v1/workspace</code></dd></div>
        <div><dt>Capture a chart view</dt><dd><code>POST /api/v1/snapshot</code></dd></div>
        <div><dt>Read a saved chart</dt><dd><code>GET /api/v1/snapshots/{id}</code></dd></div>
        <div><dt>Scan chart patterns</dt><dd><code>POST /api/v1/pattern-scan</code></dd></div>
        <div><dt>Run a screen or backtest</dt><dd><code>POST /api/v1/research/run</code></dd></div>
      </dl>
    </details>`);
  renderAgentRequests();

  const button = $("readAgentChart");
  const result = $("agentChartResponse");
  const status = $("agentChartStatus");
  const range = $("agentChartRange");
  button.onclick = async () => {
    button.disabled = true;
    status.textContent = "Reading chart…";
    range.hidden = true;
    result.hidden = true;
    result.open = false;
    try {
      const chart = await api(chartPath, undefined, AbortSignal.timeout(10000));
      status.textContent = chart.symbol + " · " + intervalLabel(chart.intervalMinutes);
      range.textContent = chartViewRange(chart.visibleRange, chart.intervalMinutes, chart.displayZone);
      range.hidden = !range.textContent;
      result.querySelector("pre").textContent = JSON.stringify(chart, null, 2);
      result.hidden = false;
    } catch (error) {
      if (error.status === 404 && snapshot)
        status.textContent = "This saved chart has expired or belongs to a different workspace.";
      else if (error.status === 409)
        status.textContent = "Open a chart and let the candles load, then try again.";
      else
        status.textContent = "The chart could not be read. Try again.";
    } finally {
      button.disabled = false;
      renderAgentRequests();
    }
  };
}

$("agentApi").onclick = openAgentApi;

const provider = wireProvider({ api, esc, icon, modal, onPlan(account) {
  $("mode").textContent = account.plan === "unconfigured" ? "No data connection" :
    account.plan === "unverified" ? "Plan unavailable" :
    titleCase(account.plan) + " plan";
  renderAccess();
}});

function fieldName(key) {
  const label = key.replaceAll("_", " ").replace(/([a-z])([A-Z])/g, "$1 $2");
  return label.charAt(0).toUpperCase() + label.slice(1);
}
function fieldValue(key, value) {
  if (value == null || value === "") return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)))
    return tradingDates.format(Date.parse(value));
  if (key === "percent_change" && Number.isFinite(Number(value)))
    return Number(value).toLocaleString("en-US", { maximumFractionDigits: 2 }) + "%";
  return String(value);
}
function marketNumber(value) {
  if ((typeof value !== "string" && typeof value !== "number") || String(value).trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function priceDirection(a, b = 0) {
  const first = marketNumber(a), second = marketNumber(b);
  if (first === null || second === null || first === second) return "";
  return first > second ? "up" : "down";
}
function renderQuote(quote) {
  if (marketNumber(quote?.close) === null) return renderData(resultNode, quote);
  const summary = document.createElement("div");
  summary.className = "dataQuote";
  const value = document.createElement("strong");
  value.textContent = String(quote.close) + (quote.currency ? " " + quote.currency : "");
  const stamp = document.createElement("small");
  stamp.textContent = ["Last reported price", quote.datetime, quote.exchange_timezone].filter(Boolean).join(" · ");
  summary.append(stamp, value);
  const rest = { ...quote };
  for (const key of ["close", "currency", "datetime"]) delete rest[key];
  const change = marketNumber(quote.percent_change);
  if (change !== null) {
    const move = document.createElement("span");
    move.dataset.move = priceDirection(change);
    const sign = change > 0 ? "+" : "";
    move.textContent = sign + fieldValue("percent_change", change);
    move.setAttribute("aria-label", "Price change " + move.textContent);
    summary.append(move);
    delete rest.percent_change;
  }
  resultNode.append(summary);
  if (Object.keys(rest).some(key => !["meta", "status", "code"].includes(key))) {
    const fields = document.createElement("div");
    renderData(fields, rest);
    resultNode.append(fields);
  }
}
// Use native disclosures so a large holdings list costs nothing to render until opened.
function renderData(host, data) {
  if (Array.isArray(data)) {
    if (!data.length) { host.textContent = "No records for this market."; return; }
    const pageSize = 12;
    let count = 0;
    const more = document.createElement("button");
    more.className = "raised";
    more.type = "button";
    more.textContent = "Show more";
    const appendPage = () => {
      for (const record of data.slice(count, count + pageSize)) {
        const section = document.createElement("article");
        renderData(section, record);
        host.append(section);
      }
      count += pageSize;
      if (count < data.length) host.append(more);
      else more.remove();
    };
    more.onclick = appendPage;
    appendPage();
    return;
  }
  if (!data || typeof data !== "object") { host.textContent = fieldValue("", data); return; }
  const facts = document.createElement("dl");
  for (const [key, value] of Object.entries(data)) {
    if (["meta", "status", "code"].includes(key)) continue;
    if (value && typeof value === "object") {
      const group = document.createElement("details");
      const label = document.createElement("summary");
      const body = document.createElement("div");
      label.textContent = fieldName(key) + (Array.isArray(value) ? " (" + value.length + ")" : "");
      group.append(label, body);
      group.addEventListener("toggle", () => { if (group.open && !body.hasChildNodes()) renderData(body, value); });
      host.append(group);
    } else {
      const pair = document.createElement("div");
      const label = document.createElement("dt"), answer = document.createElement("dd");
      label.textContent = fieldName(key);
      answer.textContent = fieldValue(key, value);
      pair.append(label, answer);
      facts.append(pair);
    }
  }
  if (facts.childElementCount) host.prepend(facts);
  if (!host.hasChildNodes()) host.textContent = "No records for this market.";
}

function dailyCandleLabels(rows, instrument) {
  // A daily timestamp labels a trading date. Without a reported timezone, wait
  // until that date has ended even in UTC−12 before assigning a final shape.
  let today = new Date(Date.now() - 12 * 3600000).toISOString().slice(0, 10);
  if (instrument?.exchange_timezone) {
    try {
      today = new Intl.DateTimeFormat("en-CA", { timeZone: instrument.exchange_timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(Date.now());
    } catch {}
  }
  const schedule = candleSchedule(instrument);
  const bars = rows.filter(row => /^\d{4}-\d{2}-\d{2}$/.test(row.datetime)).map(row => ({
    date: row.datetime, time: Date.parse(row.datetime) / 1000, complete: row.datetime < today,
    open: marketNumber(row.open), high: marketNumber(row.high), low: marketNumber(row.low), close: marketNumber(row.close),
  })).sort((a, b) => a.time - b.time);
  return new Map(bars.map((bar, index) => {
    if (!bar.complete) return [bar.date, { name: "Unconfirmed", meaning: "This trading date has not been confirmed closed." }];
    const shape = candleShape(bars, index, false, 1440, schedule);
    const pattern = candlePattern(bars, index, 1440, schedule);
    return [bar.date, pattern || (isNamedCandleShape(shape) ? shape : null)];
  }));
}
function renderDailyPrices(rows, instrument) {
  const columns = ["datetime", "close", "open", "high", "low"];
  if (rows.some(row => row.volume != null)) columns.push("volume");
  columns.push("candle");
  const labels = dailyCandleLabels(rows, instrument);
  const table = document.createElement("table");
  table.setAttribute("aria-label", "Daily prices");
  const header = table.createTHead().insertRow();
  for (const name of columns) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = name === "datetime" ? "Date" : fieldName(name);
    header.append(cell);
  }
  const body = table.createTBody();
  for (const record of rows) {
    const row = body.insertRow();
    for (const name of columns) {
      const cell = row.insertCell();
      if (name === "candle") {
        const reading = labels.get(record.datetime);
        cell.textContent = reading?.name || "—";
        cell.title = reading?.meaning || "No named formation identified.";
        continue;
      }
      cell.textContent = fieldValue(name, record[name]);
      if (name === "close") {
        const move = priceDirection(record.close, record.open);
        if (move) {
          cell.dataset.move = move;
          cell.title = move === "up" ? "Above the open" : "Below the open";
        }
      }
    }
  }
  const scroll = document.createElement("div");
  scroll.className = "dailyPricesScroll";
  scroll.tabIndex = 0;
  scroll.setAttribute("role", "region");
  scroll.setAttribute("aria-label", "Scrollable price table");
  scroll.append(table);
  const hint = document.createElement("p");
  hint.className = "dailyPricesHint";
  hint.textContent = "Scroll the table to see all columns.";
  resultNode.append(scroll, hint);
}

function updatePresets() {
  const [, , presets] = assets.find(([id]) => id === assetSelect.value);
  const exampleGroup = $("marketPresets");
  exampleGroup.hidden = !presets.length;
  exampleGroup.replaceChildren(...presets.map(symbol => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = symbol.split("@")[0];
    button.dataset.symbol = symbol;
    return button;
  }));
}

function updateChoices(preferred) {
  datasetSelect.replaceChildren();
  for (const [purpose, entries] of datasetGroups) {
    const choices = entries.filter(([, , , available]) => available.includes(assetSelect.value));
    if (!choices.length) continue;
    const group = document.createElement("optgroup");
    group.label = purpose;
    for (const [id, label] of choices) group.append(new Option(label, id));
    datasetSelect.append(group);
  }
  if ([...datasetSelect.options].some(option => option.value === preferred)) datasetSelect.value = preferred;
  datasetSelect.disabled = false;
  syncSelects(datasetSelect);
}

function syncURL() {
  const market = listing(symbolInput.value);
  if (!market) return;
  const url = new URL(location.href);
  url.searchParams.set("symbol", market.ticker + market.separator + market.code);
  url.searchParams.set("market", assetSelect.value);
  url.searchParams.set("route", datasetSelect.value);
  history.replaceState(null, "", url);
}

function appliesTo(spec, field) {
  return spec?.params.some(param => param.name === field) ?? false;
}

const venueField = market => market.separator === "@" ? "mic_code" : "exchange";

function validMarket(market, route) {
  if (!market) return false;
  return !["/exchange_rate", "/currency_conversion"].includes(route) || /^[^/]+\/[^/]+$/.test(market.ticker);
}

function renderAccess() {
  const route = datasetSelect.value;
  const spec = catalog?.get(route);
  const market = listing(symbolInput.value);
  const canLoad = validMarket(market, route) && spec && provider.canAccess(spec.plan);
  const needsAmount = route === "/currency_conversion";
  const needsCountry = spec && appliesTo(spec, "country") && !appliesTo(spec, "exchange") && !appliesTo(spec, "mic_code");
  $("datasetTerms").hidden = !spec;
  $("datasetPlan").textContent = spec?.plan.split(",").map(titleCase).join(" / ") ?? "";
  $("datasetCost").textContent = spec?.cost ? `${spec.cost} ${spec.cost === 1 ? "credit" : "credits"}` : "Unavailable";
  form.hidden = !canLoad;
  loadButton.disabled = !canLoad || awaitingData;
  $("amountLabel").hidden = !needsAmount;
  $("amount").disabled = !needsAmount;
  $("countryLabel").hidden = !needsCountry;
  let description = datasets.get(route)?.[2] ?? "";
  if (spec && market?.code && !appliesTo(spec, venueField(market))) {
    description += needsCountry ? " This dataset uses the ticker and optional country." :
      " This dataset looks up the symbol alone.";
  }
  $("datasetDescription").textContent = description;
  if (awaitingData || resultNode.hasChildNodes()) return;
  status.textContent = !market ? "Enter one market symbol." : !validMarket(market, route) ? "Enter a currency pair such as EUR/USD." :
    catalogFailed ? "The dataset catalog is unavailable. Reload to try again." :
    !catalog ? "Loading dataset information…" : !spec ? "This dataset is unavailable." :
    !canLoad ? "This dataset is unavailable with the current access." : "";
}

function selectDataset() {
  requestId++;
  awaitingData = false;
  resultNode.replaceChildren();
  resultNode.setAttribute("aria-busy", "false");
  const market = listing(symbolInput.value);
  $("marketMark").innerHTML = market ? logo({ id: market.ticker + market.separator + market.code, ticker: market.ticker, type: assetSelect.value }) : "";
  $("marketName").textContent = market ? [market.ticker, market.code].filter(Boolean).join(" · ") : "";
  $("datasetTitle").textContent = datasets.get(datasetSelect.value)?.[1] ?? "Dataset";
  for (const button of $("marketPresets").querySelectorAll("button"))
    button.setAttribute("aria-pressed", String(button.dataset.symbol === symbolInput.value.trim()));
  renderAccess();
}

function chooseAsset(preferred) {
  updatePresets();
  updateChoices(preferred);
  $("datasetCountry").value = "";
  selectDataset();
}

const initialSymbol = params.get("symbol") || "";
const initialRoute = params.get("route");
const initialAssets = datasets.get(initialRoute)?.[3] ?? [];
const inferredAsset = presetAssets.get(initialSymbol.toUpperCase()) ||
  (initialSymbol.includes("/") ? "forex" : initialSymbol ? "stock" : null);
const initialAsset = params.get("market") ? firstAsset(params.get("market")) :
  initialAssets.length === 1 ? initialAssets[0] : inferredAsset || "stock";
for (const [id, label] of assets) assetSelect.append(new Option(label, id));
assetSelect.value = initialAsset;
syncSelects(assetSelect);
symbolInput.value = initialSymbol || assets.find(([id]) => id === initialAsset)?.[2][0] || "";
chooseAsset(initialRoute || (initialAsset === "forex" ? "/exchange_rate" : "/quote"));
if (initialRoute && datasetSelect.value !== initialRoute) {
  const unavailable = new Option("Choose a dataset", "");
  unavailable.disabled = true;
  datasetSelect.prepend(unavailable);
  datasetSelect.value = "";
  syncSelects(datasetSelect);
  selectDataset();
}

assetSelect.onchange = () => {
  symbolInput.value = assets.find(([id]) => id === assetSelect.value)?.[2][0] ?? "";
  chooseAsset(assetSelect.value === "forex" ? "/exchange_rate" : "/quote");
  syncURL();
};
$("marketPresets").onclick = event => {
  const button = event.target.closest("[data-symbol]");
  if (!button) return;
  symbolInput.value = button.dataset.symbol;
  $("datasetCountry").value = "";
  selectDataset();
  syncURL();
};
symbolInput.oninput = () => {
  $("datasetCountry").value = "";
  selectDataset();
};
symbolInput.onchange = syncURL;
datasetSelect.onchange = () => { selectDataset(); syncURL(); };
$("datasetCountry").oninput = selectDataset;
$("amount").oninput = selectDataset;

form.onsubmit = async event => {
  event.preventDefault();
  const market = listing(symbolInput.value);
  const route = datasetSelect.value;
  const spec = catalog?.get(route);
  if (awaitingData || !validMarket(market, route) || !spec || !provider.canAccess(spec.plan)) return;
  const query = { symbol: market.ticker };
  const venue = venueField(market);
  if (market.code && appliesTo(spec, venue)) query[venue] = market.code;
  if (!$("countryLabel").hidden && $("datasetCountry").value.trim()) query.country = $("datasetCountry").value.trim();
  if (route === "/currency_conversion") query.amount = $("amount").value;
  if (route === "/time_series") Object.assign(query, { interval: "1day", outputsize: "30" });
  const ticket = ++requestId;
  awaitingData = loadButton.disabled = true;
  resultNode.replaceChildren();
  resultNode.setAttribute("aria-busy", "true");
  status.textContent = "Loading " + datasets.get(route)[1].toLowerCase() + "…";
  try {
    const { result } = await api("/api/run", { route, params: query });
    if (ticket !== requestId) return;
    const rows = Array.isArray(result?.values) ? result.values : result;
    if (route === "/time_series" && Array.isArray(rows) && rows.length) renderDailyPrices(rows, { ...query, ...result.meta });
    else if (route === "/quote") renderQuote(rows);
    else renderData(resultNode, rows);
    status.textContent = "Data loaded.";
  } catch (error) {
    if (ticket === requestId) status.textContent = marketDataMessage(error, "This dataset could not be loaded.");
  } finally {
    if (ticket === requestId) {
      awaitingData = loadButton.disabled = false;
      resultNode.setAttribute("aria-busy", "false");
    }
  }
};

void Promise.all([api("/api/catalog"), provider.ready]).then(([entries]) => {
  catalog = new Map(entries.filter(item => item.method === "GET").map(item => [item.route, item]));
  renderAccess();
}).catch(() => {
  catalogFailed = true;
  renderAccess();
});
function openLinkedDialog() {
  const target = { "#connection": "connection", "#explorer": "explorer", "#agent-api": "agentApi" }[location.hash];
  if (target) $(target).click();
}
window.addEventListener("hashchange", openLinkedDialog);
openLinkedDialog();
