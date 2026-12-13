import { randomUUID } from "node:crypto";
import { fault } from "./provider.mjs";
import { providerNumber } from "./feed-bars.mjs";

export function normalizeStudy(raw, spec, params) {
  const fields = new Set();
  const values = (Array.isArray(raw?.values) ? raw.values : [])
    .flatMap((row) => {
      if (typeof row?.datetime !== "string") return [];
      const time = Date.parse(row.datetime.replace(" ", "T") + "Z") / 1000;
      if (!Number.isFinite(time)) return [];
      const point = { time };
      for (const [name, value] of Object.entries(row)) {
        if (name === "datetime" || name === "time") continue;
        const numeric = providerNumber(value);
        if (Number.isFinite(numeric)) {
          fields.add(name);
          point[name] = numeric;
        }
      }
      return [point];
    })
    .sort((a, b) => a.time - b.time);
  if (!fields.size)
    throw fault(
      422,
      "Twelve Data returned no numeric observations for this instrument and study.",
    );
  return {
    id: randomUUID(),
    route: spec.route,
    title: spec.title,
    group: spec.group,
    params,
    symbol: params.symbol,
    interval: params.interval,
    fields: [...fields],
    fetchedAt: Math.floor(Date.now() / 1000),
    values,
  };
}
