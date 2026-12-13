import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";

test("a saved analyst URL reproduces its note from the matching local snapshot", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const paths = [];
  const server = createServer((req, res) => {
    paths.push(req.url);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ candles: [{ time: 60, close: 7 }], intervalMinutes: 1, displayZone: "Asia/Dubai" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = String(server.address().port);
  const child = spawn(process.execPath, ["chart-agent.mjs"], {
    cwd: new URL("../", import.meta.url), env: { ...process.env, PORT: port }
  });
  try {
    const finished = once(child, "close");
    const messages = [
      { url: "http://127.0.0.1:" + port + "/?snapshot=" + id + "&reading=note&anchor=60&note=Retest" },
      { id, anchor: 120, reading: "note", note: "Later" },
      { id },
      { url: "https://example.com/?snapshot=" + id },
    ].map((args, i) => JSON.stringify({
      jsonrpc: "2.0", id: i, method: "tools/call", params: { name: "read_chart_snapshot", arguments: args }
    }));
    child.stdin.end(messages.join("\n") + "\n");
    let output = "";
    for await (const part of child.stdout) output += part;
    assert.equal((await finished)[0], 0);
    const [saved, stale, plain, wrongOrigin] = output.trim().split("\n").map(JSON.parse);
    const note = JSON.parse(saved.result.content[0].text).analystDrawing.callout;
    assert.deepEqual([note.title, note.time, note.price], ["Retest", 60, 7]);
    assert.equal(stale.result.isError, true);
    assert.equal(JSON.parse(plain.result.content[0].text).analystDrawing, undefined);
    assert.equal(wrongOrigin.error.code, -32602);
    assert.deepEqual(paths, Array(3).fill("/api/v1/snapshots/" + id));
  } finally {
    child.kill();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
