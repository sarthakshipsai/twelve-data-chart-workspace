// Only explicit historical windows are eligible. Live charts and rolling runs
// continue through the provider regardless of which listings are archived.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const directory = new URL("./market-history/", import.meta.url);
const manifest = JSON.parse(await readFile(new URL("manifest.json", directory), "utf8"));
const loaded = new Map();

async function verified(entry) {
  if (!loaded.has(entry.file)) {
    const task = readFile(new URL(entry.file, directory)).then(bytes => {
      if (createHash("sha256").update(bytes).digest("hex") !== entry.sha256)
        throw Error("The historical price archive failed its integrity check.");
      const raw = JSON.parse(bytes);
      if (raw.meta.symbol !== entry.symbol || raw.values.length !== entry.bars)
        throw Error("The historical price archive does not match its manifest.");
      return raw;
    }).catch(error => { loaded.delete(entry.file); throw error; });
    loaded.set(entry.file, task);
  }
  return loaded.get(entry.file);
}

export async function archivedHistory(symbol, interval, dates, warmup = 0) {
  if (!dates) return null;
  const entry = manifest.find(row => row.symbol === symbol && row.interval === interval &&
    row.adjust === "splits" && row.from <= dates.from && row.to >= dates.to);
  if (!entry) return null;
  const raw = await verified(entry);
  const index = raw.values.findIndex(bar => bar.datetime >= dates.from);
  if (index < warmup) return null;
  return { raw, historySource: { kind: "archive", capturedAt: entry.capturedAt } };
}
