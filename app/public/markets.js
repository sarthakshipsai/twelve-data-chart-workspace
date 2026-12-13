import { api, esc, icon, modal, marketDataMessage } from "./shared.js";
import { cacheProviderLogo, hasInstrumentArtwork } from "./instrument-art.js";

export const defaults = [
  {
    id: "BTC/USD",
    ticker: "BTC/USD",
    name: "Bitcoin",
    type: "Crypto spot",
    currency: "USD",
  },
  {
    id: "ETH/USD",
    ticker: "ETH/USD",
    name: "Ethereum",
    type: "Crypto spot",
    currency: "USD",
  },
  {
    id: "AAPL",
    ticker: "AAPL",
    name: "Apple Inc.",
    type: "Common Stock",
    exchange: "NASDAQ",
    currency: "USD",
  },
];
export function instrumentData(row, meta = {}, refreshChart) {
  const type = String(meta.type || row.type || "");
  const instrument = {
    ...row,
    name: row.name || meta.name,
    mic: row.mic || meta.mic_code,
    exchange: row.exchange || meta.exchange,
    type,
  };
  let routes;
  if (/money market/i.test(type))
    routes = [["Fund detail", "/money_market_funds/world"]];
  else if (/etf|exchange traded/i.test(type))
    routes = [
      ["Fund overview", "/etfs/world/summary"],
      ["Holdings", "/etfs/world/composition"],
      ["Performance", "/etfs/world/performance"],
      ["Risk", "/etfs/world/risk"],
    ];
  else if (/fund/i.test(type))
    routes = [
      ["Fund overview", "/mutual_funds/world/summary"],
      ["Holdings", "/mutual_funds/world/composition"],
      ["Ratings", "/mutual_funds/world/ratings"],
    ];
  else if (/stock|equity|receipt|reit/i.test(type))
    routes = [
      ["Company profile", "/profile"],
      ["Financial statements", "/income_statement"],
      ["Dividends", "/dividends"],
      ["Revenue estimates", "/revenue_estimate"],
      ["SEC filings", "/edgar_filings/archive"],
    ];
  else if (/crypto|digital|forex|currency/i.test(type))
    routes = [
      ["Exchange rate", "/exchange_rate"],
      ["Currency conversion", "/currency_conversion"],
    ];
  else
    routes = [
      ["Historical prices", "/time_series"],
      ["End-of-day price", "/eod"],
    ];
  const browse = (route) =>
    "/data.html?" + new URLSearchParams({ symbol: row.id, market: type, route });
  modal(
    row.ticker + " market data",
    '<p class="subtle">' +
      esc(
        [
          row.name,
          type,
          row.exchange || meta.exchange,
          meta.currency || row.currency,
        ]
          .filter(Boolean)
          .join(" · "),
      ) +
      "</p>" +
      (!hasInstrumentArtwork(instrument)
        ? '<button class="raised" id="loadLogo">Load instrument logo · 1 credit</button> '
        : "") +
      '<button class="raised" id="readQuote">Load quote details · 1 credit</button><div id="quoteResult" role="status"></div><div class="marketLinks">' +
      routes
        .map(
          ([label, route]) =>
            '<a href="' +
            esc(browse(route)) +
            '">' +
            esc(label) +
            icon("chev") +
            "</a>",
        )
        .join("") +
      '<a href="' +
      esc(browse("/quote")) +
      '">Market overview' +
      icon("chev") +
      "</a></div>",
  );
  const box = document.getElementById("quoteResult"),
    btn = document.getElementById("readQuote");
  const [, separator, venue] = row.id.match(/([@:])(.+)$/) || [];
  const params = { symbol: row.ticker };
  if (venue) params[separator === "@" ? "mic_code" : "exchange"] = venue;
  const loadLogo = document.getElementById("loadLogo");
  if (loadLogo)
    loadLogo.onclick = async () => {
      loadLogo.disabled = true;
      try {
        const artworkParams = { ...params };
        if (!venue && instrument.mic) artworkParams.mic_code = instrument.mic;
        else if (!venue && instrument.exchange)
          artworkParams.exchange = instrument.exchange;
        if (row.country) artworkParams.country = row.country;
        const { result } = await api("/api/run", {
          route: "/logo",
          params: artworkParams,
        });
        if (!(await cacheProviderLogo(instrument, result)))
          throw Error("Logo unavailable for this listing.");
        refreshChart();
        loadLogo.hidden = true;
      } catch (e) {
        box.textContent = marketDataMessage(e, "A logo is unavailable for this listing.");
        loadLogo.disabled = false;
      }
    };
  btn.onclick = async () => {
    btn.disabled = true;
    try {
      const { result: q } = await api("/api/run", { route: "/quote", params });
      const fields = [
        ["Trading date", q.datetime],
        [
          "Market",
          q.is_market_open == null
            ? null
            : q.is_market_open
              ? "Open"
              : "Closed",
        ],
        ["Last price", q.close],
        ["Previous close", q.previous_close],
        ["Day low", q.low],
        ["Day high", q.high],
        [
          "Day change",
          q.percent_change == null ? null : q.percent_change + "%",
        ],
        ["Volume", q.volume],
        ["Average volume", q.average_volume],
        ["52-week range", q.fifty_two_week?.range],
      ];
      box.innerHTML = fields
        .filter(([, v]) => v != null && v !== "")
        .map(
          ([k, v]) =>
            '<div class="sessionRow"><span>' +
            esc(k) +
            "</span><strong>" +
            esc(v) +
            "</strong></div>",
        )
        .join("");
      btn.hidden = true;
    } catch (e) {
      box.textContent = marketDataMessage(e, "The quote could not be loaded.");
      btn.disabled = false;
    }
  };
}
