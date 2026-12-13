import { api } from "./shared.js";
import { intervals } from "./chart-tools.js";

export const localKinds = {
  "/macd": "macd",
  "/atr": "atr",
  "/roc": "roc",
  "/mom": "mom",
  "/wma": "wma",
  "/ema": "ema",
  "/sma": "sma",
  "/rsi": "rsi",
  "/bbands": "bb",
};
const hidden = new Set(
  "symbol figi isin cusip interval outputsize exchange mic_code country type timezone start_date end_date date order prepost format delimiter dp previous_close adjust include_ohlc".split(" "),
);

export const editableStudyFields = (spec) => spec.params.filter((field) => !hidden.has(field.name));
export const studyFieldDefault = (field) => field.name === "series_type" ? "close" : field.schema?.default;

export function studyRequestParams(spec, { symbol, interval }, values = {}) {
  const params = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== ""));
  if (spec.params.some((field) => field.name === "series_type")) params.series_type ??= "close";
  return { ...params, symbol, interval: intervals[interval] };
}

function studySignature(spec, params) {
  return JSON.stringify([spec.route, params.symbol, params.interval, ...editableStudyFields(spec).map((field) =>
    String(params[field.name] ?? studyFieldDefault(field) ?? ""))]);
}

export function matchesProviderStudy(spec, study, params) {
  return study?.route === spec.route && studySignature(spec, study.params) === studySignature(spec, params);
}

const pending = new Map();
export function requestProviderStudy(spec, params) {
  const key = studySignature(spec, params);
  if (!pending.has(key)) {
    const load = api("/api/v1/indicator", { route: spec.route, params }).finally(() => pending.delete(key));
    pending.set(key, load);
  }
  return pending.get(key);
}

let catalogRequest;
export function preloadLibrary() {
  catalogRequest ??= api("/api/v1/indicators").catch((error) => {
    catalogRequest = null;
    throw error;
  });
  return catalogRequest;
}
