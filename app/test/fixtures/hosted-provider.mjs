import assert from "node:assert/strict";

const durations = { "1min": 60, "5min": 300, "15min": 900, "1h": 3600, "4h": 14400, "1day": 86400 };
globalThis.fetch = async (input, { headers } = {}) => {
  const url = new URL(input);
  assert.equal(url.host, "api.twelvedata.com");
  assert.equal(new Headers(headers).get("authorization"), "apikey hosted-fixture-key");
  if (url.pathname === "/api_usage") return Response.json({ plan_category: "pro", plan_limit: 610, plan_daily_limit: 12000 });
  assert.ok(["/time_series", "/rsi", "/quote", "/symbol_search"].includes(url.pathname), url.pathname);
  const symbol = url.searchParams.get("symbol");
  if (process.send && url.pathname === "/time_series") {
    if (/^HOLD[ABC]$/.test(symbol)) {
      await new Promise((resolve) => {
        function release(message) {
          if (message?.release !== symbol) return;
          process.off("message", release);
          resolve();
        }
        process.on("message", release);
        process.send({ heldHistory: symbol });
      });
    } else if (symbol === "NEVER") process.send({ unexpectedHistory: symbol });
  }
  const interval = url.searchParams.get("interval");
  const step = durations[interval] || 60;
  const end = Math.floor(Date.now() / 1000 / step) * step;
  const base = symbol === "ETH/USD" ? 300 : 100;
  const values = Array.from({ length: 96 }, (_, index) => {
    const close = base + index / 100;
    const stamp = new Date((end - (96 - index) * step) * 1000).toISOString();
    return { datetime: step === 86400 ? stamp.slice(0, 10) : stamp.slice(0, 19), open: close - .1, high: close + .2, low: close - .2, close, volume: 200, rsi: 48 };
  });
  return Response.json({ meta: { symbol, type: "Digital Currency", exchange_timezone: "UTC", currency: "USD" }, values });
};

globalThis.WebSocket = class {
  constructor(input) {
    assert.equal(new URL(input).hostname, "ws.twelvedata.com");
    this.readyState = 1;
    queueMicrotask(() => this.onopen?.());
  }
  send(payload) {
    const message = JSON.parse(payload);
    if (message.action === "subscribe") queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ event: "subscribe-status", status: "ok" }) }));
  }
  close() { this.readyState = 3; }
};
