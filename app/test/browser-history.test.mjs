import assert from "node:assert/strict";
import test from "node:test";
import { openAnalystThreads } from "../public/analyst-thread.js";
import { openResearchHistory } from "../public/research-history.js";

function tabs() {
  const values = new Map();
  const pending = [];
  const storage = {
    get length() { return values.size; },
    key: (i) => [...values.keys()][i],
    getItem: (name) => values.get(name),
    setItem: (name, value) => values.set(name, value),
    removeItem: (name) => values.delete(name),
  };
  const locks = { request: (_name, action) => new Promise((resolve) => pending.push(() => resolve(action()))) };
  const compact = async () => {
    while (pending.length) {
      pending.shift()();
      await Promise.resolve();
    }
    assert.equal([...values.keys()].some((key) => key.includes(":pending:")), false);
  };
  return { storage, locks, compact, values };
}

test("Analyst merges stale tabs across listings and within the same listing before and after journal cleanup", async () => {
  const { storage, locks, compact } = tabs();
  const first = openAnalystThreads(storage, locks), second = openAnalystThreads(storage, locks);
  const firstBtc = first.open("BTC/USD"), secondBtc = second.open("BTC/USD");
  const original = first.turn(firstBtc, { question: "First", answer: { body: "Initial" } });
  first.draft(firstBtc, "Open draft");
  second.turn(secondBtc, { question: "Second", answer: { body: "Other tab" } });
  second.turn(second.open("ETH/USD"), { question: "Ether", answer: { body: "Other listing" } });
  first.flush();
  second.flush();
  const assertThreads = (store, firstBody) => {
    const btc = store.open("BTC/USD");
    assert.equal(btc.draft, "Open draft");
    assert.deepEqual(btc.turns.map(({ answer }) => answer.body).sort(), [firstBody, "Other tab"].sort());
    assert.equal(store.open("ETH/USD").turns.length, 1);
  };
  assertThreads(openAnalystThreads(storage, locks), "Initial");
  await compact();
  assertThreads(openAnalystThreads(storage, locks), "Initial");
  first.turn(firstBtc, { question: "First", answer: { body: "Updated" } }, original);
  first.flush();
  await compact();
  assertThreads(openAnalystThreads(storage, locks), "Updated");
});

test("Research merges separate chats, same-chat messages, and independent drafts and saved strategies", async () => {
  const { storage, locks, compact, values } = tabs();
  const base = { id: "room", draft: "Original", entries: [{ type: "user", text: "Legacy question" }] };
  values.set("td-research-chats", JSON.stringify({ active: "room", chats: [base], saved: [] }));
  const first = openResearchHistory(storage, 20, locks), second = openResearchHistory(storage, 20, locks);
  const fromA = first.initial.chats[0], fromB = second.initial.chats[0];
  fromA.draft = "New draft";
  fromA.entries.push({ id: "note-a", type: "assistant", text: "From first tab" });
  fromB.entries.push({ id: "note-b", type: "assistant", text: "From second tab" });
  first.save({ active: "room", chats: [fromA], saved: [{ id: "plan-a", plan: { mode: "screen" } }] });
  second.save({ active: "other", chats: [fromB, { id: "other", entries: [{ id: "note-c", type: "user", text: "Different chat" }] }],
    saved: [{ id: "plan-b", plan: { mode: "backtest" } }] });
  const assertState = () => {
    const state = openResearchHistory(storage, 20, locks).initial;
    assert.equal(state.active, "other");
    const room = state.chats.find(({ id }) => id === "room");
    assert.equal(room.draft, "New draft");
    assert.deepEqual(room.entries.map(({ text }) => text).sort(), ["From first tab", "From second tab", "Legacy question"]);
    assert.deepEqual(state.saved.map(({ id }) => id).sort(), ["plan-a", "plan-b"]);
  };
  assertState();
  await compact();
  assertState();
});
