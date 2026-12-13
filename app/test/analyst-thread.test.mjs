import assert from "node:assert/strict";
import test from "node:test";
import { analystSnapshotLink, maxAnalystTurns, openAnalystThreads } from "../public/analyst-thread.js";

test("analyst storage keeps full listing keys, long drafts, and only structured answer text", () => {
  const records = new Map();
  const storage = {getItem:name => records.get(name), setItem:(name, value) => records.set(name, value)};
  const store = openAnalystThreads(storage);
  const nasdaq = store.open("AAPL@XNAS"), nyse = store.open("AAPL@XNYS");
  store.draft(nasdaq, "a".repeat(8001));
  store.draft(nyse, "NYSE only");
  const prompt = "q".repeat(8000);
  for (let index = 0; index <= maxAnalystTurns; index++) store.turn(nasdaq, {
    question:prompt + "discarded suffix", scope:"15m", reading:true,
    answer:{body:"Answer " + index, evidence:{title:"Verified calculation"},
      series:[{open:1}], comparison:{candles:[{open:1}]}, sharedChart:"https://example.com/",
    },
    originalChart:"/?snapshot=fixture-1&reading=range&discarded=yes",
  });
  store.flush();
  const restored = openAnalystThreads(storage);
  assert.equal(restored.open(nasdaq.symbol).draft.length, 8000);
  assert.equal(restored.open(nyse.symbol).draft, "NYSE only");
  assert.equal(restored.open(nyse.symbol).turns.length, 0);
  const turns = restored.open(nasdaq.symbol).turns;
  assert.equal(turns.length, maxAnalystTurns);
  assert.equal(turns[0].answer.body, "Answer 1");
  const { id, version, ...answer } = turns.at(-1);
  assert.match(id, /^[\w-]+$/);
  assert.equal(version, id);
  assert.deepEqual(answer, {question:prompt, scope:"15m", reading:true,
    answer:{body:"Answer " + maxAnalystTurns, evidence:{title:"Verified calculation"}},
    originalChart:"/?snapshot=fixture-1&reading=range",
  });
  assert.equal(analystSnapshotLink("/?snapshot=javascript%3Aalert(1)"), undefined);
  assert.equal(analystSnapshotLink("//somewhere.test/?snapshot=fixture"), undefined);
});
