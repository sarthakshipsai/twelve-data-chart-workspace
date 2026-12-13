export const marketAliases = {
  bitcoin: "BTC/USD", btc: "BTC/USD", ethereum: "ETH/USD", ether: "ETH/USD", eth: "ETH/USD",
  solana: "SOL/USD", sol: "SOL/USD", dogecoin: "DOGE/USD", ripple: "XRP/USD",
  apple: "AAPL", microsoft: "MSFT", nvidia: "NVDA", tesla: "TSLA", amazon: "AMZN",
  meta: "META", alphabet: "GOOGL", google: "GOOGL", netflix: "NFLX",
};

// Identify markets explicitly named in a chart question. Timeframes, study
// names and ratios such as high/low are ordinary chart vocabulary.
const quoteCodes = new Set((Intl.supportedValuesOf?.("currency") || []).concat(
  "USD EUR JPY AUD GBP CAD NZD CHF CNH BTC ETH BNB USDT USDC DAI BTCB FDUSD BUSD TUSD".split(" ")
));
const reserved = /^(?:RSI|EMA|SMA|BPS|BOLLINGER|MACD|ATR|VWAP|WMA|OHLCV?|OBV|CCI|ROC|ADX|FX|ETF|API|MCP|UTC|GMT|DST|DUBAI|HIGH|LOW|OPEN|CLOSE|VOL|AI|H[1-9]|[MHDW]\d+|[A-Z]+\d+)$/;
const explicitPair = /\b([a-z\d]{1,16})\s*\/\s*([a-z\d]{2,12})(?:([@:])([\w.-]+))?/gi;

export function chartMarketRequest(question, current, known = []) {
  const choices = new Map();
  const active = String(current?.ticker || current?.id || "").split(/[@:]/)[0].toUpperCase();
  const add = (value, venue = "", spokenAlias = false) => {
    const ticker = value.toUpperCase();
    const key = spokenAlias && ticker.endsWith("/USD") && active.split("/")[0] === ticker.split("/")[0] ? active : ticker;
    choices.set(key + (venue ? "|" + venue.toUpperCase() : ""), { ticker: key, venue });
  };
  let remaining = question.replace(explicitPair, (whole, base, quote, separator, venue) => {
    if (quoteCodes.has(quote.toUpperCase())) add(base + "/" + quote, venue);
    return " ";
  });
  remaining = remaining.replace(/\b([A-Z][A-Z0-9.-]{0,12})@([A-Z0-9]{4})\b/gi, (_, ticker, venue) => {
    add(ticker, venue); return " ";
  });
  const knownNames = new Map(known.map(row => [String(row.ticker).toLowerCase(), row.ticker]));
  for (const word of remaining.matchAll(/[$]?[a-z][a-z\d.-]*\b/gi)) {
    const raw = word[0], token = raw.replace(/^\$/, "").replace(/\.$/, ""), upper = token.toUpperCase(), lower = token.toLowerCase();
    if (reserved.test(upper) || quoteCodes.has(upper) && !Object.hasOwn(marketAliases, lower)) continue;
    if (Object.hasOwn(marketAliases, lower)) { add(marketAliases[lower], "", true); continue; }
    const compact = /^([A-Z\d]{2,12}?)(USDT|USDC|USD|EUR|JPY|GBP|CHF|AUD|CAD|NZD|BTC|ETH)$/.exec(upper);
    if (compact && (token === upper || quoteCodes.has(compact[1]) || Object.hasOwn(marketAliases, compact[1].toLowerCase()))) {
      add(compact[1] + "/" + compact[2]); continue;
    }
    if (knownNames.has(lower)) { add(knownNames.get(lower)); continue; }
    const before = remaining.slice(0, word.index);
    if (raw.startsWith("$") || /(?:\b(?:ticker|symbol)\s+|\b(?:look at|analy[sz]e|open|switch to|chart of)\s+)$/i.test(before) && token === upper && /^[A-Z][A-Z.\d-]{0,11}$/.test(token))
      add(upper);
  }
  if (choices.size > 1) return { message: "This chart follows one listing at a time. Which market should I open: " + [...choices.values()].map(row => row.ticker).join(" or ") + "?" };
  return choices.values().next().value || null;
}
