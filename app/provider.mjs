import { readFile, writeFile, rename } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL(".", import.meta.url));
export const providerEnvironmentFile = resolve(process.env.TWELVE_DATA_ENV_FILE || resolve(root, ".env"));
const db = JSON.parse(
  await readFile(
    resolve(root, "../twelve-data-docs/source/openapi.json"),
    "utf8",
  ),
);
const articles = JSON.parse(
  await readFile(resolve(root, "../twelve-data-docs/catalog.json"), "utf8"),
);
const retiredDatasets = new Set([
  "/earnings", "/earnings_calendar", "/earnings_estimate",
  "/eps_revisions", "/eps_trend", "/growth_estimates",
]);
export const catalog = Object.entries(db.paths)
  .filter(([route]) => !retiredDatasets.has(route))
  .flatMap(([route, methods]) =>
  Object.entries(methods).map(([method, op]) => {
    const doc = articles.find((a) => a.route === route);
    return {
      route,
      method: method.toUpperCase(),
      title: op.summary || doc?.title,
      group: doc?.hierarchy?.at(-1),
      section: doc?.section || "Reference data",
      description: op.description,
      plan: op["x-starting-plan"] || "basic",
      cost: Number(op["x-api-credits-cost"]) || null,
      unit: op["x-api-credits-type"],
      requiredAny: op["x-required"]?.anyOf?.[0]?.required || [],
      params: (op.parameters || []).map((p) => ({
        name: p.name,
        required: !!p.required,
        in: p.in,
        schema: p.schema?.$ref
          ? db.components.schemas[p.schema.$ref.split("/").at(-1)]
          : p.schema,
        example: p.example,
        description: p.description,
      })),
      source: doc?.url,
    };
  }),
);
const levels = {
  basic: 0,
  grow: 1,
  pro: 2,
  ultra: 3,
  venture: 2,
  enterprise: 3,
  custom: 4,
};
export function eligible(plan, needed) {
  const level = levels[plan?.toLowerCase()];
  if (level === undefined) return false;
  const plans = needed.toLowerCase().split(",");
  if (
    ["enterprise", "venture"].includes(plan.toLowerCase()) &&
    plans.length > 1
  )
    return level >= levels[plans[1]];
  return level >= levels[plans[0]];
}
export function fault(status, message) {
  return Object.assign(new Error(message), { status });
}
const hash = (k) => createHash("sha256").update(k).digest("hex");
const accountFile = resolve(process.env.TWELVE_DATA_ACCOUNT_CACHE_FILE || resolve(root, ".account-cache.json"));
let saved;
try {
  saved = JSON.parse(await readFile(accountFile, "utf8"));
} catch {}
let pending = new Map();
export async function account(key, { cachedOnly = false } = {}) {
  if (!key) return { plan: "unconfigured" };
  const id = hash(key);
  if (saved?.fingerprint === id && Date.now() - saved.checked < 86400000)
    return publicPlan(saved);
  if (cachedOnly) return { plan: "unverified" };
  if (pending.has(id)) return pending.get(id);
  const work = (async () => {
    const response = await fetch("https://api.twelvedata.com/api_usage", {
      headers: { Authorization: "apikey " + key },
      signal: AbortSignal.timeout(12000),
    });
    const data = await response.json();
    if (!response.ok || !data.plan_category)
      throw fault(
        400,
        "Unable to verify the key or its plan. Check the key and usage quota.",
      );
    const record = {
      fingerprint: id,
      checked: Date.now(),
      plan: String(data.plan_category).toLowerCase(),
      minuteLimit: data.plan_limit,
      dailyLimit: data.plan_daily_limit,
    };
    const tmp = accountFile + "." + randomUUID();
    await writeFile(tmp, JSON.stringify(record), { mode: 0o600 });
    await rename(tmp, accountFile);
    saved = record;
    return publicPlan(record);
  })();
  pending.set(id, work);
  try {
    return await work;
  } finally {
    pending.delete(id);
  }
}
function publicPlan({ plan, minuteLimit, dailyLimit }) {
  return { plan, minuteLimit, dailyLimit };
}
export async function replaceKey(key) {
  if (typeof key !== "string" || !/^[a-zA-Z0-9_-]{12,160}$/.test(key))
    throw fault(400, "Enter a valid provider key.");
  const result = await account(key);
  const tmp = providerEnvironmentFile + "." + randomUUID();
  await writeFile(tmp, "TWELVE_DATA_API_KEY=" + key + "\n", { mode: 0o600 });
  await rename(tmp, providerEnvironmentFile);
  return result;
}
const spend = new Map();
// Leave capacity for other tools using the Basic key. Fixtures and cache hits use zero credits.
export function reserve(key, plan, cost) {
  if (plan !== "basic") return;
  const now = Date.now(),
    day = new Date().toISOString().slice(0, 10),
    id = hash(key);
  const used = (spend.get(id) || []).filter((x) => x.day === day);
  if (
    used.reduce((n, x) => n + x.cost, 0) + cost > 20 ||
    used.filter((x) => now - x.time < 60000).reduce((n, x) => n + x.cost, 0) +
      cost >
      4
  )
    throw fault(
      429,
      "Basic test allowance reached (4 credits per minute, 20 per UTC day in this server session).",
    );
  used.push({ day, time: now, cost });
  spend.set(id, used);
}
export function explorerOperation(route, values) {
  const spec = catalog.find((x) => x.route === route && x.method === "GET");
  if (!spec) throw fault(400, "Select an available data operation.");
  if (route === "/last_change/{endpoint}" && typeof values?.endpoint === "string" &&
      retiredDatasets.has("/" + values.endpoint.trim().toLowerCase()))
    throw fault(400, "Choose an available fundamental dataset.");
  return spec;
}
export function prepare(route, values, plan) {
  const spec = explorerOperation(route, values);
  if (!eligible(plan, spec.plan))
    throw fault(
      403,
      "This operation requires " + spec.plan.replace(",", " or ") + ".",
    );
  if (!values || Array.isArray(values) || typeof values !== "object")
    throw fault(400, "Parameters must be a JSON object.");
  const params = {};
  let endpoint = route;
  for (const [k, v] of Object.entries(values)) {
    const p = spec.params.find((x) => x.name === k);
    if (
      !p ||
      !["boolean", "number", "string"].includes(typeof v) ||
      String(v).length > 1000
    )
      throw fault(400, "Unsupported parameter or value.");
    if (!String(v).trim()) continue;
    if (p.in === "path") {
      if (!/^[A-Za-z0-9_-]+$/.test(String(v)))
        throw fault(400, "Invalid route parameter.");
      endpoint = endpoint.replace("{" + k + "}", String(v));
    } else params[k] = String(v);
  }
  for (const p of spec.params.filter((p) => p.required))
    if (!String(values[p.name] ?? "").trim())
      throw fault(400, p.name + " is required.");
  if (spec.requiredAny.length && !spec.requiredAny.some((k) => params[k]))
    throw fault(400, "Provide one identifier: " + spec.requiredAny.join(", "));
  if (endpoint.includes("{")) throw fault(400, "A route parameter is missing.");
  const count = Math.max(
    1,
    ...["symbol", "isin", "figi", "cusip"].map(
      (k) => (params[k] || "").split(",").length,
    ),
  );
  if (plan === "basic" && (!spec.cost || count > 1))
    throw fault(
      400,
      "Basic testing supports known-cost, single-instrument queries.",
    );
  return {
    endpoint: endpoint.slice(1),
    params,
    cost: (spec.cost || 1) * (spec.unit === "symbol" ? count : 1),
  };
}
