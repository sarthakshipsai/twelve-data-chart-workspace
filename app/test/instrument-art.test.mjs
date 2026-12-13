import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  cacheProviderLogo,
  hasInstrumentArtwork,
  instrumentArtwork,
  loadInstrumentArtwork,
} from "../public/instrument-art.js";
import {
  coinMarks,
  currencyFlags,
  issuerMarks,
} from "../public/instrument-catalog.js";
import { logo } from "../public/shared.js";

const sources = (row) => instrumentArtwork(row).parts.map((slot) => slot.url);
const listing = (ticker, type, extra = {}) => ({ id: ticker, ticker, type, ...extra });

test("a crypto ticker collision cannot reuse another token's mark", () => {
  assert.deepEqual(sources(listing("DOT/USD", "Crypto spot", { name: "Dotcoin" })), [""]);
  assert.deepEqual(
    sources(listing("pDOTn/USD", "Crypto spot", { name: "Polkadot" })),
    ["/logos/dot.png"],
  );
  assert.deepEqual(
    sources(listing("ARB/USD", "Crypto spot", { name: "ARbit" })),
    [""],
  );
  assert.deepEqual(
    sources(listing("ARB/USD", "Crypto spot", { name: "Arbitrum" })),
    ["/logos/crypto/arb.png"],
  );
});

test("matching equity symbols still distinguish exchanges and issuers", () => {
  const tokyo = listing("6758", "Common Stock", {
    id: "6758@XJPX", name: "Sony Group Corp.",
  });
  assert.deepEqual(sources(tokyo), ["/logos/equity/sony-com.png"]);
  assert.deepEqual(sources({ ...tokyo, id: "6758@XTAI" }), [""]);
  assert.deepEqual(sources({ ...tokyo, name: "A-SPINE Asia Co., Ltd." }), [""]);
  const merck = listing("MRK", "Common Stock");
  assert.deepEqual(sources({ ...merck, id: "MRK@XNYS" }), ["/logos/equity/merck-com.png"]);
  assert.deepEqual(sources({ ...merck, id: "MRK@XETR" }), ["/logos/equity/merckgroup-com.png"]);
  assert.deepEqual(sources(merck), [""]);
});

test("FX uses two independently sourced flags, while metals and units retain their codes", () => {
  assert.deepEqual(sources(listing("EUR/JPY", "Forex")), [
    "/logos/flags/eu.svg", "/logos/flags/jp.svg",
  ]);
  assert.deepEqual(sources(listing("USD/XOF", "Forex")), ["/logos/flags/us.svg", ""]);
  assert.deepEqual(sources(listing("XAU/USD", "Forex")), ["", "/logos/flags/us.svg"]);
  assert.deepEqual(sources(listing("XAU/USD", "Commodity")), [""]);
  assert.match(logo(listing("XAU/USD", "Commodity")), />XAU<\/span>/);
  assert.doesNotMatch(logo(listing("NONE", "Common Stock")), /<img/);
});

test("only a decodable provider image for the requested listing is cached", async (t) => {
  const outputs = new Map();
  const oldImage = globalThis.Image;
  const oldStorage = globalThis.localStorage;
  globalThis.Image = class {
    decode() {
      return this.src.endsWith("bad.example") ? Promise.reject() : Promise.resolve();
    }
  };
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key) => outputs.get(key) ?? null, setItem: (key, value) => outputs.set(key, value) },
  });
  t.after(() => {
    if (oldImage) globalThis.Image = oldImage;
    else delete globalThis.Image;
    if (oldStorage) Object.defineProperty(globalThis, "localStorage", { value: oldStorage, configurable: true });
    else delete globalThis.localStorage;
  });
  const row = listing("TEST", "Common Stock", { id: "TEST@XNYS" });
  const url = "https://api.twelvedata.com/logo/company.example";
  assert.equal(await cacheProviderLogo(row, { meta: { symbol: "WRONG" }, url }), false);
  assert.equal(await cacheProviderLogo(row, { meta: { symbol: "TEST", mic_code: "XETR" }, url }), false);
  assert.equal(await cacheProviderLogo(row, { meta: { symbol: "TEST" }, url: "https://example.com/mark.png" }), false);
  assert.equal(await cacheProviderLogo(row, { meta: { symbol: "TEST" }, url: "https://api.twelvedata.com/logo/bad.example" }), false);
  assert.equal(await cacheProviderLogo(row, { meta: { symbol: "TEST" }, url: url + "?apikey=hidden" }), false);
  assert.equal(await cacheProviderLogo(row, { meta: { symbol: "TEST" }, url }), true);
  assert.deepEqual(sources(row), [url]);
  assert.equal(hasInstrumentArtwork({ ...row, id: "TEST@XETR" }), false);
  assert.deepEqual(sources({ ...row, id: "TEST", exchange: "NYSE" }), [url]);
  assert.deepEqual(sources({ ...row, id: "TEST", exchange: "XETRA" }), [""]);
  const token = listing("UNLISTED/USD", "Crypto spot");
  const coin = "https://logo.twelvedata.com/crypto/unlisted.png";
  assert.equal(await cacheProviderLogo(token, { meta: { symbol: token.ticker }, logo_base: url }), false);
  assert.equal(await cacheProviderLogo(token, { meta: { symbol: token.ticker }, logo_base: coin }), true);
  assert.deepEqual(sources({ id: token.id }), [coin]);
  const forex = listing("USD/XOF", "Forex");
  const quote = "https://logo.twelvedata.com/forex/xof.png";
  assert.equal(await cacheProviderLogo(forex, { meta: { symbol: forex.ticker }, logo_quote: quote }), true);
  assert.deepEqual(sources(forex), ["/logos/flags/us.svg", quote]);
});

test("automatic artwork deduplicates and bounds credit attempts, including provider failures", async (t) => {
  const actualTime = Date.now;
  let now = 1_000_000_000_000;
  Date.now = () => now;
  t.after(() => { Date.now = actualTime; });
  const calls = [];
  const request = async (params) => {
    calls.push(params);
    if (params.symbol === "BLOCKED") throw Object.assign(new Error(), { status: 429 });
    return { meta: { symbol: params.symbol } };
  };
  const equity = (ticker) => listing(ticker, "Common Stock", { mic: "XLON", country: "GB" });
  assert.equal(await loadInstrumentArtwork(listing("AAPL", "Common Stock"), request), false);
  assert.equal(await loadInstrumentArtwork(listing("UNQUALIFIED", "Common Stock"), request), false);
  assert.equal(calls.length, 0);

  const first = loadInstrumentArtwork(equity("MISSING"), request);
  assert.equal(loadInstrumentArtwork(equity("MISSING"), request), first);
  assert.equal(await first, false);
  assert.deepEqual(calls, [{ symbol: "MISSING", mic_code: "XLON", country: "GB" }]);
  assert.equal(await loadInstrumentArtwork(equity("SECOND"), request), false);
  now += 60_000;
  assert.equal(await loadInstrumentArtwork(equity("MISSING"), request), false);
  assert.equal(calls.length, 1);
  assert.equal(await loadInstrumentArtwork(equity("BLOCKED"), request), false);
  now += 60_000;
  assert.equal(await loadInstrumentArtwork(equity("SECOND"), request), false);
  assert.equal(calls.length, 2);
  now += 60_000;
  await loadInstrumentArtwork(equity("SECOND"), request);
  now += 60_000;
  await loadInstrumentArtwork(equity("THIRD"), request);
  now += 60_000;
  await loadInstrumentArtwork(equity("FOURTH"), request);
  assert.deepEqual(calls.map(({ symbol }) => symbol), ["MISSING", "BLOCKED", "SECOND", "THIRD"]);
  now += 86_400_000;
  await loadInstrumentArtwork(equity("FOURTH"), request);
  assert.equal(calls.at(-1).symbol, "FOURTH");
});

test("every bundled artwork resolves to a nonempty attributed file", () => {
  const root = new URL("../public/", import.meta.url);
  const attribution = JSON.parse(readFileSync(new URL("logos/sources.json", root)));
  const paths = new Set([
    ...Object.values(coinMarks).map(({ path }) => path),
    ...Object.values(issuerMarks).flat().map(({ path }) => path),
    ...Object.values(currencyFlags).map((code) => "/logos/flags/" + code + ".svg"),
  ]);
  for (const path of paths) {
    assert.ok(readFileSync(new URL(path.slice(1), root)).length, path);
    assert.ok(attribution[path.slice(7)].startsWith("https://"), path);
  }
});
