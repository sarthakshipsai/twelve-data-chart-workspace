import assert from "node:assert/strict";
import test from "node:test";
import { api, readAgentRequests } from "../public/shared.js";

function useSessionStorage(t, storage) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, ...storage });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "sessionStorage", previous);
    else delete globalThis.sessionStorage;
  });
}

test("agent request history persists only bounded, normalized response metadata", async (t) => {
  let stored = JSON.stringify([{ method: { toString: "invalid" } }]);
  useSessionStorage(t, { value: {
    getItem: () => stored,
    setItem: (_key, value) => { stored = value; },
  } });
  t.mock.method(globalThis, "fetch", async (path) => path.includes("/pattern-scan?")
    ? Response.json({ error: "internal provider details" }, { status: 409 })
    : Response.json({ answer: "private response" }));

  for (let index = 0; index < 13; index++) await api("/api/v1/workspace?symbol=private-symbol");
  await api("/api/v1/workspace?symbol=private-symbol", {});
  await api("/api/run", { token: "private-token" });
  await api("https://elsewhere.example/api/v1/workspace");
  assert.deepEqual(await api("/api/v1/research/chart", { question: "private prompt" }), { answer: "private response" });
  await api("/api/v1/snapshots/private-snapshot-id?token=private-token");
  await api("/api/v1/research/runs/private-run-id#anchor");
  await assert.rejects(api("/api/v1/pattern-scan?symbol=private-symbol", {}), { status: 409 });

  const history = readAgentRequests();
  assert.equal(history.length, 12);
  assert.deepEqual(history.map(({ method, path, status }) => [method, path, status]), [
    ["POST", "/api/v1/pattern-scan", 409],
    ["GET", "/api/v1/research/runs/{id}", 200],
    ["GET", "/api/v1/snapshots/{id}", 200],
    ["POST", "/api/v1/research/chart", 200],
    ...Array.from({ length: 8 }, () => ["GET", "/api/v1/workspace", 200]),
  ]);
  assert.ok(history.every(({ durationMs }) => Number.isInteger(durationMs) && durationMs >= 0));
  assert.doesNotMatch(stored, /private|internal|elsewhere/);
  assert.deepEqual((await import("../public/shared.js?new-page")).readAgentRequests(), history);
});

test("agent request history keeps requests usable without session storage", async (t) => {
  useSessionStorage(t, { get() { throw new Error("Storage unavailable"); } });
  t.mock.method(globalThis, "fetch", async (_path, { signal }) => {
    if (signal?.aborted) throw signal.reason;
    throw new TypeError("Sensitive network diagnostics");
  });

  await assert.rejects(api("/api/v1/workspace"), TypeError);
  await assert.rejects(api("/api/v1/pattern-scan", {}, AbortSignal.abort()), { name: "AbortError" });
  assert.deepEqual(readAgentRequests().map(({ status }) => status), ["Aborted", "Network error"]);
});
