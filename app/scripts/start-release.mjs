import { spawn } from "node:child_process";
import { access, mkdir, realpath } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultRelease, project, runtimeDirectory } from "./build-release.mjs";

export const demoPort = 4193;

async function ensurePortIsFree(port) {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen({ port, host: "127.0.0.1" }, resolve);
  }).catch((error) => {
    if (error.code === "EADDRINUSE")
      throw Error("Port " + port + " is already in use on 127.0.0.1. Stop that listener before starting the release.");
    throw error;
  });
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
}

export async function startRelease({
  release = defaultRelease,
  envFile = join(project, ".env"),
  accountFile = join(project, "release", "state", "account-cache.json"),
  port = demoPort,
  env = process.env,
  stdio = "inherit",
} = {}) {
  const runtime = resolve(release, runtimeDirectory);
  const server = join(runtime, "server.mjs");
  try {
    await access(server);
  } catch {
    throw Error("Build the local production release first with npm run build:release.");
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("Invalid release port.");
  await ensurePortIsFree(port);
  await mkdir(dirname(accountFile), { recursive: true, mode: 0o700 });
  try {
    envFile = await realpath(envFile);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const childEnvironment = {
    ...env,
    NODE_ENV: "production",
    PUBLIC_MODE: "0",
    PORT: String(port),
    TWELVE_DATA_ENV_FILE: resolve(envFile),
    TWELVE_DATA_ACCOUNT_CACHE_FILE: resolve(accountFile),
  };
  delete childEnvironment.TWELVE_DATA_API_KEY;
  return spawn(process.execPath, [server], {
    cwd: runtime, env: childEnvironment, stdio,
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const child = await startRelease();
    for (const signal of ["SIGINT", "SIGTERM"])
      process.once(signal, () => child.kill(signal));
    child.once("error", () => {
      console.error("The production server could not start.");
      process.exitCode = 1;
    });
    child.once("exit", (code, signal) => {
      process.exitCode = code ?? (signal === "SIGTERM" ? 143 : 130);
    });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
