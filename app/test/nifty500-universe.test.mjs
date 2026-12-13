import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { decodeNifty500Snapshot, nifty500Universe, parseNifty500Csv } from "../nifty500-universe.mjs";

const fixture = "Company Name,Industry,Symbol,Series,ISIN Code\r\n";

test("the published snapshot retains every NSE listing and the original checked source bytes", async () => {
  const snapshot = JSON.parse(await readFile(new URL("../nifty500-snapshot.json", import.meta.url), "utf8"));
  const { members, count, source } = nifty500Universe;
  assert.equal(count, snapshot.count);
  assert.equal(count, members.length);
  if (source.sha256 === "f010a10a22caf7cf7fbf7c61fa75a50976b568e0f5cea1bb485744aa1d818c23") {
    assert.equal(count, 500);
    for (const field of ["symbol", "isin", "name"])
      assert.equal(new Set(members.map((member) => member[field])).size, count);
    assert.deepEqual(Object.fromEntries([...new Set(members.map((member) => member.series))].map((series) =>
      [series, members.filter((member) => member.series === series).length])), { EQ: 496, RR: 3, BE: 1 });
  }
  assert.equal(new Set(members.map((member) => member.id)).size, count);
  assert.ok(members.every((member) => member.listing === member.symbol + "@XNSE"));
  assert.equal(createHash("sha256").update(snapshot.csv).digest("hex"), source.sha256);
  if (source.mirror) assert.equal(source.mirror.sha256, source.sha256);
  assert.equal(source.membershipDate, null);
  assert.ok(Number.isFinite(Date.parse(source.fetchedAt)));
  assert.throws(() => decodeNifty500Snapshot({ ...snapshot, csv: snapshot.csv + "\n" }), /source digest/);
  assert.throws(() => decodeNifty500Snapshot({ ...snapshot, count: count - 1 }), /constituent count/);
});

test("distinct NSE series are preserved, while duplicate listing identities and malformed fields fail", () => {
  const equity = '"Example, Ltd.",Services,ABC,EQ,INE002A01018\r\n';
  const otherSeries = '"Example, Ltd.",Services,ABC,BE,INE002A01018\r\n';
  const rows = parseNifty500Csv(fixture + equity + otherSeries);
  assert.deepEqual(rows.map(({ id, ambiguousSymbol, name }) => [id, ambiguousSymbol, name]), [
    ["XNSE:ABC:EQ", true, "Example, Ltd."], ["XNSE:ABC:BE", true, "Example, Ltd."],
  ]);
  assert.throws(() => parseNifty500Csv(fixture + equity + equity), /Repeated NSE listing/);
  assert.throws(() => parseNifty500Csv(fixture + equity.replace("INE002A01018", "INE002A01010")), /Invalid NSE listing identity/);
  assert.throws(() => parseNifty500Csv(fixture + equity.replace('Ltd."', 'Ltd.')), /Unterminated quote/);
});

test("the curated Docker context and build copy the exact universe snapshot", async () => {
  const files = await Promise.all(["Dockerfile", "Dockerfile.dockerignore"].map((name) =>
    readFile(new URL("../" + name, import.meta.url), "utf8")));
  assert.match(files[0], /^COPY app\/nifty500-snapshot\.json \.\/app\/nifty500-snapshot\.json$/m);
  assert.match(files[1], /^!app\/nifty500-snapshot\.json$/m);
});
