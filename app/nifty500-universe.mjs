import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const publisher = "NSE Indices Limited";
const indexPage = "https://www.niftyindices.com/indices/equity/broad-based-indices/nifty-500";
const csvUrl = "https://www.niftyindices.com/IndexConstituent/ind_nifty500list.csv";
const archiveUrl = "https://archives.nseindia.com/content/indices/ind_nifty500list.csv";
const snapshotFile = new URL("./nifty500-snapshot.json", import.meta.url);
const columns = ["Company Name", "Industry", "Symbol", "Series", "ISIN Code"];
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function readCsv(csv) {
  const text = csv.replace(/^\uFEFF/, "");
  const rows = [];
  let row = [], field = "", quoted = false, closedQuote = false;
  for (let i = 0; i < text.length; i++) {
    const character = text[i];
    if (quoted) {
      if (character !== '"') field += character;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else { quoted = false; closedQuote = true; }
    } else if (character === "," || character === "\n" || character === "\r") {
      row.push(field.trim());
      field = "";
      closedQuote = false;
      if (character !== ",") {
        if (character === "\r" && text[i + 1] === "\n") i++;
        rows.push(row);
        row = [];
      }
    } else if (character === '"' && !field && !closedQuote) quoted = true;
    else if (closedQuote || character === '"') throw Error("Invalid quote in Nifty 500 CSV.");
    else field += character;
  }
  if (quoted) throw Error("Unterminated quote in Nifty 500 CSV.");
  if (row.length || field || closedQuote) rows.push([...row, field.trim()]);
  return rows;
}

function validIsin(isin) {
  if (!/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(isin)) return false;
  const digits = Array.from(isin, (character) => Number.parseInt(character, 36)).join("");
  let sum = 0;
  for (let i = digits.length - 1, position = 0; i >= 0; i--, position++) {
    const value = Number(digits[i]) * (1 + (position % 2));
    sum += value > 9 ? value - 9 : value;
  }
  return sum % 10 === 0;
}

export function parseNifty500Csv(csv) {
  const [header, ...rows] = readCsv(csv);
  if (header?.length !== columns.length || header.some((name, index) => name !== columns[index]))
    throw Error("Unexpected columns in the official Nifty 500 CSV.");
  const identities = new Set();
  const symbolCounts = new Map();
  const members = rows.map(([name, industry, symbol, series, isin, ...extra], index) => {
    if (!name || !industry || !/^[A-Z0-9][A-Z0-9&._-]*$/.test(symbol ?? "") ||
        !/^[A-Z0-9]{2}$/.test(series ?? "") || !validIsin(isin ?? "") || extra.length)
      throw Error(`Invalid NSE listing identity on constituent row ${index + 2}.`);
    const id = `XNSE:${symbol}:${series}`;
    if (identities.has(id)) throw Error(`Repeated NSE listing ${symbol} (${series}) in the source.`);
    identities.add(id);
    symbolCounts.set(symbol, (symbolCounts.get(symbol) || 0) + 1);
    return { id, symbol, series, isin, name, industry, exchange: "NSE", micCode: "XNSE", listing: `${symbol}@XNSE` };
  });
  return members.map((member) => ({ ...member, ambiguousSymbol: symbolCounts.get(member.symbol) > 1 }));
}

export function decodeNifty500Snapshot(snapshot) {
  if (snapshot?.schemaVersion !== 1 || snapshot.id !== "NIFTY500" ||
      typeof snapshot.csv !== "string" || ![csvUrl, archiveUrl].includes(snapshot.source?.url) ||
      sha256(snapshot.csv) !== snapshot.source.sha256 ||
      (snapshot.source.mirror && (snapshot.source.mirror.url !== archiveUrl ||
        snapshot.source.mirror.sha256 !== snapshot.source.sha256)))
    throw Error("The Nifty 500 snapshot does not match its source digest.");
  const members = parseNifty500Csv(snapshot.csv);
  if (!members.length || members.length !== snapshot.count)
    throw Error("The Nifty 500 snapshot does not match its constituent count.");
  return Object.freeze({
    id: snapshot.id,
    schemaVersion: snapshot.schemaVersion,
    version: snapshot.source.sha256.slice(0, 16),
    count: members.length,
    source: Object.freeze({ ...snapshot.source, ...(snapshot.source.mirror && { mirror: Object.freeze(snapshot.source.mirror) }) }),
    members: Object.freeze(members.map((member) => Object.freeze(member))),
  });
}

async function download(url) {
  const response = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0", Accept: "text/csv, application/octet-stream, */*" },
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw Error(`${url} returned HTTP ${response.status}.`);
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length > 256_000) throw Error("Unexpected Nifty 500 CSV size.");
  const csv = data.toString("utf8");
  if (!data.equals(Buffer.from(csv, "utf8"))) throw Error("Nifty 500 CSV is not valid UTF-8.");
  const count = parseNifty500Csv(csv).length;
  return { csv, count, url, sha256: sha256(data), lastModified: response.headers.get("last-modified"), etag: response.headers.get("etag") };
}

async function refresh(expectedCount) {
  const results = await Promise.allSettled([download(csvUrl), download(archiveUrl)]);
  const available = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
  if (!available.length)
    throw Error(`Could not retrieve the official Nifty 500 CSV: ${results.map(({ reason }) => reason.message).join(" ")}`);
  const [{ csv, count, ...downloaded }, mirror] = available;
  if (mirror && mirror.sha256 !== downloaded.sha256)
    throw Error("The two official Nifty 500 downloads disagree. The current snapshot was kept.");
  if (expectedCount == null ? count < 500 : count !== expectedCount)
    throw Error(`The official source returned ${count} listings. Verify the published count before refreshing.`);
  const source = {
    // The issuer's CSV has listing fields only. HTTP Last-Modified is not an index effective date.
    publisher, indexPage, ...downloaded, fetchedAt: new Date().toISOString(), membershipDate: null,
    mirror: mirror ? { url: mirror.url, sha256: mirror.sha256, lastModified: mirror.lastModified } : null,
  };
  const snapshot = { schemaVersion: 1, id: "NIFTY500", count, source, csv };
  decodeNifty500Snapshot(snapshot);
  const temporary = new URL(`${snapshotFile.href}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, JSON.stringify(snapshot, null, 2) + "\n", { flag: "wx" });
    await rename(temporary, snapshotFile);
  } finally {
    await unlink(temporary).catch((error) => { if (error.code !== "ENOENT") throw error; });
  }
  console.log(`${count} NSE listings saved from ${source.url} (${source.sha256}).`);
}

const invoked = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
export const nifty500Universe = invoked ? null : decodeNifty500Snapshot(JSON.parse(await readFile(snapshotFile, "utf8")));

if (invoked) {
  try {
    const [command, expected, ...extra] = process.argv.slice(2);
    if (command !== "--refresh" || extra.length || (expected != null && !/^[1-9]\d{0,3}$/.test(expected)))
      throw Error("Usage: node nifty500-universe.mjs --refresh [verified-expected-count]");
    await refresh(expected == null ? undefined : Number(expected));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
