import test from "node:test";
import assert from "node:assert/strict";
import { chartMarketRequest } from "../public/analyst-market.js";

test("chart questions resolve explicit market requests independently of the visible interval", () => {
  const active = { ticker: "ETH/USDT" };
  assert.deepEqual(chartMarketRequest("Scan bitcoin on the one-hour chart", active), { ticker:"BTC/USD", venue:"" });
  assert.deepEqual(chartMarketRequest("Show ether on 4h", active), { ticker:"ETH/USDT", venue:"" });
  assert.deepEqual(chartMarketRequest("Look at AUD/USD@OANDA", active), { ticker:"AUD/USD", venue:"OANDA" });
  assert.deepEqual(chartMarketRequest("Check $SHOP", active), { ticker:"SHOP", venue:"" });
  assert.match(chartMarketRequest("Compare Apple and Bitcoin", active).message, /AAPL or BTC\/USD/);
  assert.equal(chartMarketRequest("Was the high/low range above EMA20 on the 1h chart?", active), null);
});
