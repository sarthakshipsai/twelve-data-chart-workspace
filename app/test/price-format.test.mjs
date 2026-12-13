import test from "node:test";
import assert from "node:assert/strict";
import { forexPipSize, priceFormatter } from "../public/price-format.js";

test("pip sizes use spot FX metadata and the quote currency on qualified symbols", () => {
  assert.equal(forexPipSize({ id: "AUD/USD", type: "Physical Currency" }), 0.0001);
  assert.equal(forexPipSize({ id: "EUR/JPY@VENUE", type: "Forex" }), 0.01);
  assert.equal(forexPipSize({ ticker: "XAU/USD", type: "Physical Currency" }), null);
  assert.equal(forexPipSize({ ticker: "BTC/USD", type: "Digital Currency" }), null);
  assert.equal(forexPipSize({ ticker: "AAPL", type: "Common Stock" }), null);
});

test("chart prices preserve fractional forex quotes and tiny nonzero coin prices", () => {
  const euro = priceFormatter({ type: "Physical Currency", ticker: "EUR/USD" });
  const jpy = priceFormatter({ type: "Forex", ticker: "USD/JPY" });
  assert.equal(euro(1.07951), "1.07951");
  assert.equal(jpy(151.873), "151.873");
  assert.equal(jpy(151.8), "151.800");
  assert.equal(priceFormatter()(0.000000001234), "0.000000001234");
  assert.equal(priceFormatter()(48999), "48,999.00");
  assert.equal(euro(null), "—");
});
