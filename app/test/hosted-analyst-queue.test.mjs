import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { askChartModel, createHostedAnalyst } from "../research-model.mjs";

function controlledRunner() {
  const started = [];
  const pending = new Map();
  return {
    started,
    run(instructions, { question }, signal) {
      assert.equal(pending.size, 0, "Only one model call may run at a time");
      started.push(question);
      const { promise, resolve, reject } = Promise.withResolvers();
      pending.set(question, () => {
        pending.delete(question);
        if (signal?.aborted) reject(signal.reason);
        else resolve(instructions + ": " + question);
      });
      return promise;
    },
    finish(question) {
      assert.ok(pending.has(question), "The requested model call is active");
      pending.get(question)();
    },
  };
}

test("the hosted native model serves retained prompts FIFO and rejects a full queue", async (t) => {
  const runner = controlledRunner();
  const model = createHostedAnalyst({ run: runner.run });
  const clear = t.mock.method(globalThis, "clearTimeout");
  const abandoned = new AbortController();
  const nextVisitor = new AbortController();
  const first = model("Chart prompt", { question: "Visitor 1" });
  const gone = model("Chat prompt", { question: "Abandoned" }, abandoned.signal);
  const second = model("Chat prompt", { question: "Visitor 2" }, nextVisitor.signal);
  const third = model("Chart prompt", { question: "Visitor 3" });
  await assert.rejects(model("Chat prompt", { question: "Overflow" }), { status: 429, message: /queue is full/ });
  assert.deepEqual(runner.started, ["Visitor 1"]);
  assert.equal(getEventListeners(abandoned.signal, "abort").length, 1);
  assert.equal(getEventListeners(nextVisitor.signal, "abort").length, 1);

  const abandonedResult = assert.rejects(gone, { status: 499 });
  abandoned.abort();
  await abandonedResult;
  assert.equal(clear.mock.callCount(), 1);
  assert.equal(getEventListeners(abandoned.signal, "abort").length, 0);
  const fourth = model("Chat prompt", { question: "Visitor 4" });

  runner.finish("Visitor 1");
  assert.equal(await first, "Chart prompt: Visitor 1");
  await setImmediate();
  assert.deepEqual(runner.started, ["Visitor 1", "Visitor 2"]);
  assert.equal(clear.mock.callCount(), 2);
  assert.equal(getEventListeners(nextVisitor.signal, "abort").length, 0);
  runner.finish("Visitor 2");
  assert.equal(await second, "Chat prompt: Visitor 2");
  await setImmediate();
  runner.finish("Visitor 3");
  assert.equal(await third, "Chart prompt: Visitor 3");
  await setImmediate();
  runner.finish("Visitor 4");
  assert.equal(await fourth, "Chat prompt: Visitor 4");
  assert.equal(clear.mock.callCount(), 4);
  assert.deepEqual(runner.started, ["Visitor 1", "Visitor 2", "Visitor 3", "Visitor 4"]);
});

test("a hosted wait expires and releases capacity while an aborted active call settles", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const runner = controlledRunner();
  const model = createHostedAnalyst({ run: runner.run, maxWaiting: 1, waitMs: 50 });
  const activeVisitor = new AbortController();
  const marker = new Error("Client closed");
  const waiter = new AbortController();
  const ask = (question, signal) => model("Prompt", { question }, signal);
  const active = ask("Active", activeVisitor.signal);
  const expired = assert.rejects(ask("Expired", waiter.signal), { status: 429, message: /did not start in time/ });
  t.mock.timers.tick(49);
  await assert.rejects(ask("Overflow"), { status: 429, message: /queue is full/ });
  t.mock.timers.tick(1);
  await expired;
  assert.equal(getEventListeners(waiter.signal, "abort").length, 0);
  assert.deepEqual(runner.started, ["Active"]);

  // The running process retains its slot until it has stopped.
  const activeResult = assert.rejects(active, error => error === marker);
  activeVisitor.abort(marker);
  const replacement = ask("Replacement");
  await assert.rejects(ask("Overflow again"), { status: 429, message: /queue is full/ });
  runner.finish("Active");
  await activeResult;
  await setImmediate();
  assert.deepEqual(runner.started, ["Active", "Replacement"]);
  runner.finish("Replacement");
  assert.equal(await replacement, "Prompt: Replacement");

  const after = ask("Idle");
  await Promise.resolve();
  runner.finish("Idle");
  assert.equal(await after, "Prompt: Idle");
});

test("a queued chart question keeps the original 115-second deadline", async (t) => {
  const runner = controlledRunner();
  const model = createHostedAnalyst({ run: runner.run, maxWaiting: 1 });
  const deadline = new AbortController();
  const timeout = t.mock.method(AbortSignal, "timeout", () => deadline.signal);
  const active = model("Prompt", { question: "Active" });
  const chart = { symbol: "BTC/USD", intervalMinutes: 1, candles: [
    { time: 1700000000, open: 100, high: 105, low: 90, close: 102, complete: true },
  ] };
  const done = assert.rejects(askChartModel({ question: "Read the price move" }, chart, undefined, { model }), { status: 499 });
  assert.equal(timeout.mock.callCount(), 1);
  assert.equal(timeout.mock.calls[0].arguments[0], 115_000);
  assert.equal(getEventListeners(deadline.signal, "abort").length, 1);
  deadline.abort(new DOMException("Chart deadline reached", "TimeoutError"));
  await done;
  assert.equal(getEventListeners(deadline.signal, "abort").length, 0);
  assert.deepEqual(runner.started, ["Active"]);
  runner.finish("Active");
  await active;
});
