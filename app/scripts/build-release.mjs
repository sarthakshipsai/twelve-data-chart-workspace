import { copyFile, lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scripts = dirname(fileURLToPath(import.meta.url));
export const project = resolve(scripts, "..");
export const defaultRelease = join(project, "release", "local");
const workspace = resolve(project, "..");
export const runtimeDirectory = basename(project);
const runtime = runtimeDirectory;
const marker = "release.json";
const format = "twelve-data-workspace-release-1";

const serverFiles = [
  "server.mjs", "equity-high-volume.mjs", "hosted-workspaces.mjs", "archived-market.mjs", "market-history/manifest.json", "provider.mjs", "instruments.mjs", "chart-service.mjs",
  "nifty500-universe.mjs", "nifty500-snapshot.json", "feed-bars.mjs", "comparison.mjs", "pattern-scan.mjs", "technical.mjs", "chart-agent.mjs",
  "chart-agent-tools.mjs", "chart-agent-protocol.mjs", "mcp-gateway.mjs",
  "chart-model-evidence.mjs", "chart-analyst-data.mjs", "research-model.mjs", "strategy-answer.mjs",
  "strategy-metrics.mjs", "strategy-planner.mjs", "strategy-service.mjs",
];
const browserFiles = [
  "agent-api.json", "agent-workspace.js", "analyst-market.js", "analyst-annotations.js", "analyst-breakouts.js",
  "analyst-evidence.css", "analyst-readings.js", "analyst-thread.js", "app.css",
  "benchmark.html", "benchmark.css", "benchmark.js", "benchmark-results.json",
  "browser-history.js", "research-history.js",
  "candle-shape.js", "chart-dock.css", "chart-dock.js", "chart-evidence.js", "chart-intent.js", "chart-notes.js",
  "chart-tools.js", "choice-menu.js", "compare-panel.js", "data-tools.css",
  "data-tools.js", "data.html", "desk-layers.js", "desk-series.js",
  "desk.css", "desk.js", "developer-reference.js", "developers.css", "developers.html", "developers.js",
  "explorer.js", "flyout.js", "index.html",
  "instrument-art.css", "instrument-art.js", "instrument-catalog.js",
  "instrument-finder.css", "library.js", "mark.svg", "market-sessions.css",
  "market-sessions.js", "markets.js", "measure.js", "price-format.js",
  "research-chat.css", "research-chat.html", "research-chat.js",
  "research-live.js", "research-report.css", "research-report.js",
  "research.js", "select-menu.js", "session-panel.js", "shared.js",
  "strategy-catalog.js", "strategy-intent.js", "strategy-rules.js",
  "studies.js", "study-command.js", "study-provider.js", "study-panes.js", "symbol-search.js", "volume-comparison.js",
  "watchlist.js", "workspace-shell.css", "pair-directory.json",
  "chart-engine/core.js", "chart-engine/index.d.ts", "chart-engine/index.js", "chart-engine/input.js",
  "chart-engine/renderer.js", "chart-engine/scale.js", "chart-engine/series.js",
  "fonts/OFL.txt", "fonts/montserrat.ttf", "fonts/montserrat.woff2",
];
const dataFiles = ["twelve-data-docs/catalog.json", "twelve-data-docs/source/openapi.json"];
const logoFolders = ["logos", "logos/crypto", "logos/equity", "logos/flags"];
const logoFile = /^[a-z0-9-]+\.(?:png|svg|txt)$/i;

async function copyFileInto(stage, relative) {
  const source = join(workspace, relative);
  if (!(await lstat(source)).isFile()) throw Error("Expected a regular release input: " + relative);
  const target = join(stage, relative);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(source, target);
}

async function prepareStage(stage) {
  const historical = JSON.parse(await readFile(join(project, "market-history/manifest.json"), "utf8"));
  const archiveFiles = historical.map(({ file }) => {
    if (!/^[a-z0-9-]+\.json$/.test(file) || file === "manifest.json") throw Error("Invalid archived candle filename.");
    return runtime + "/market-history/" + file;
  });
  const files = [
    ...archiveFiles,
    ...serverFiles.map((file) => runtime + "/" + file),
    ...browserFiles.map((file) => runtime + "/public/" + file),
    ...dataFiles,
  ];
  for (const folder of logoFolders) {
    const entries = await readdir(join(project, "public", folder), { withFileTypes: true });
    files.push(...entries.filter((entry) => entry.isFile() && logoFile.test(entry.name))
      .map(({ name }) => runtime + "/public/" + folder + "/" + name));
  }
  for (const file of files.sort()) await copyFileInto(stage, file);
  const manifest = {
    name: "twelve-data-workspace",
    private: true,
    type: "module",
    engines: { node: ">=22.12" },
    scripts: { start: "node server.mjs" },
  };
  await writeFile(join(stage, runtime, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
  files.push(runtime + "/package.json");
  await writeFile(join(stage, marker), JSON.stringify({ format, files: files.sort() }, null, 2) + "\n");
  return files.length + 1;
}

async function alreadyGenerated(target) {
  let info;
  try {
    info = await lstat(target);
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
  if (info.isDirectory()) {
    try {
      const manifest = JSON.parse(await readFile(join(target, marker), "utf8"));
      if (manifest.format === format) return true;
    } catch {}
  }
  throw Error("This output is not a generated release. Choose an empty destination: " + target);
}

export async function buildRelease(output = defaultRelease) {
  const target = resolve(output);
  const parent = dirname(target);
  await mkdir(parent, { recursive: true });
  const lockPath = target + ".lock";
  let lock;
  try {
    lock = await open(lockPath, "wx");
  } catch (error) {
    if (error.code === "EEXIST") throw Error("A release build already holds the lock: " + lockPath);
    throw error;
  }
  let stage;
  try {
    const replacing = await alreadyGenerated(target);
    stage = await mkdtemp(join(parent, ".build-"));
    const files = await prepareStage(stage);
    const previous = stage + ".previous";
    if (replacing) await rename(target, previous);
    try {
      await rename(stage, target);
    } catch (error) {
      if (replacing) await rename(previous, target);
      throw error;
    }
    if (replacing) await rm(previous, { recursive: true });
    return { target, files };
  } finally {
    if (stage) await rm(stage, { force: true, recursive: true });
    await lock.close();
    await rm(lockPath);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { target, files } = await buildRelease(process.argv[2]);
    console.log("Built " + files + " runtime files in " + target);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
