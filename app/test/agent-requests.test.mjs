import assert from "node:assert/strict";
import test from "node:test";
import { api } from "../public/shared.js";

test("workspace reads and writes propagate the server response", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (path, options) => {
    requests.push({ path, options });
    return Response.json({ symbol: "BTC/USD" });
  });
  const signal = new AbortController().signal;
  assert.deepEqual(await api("/api/v1/workspace", undefined, signal), { symbol: "BTC/USD" });
  assert.deepEqual(requests[0].options, { signal });
  await api("/api/v1/research/chart", { question: "Summarize the chart" });
  assert.equal(requests[1].options.method, "POST");
  assert.deepEqual(JSON.parse(requests[1].options.body), { question: "Summarize the chart" });
});

test("workspace API errors preserve server status and cancellation", async (t) => {
  const upstream = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "View unavailable" }, { status: 409 }));
  await assert.rejects(api("/api/v1/workspace"), { message: "View unavailable", status: 409 });
  upstream.mock.mockImplementation(async () => { throw new DOMException("Canceled", "AbortError"); });
  await assert.rejects(api("/api/v1/workspace"), { name: "AbortError" });
});
