import { intervalLabel } from "./chart-tools.js";
import {
  editableStudyFields, localKinds, matchesProviderStudy, preloadLibrary,
  requestProviderStudy, studyFieldDefault, studyRequestParams,
} from "./study-provider.js";
import { marketDataMessage } from "./shared.js";
import { parseStudy, studies } from "./studies.js";

const reply = (body, changed = false) => ({ body, changed });
const localName = (kind) => kind === "bb" ? "Bollinger Bands" : kind.toUpperCase();
const localSpecs = Object.entries(localKinds).map(([route, kind]) => ({ route, title: studies[kind].name }));

const periodNumber = "([0-9]+(?:\\.[0-9]+)?)(?![0-9]|\\.[0-9])";
const singleStudyNames = {
  ema: "ema|exponential moving average",
  sma: "sma|simple moving average",
  wma: "wma|weighted moving average",
  rsi: "rsi|relative strength index",
  atr: "atr|average true range",
  bb: "bbands?|bollinger(?: bands)?",
  roc: "roc|rate of change",
  mom: "mom|momentum",
};

export function localStudyRequests(text) {
  const requested = Object.entries(singleStudyNames).flatMap(([kind, aliases]) => {
    const name = "\\b(?:" + aliases + ")(?=\\b|[0-9])";
    const before = new RegExp("\\b" + periodNumber + "\\s*[- ]?period\\s+" + name, "gi");
    const after = new RegExp(name + "(?:\\s+(?:(?:to|with)\\s+)?(?:period\\s*=?\\s*)?|[-(]\\s*|(?=[0-9]))" + periodNumber + "\\b", "gi");
    const explicit = [...text.matchAll(before), ...text.matchAll(after)];
    const periods = [...new Set(explicit.map((match) => Number(match[1])))];
    if (periods.length > 1) return [{ kind, error: "Choose one period for " + localName(kind) + "." }];
    const period = periods[0];
    if (period != null && (!Number.isInteger(period) || period < 2 || period > 200))
      return [{ kind, period, error: localName(kind) + " supports periods from 2 to 200 candles." }];
    return new RegExp(name, "i").test(text) ? [{ kind, period }] : [];
  });
  const macd = /\b(?:macd|moving average convergence(?: divergence)?)(?=\b|\d)/i.exec(text);
  if (macd) {
    const rest = text.slice(macd.index + macd[0].length);
    const inputs = /^\s*(?:(?:to|with)\s+)?\(?\s*(\d+)\s*[/x,]\s*(\d+)\s*[/x,]\s*(\d+)\b/i.exec(rest);
    const id = inputs ? "macd" + inputs.slice(1).map(Number).join("x") : undefined;
    try {
      if (id) parseStudy(id);
      requested.push({ kind: "macd", id });
    } catch (error) {
      requested.push({ kind: "macd", error: error.message });
    }
  }
  return requested;
}

export function parseStudyCommand(text) {
  const question = text.trim();
  if (/^(?:please\s+)?(?:(?:list|show)\s+(?:(?:active|applied|current|my)\s+)?indicators|what indicators (?:are (?:on (?:this|the) chart|active|applied)|do i have))[?.!]?$/i.test(question))
    return { verb: "list" };
  const shortcut = question.replace(/^(?:please[, ]+)?(?:(?:show(?:\s+me)?|display)\s+)?/i, "")
    .replace(/^(?:an?|the)\s+/i, "").replace(/[.!?]+$/, "").trim().toLowerCase();
  const local = findStudy(localSpecs, shortcut);
  if (local) {
    try {
      localSettings(localKinds[local.spec.route], local.settings);
      return { verb: "show", target: shortcut };
    } catch { /* A longer question still goes through the chart reader. */ }
  }
  if (question.endsWith("?")) return null;
  const match = /^(?:please[, ]+)?(add|plot|remove|configure|set|update)\s+(.+?)\s*[.!]?$/i.exec(question);
  if (!match || /^(?:(?:a|the)\s+)?(?:note|label|drawing|trend\s*line|support|resistance|range|price levels?)\b/i.test(match[2])) return null;
  const target = match[2].toLowerCase().replace(/[’']/g, "").replace(/\s+on (?:this|the) chart$/, "");
  const provider = /^provider\s+/.test(target);
  return {
    verb: match[1].toLowerCase(), provider, explicit: /\bindicator\b/.test(target),
    target: target.replace(/^provider\s+/, "").replace(/^(?:(?:an?|the)\s+)?indicator\s+/, "").replace(/^(?:an?|the)\s+/, ""),
  };
}

function findStudy(specs, target) {
  const names = specs.flatMap((spec) => {
    const kind = localKinds[spec.route];
    return [spec.title, spec.route, spec.route.slice(1), kind && localName(kind)]
      .filter(Boolean).map((name) => [name.toLowerCase().replace(/[’']/g, ""), spec]);
  }).sort((a, b) => b[0].length - a[0].length);
  const match = names.find(([name]) => target === name || target.startsWith(name + " ") ||
    (target.startsWith(name) && /^\d/.test(target.slice(name.length))));
  if (!match) return null;
  const [name, spec] = match;
  const settings = target.slice(name.length).trim()
    .replace(/^indicator(?:\s+|$)/, "").replace(/^(?:to|with)(?:\s+|$)/, "");
  return { spec, settings };
}

function currentLocal(context, kind) {
  return [...context.overlays].find((id) => parseStudy(id).kind === kind);
}

function localDescription(id) {
  const { kind, period, slow, signal } = parseStudy(id);
  return localName(kind) + " " + (kind === "macd" ? [period, slow, signal].join(" / ") : period);
}

function localSettings(kind, input) {
  if (!input) return studies[kind].defaultId ?? kind + studies[kind].period;
  const match = kind === "macd"
    ? /^(\d+)\s*[/x, ]\s*(\d+)\s*[/x, ]\s*(\d+)$/.exec(input)
    : /^(?:period\s*=?\s*)?(\d+)(?:\s+(?:bars?|periods?))?$/.exec(input);
  if (!match) throw new Error(kind === "macd"
    ? "Give the fast, slow and signal periods, for example ‘Set MACD to 12 / 26 / 9’."
    : "Give one lookback in bars, for example ‘Set " + localName(kind) + " to 20’. Use the indicator picker for other settings.");
  const id = kind + match.slice(1).map(Number).join("x");
  parseStudy(id);
  return id;
}

function providerSettings(spec, input, installed) {
  const fields = editableStudyFields(spec);
  const period = fields.find((field) => field.name === "time_period");
  const named = /^(?:period\s*=?\s*)?(\d+)(?:\s+(?:bars?|periods?))?$/.exec(input);
  const values = Object.fromEntries(fields.filter((field) => installed?.params[field.name] != null)
    .map((field) => [field.name, installed.params[field.name]]));
  const entries = !input ? [] : named && period ? [[period.name, named[1]]] : input
    .replace(/\s*=\s*/g, "=").split(/\s*,\s*|\s+/).map((assignment) => assignment.split("="));
  const guidance = fields.length ? "Use the settings in the indicator picker or specify " +
    fields.slice(0, 2).map((field) => field.name + "=" + (studyFieldDefault(field) ?? "value")).join(", ") + "."
    : "This indicator has no editable settings.";
  const seen = new Set();
  for (const [name, raw, extra] of entries) {
    const field = fields.find((item) => item.name === name);
    if (!field || !raw || extra !== undefined || seen.has(name)) throw new Error(guidance);
    seen.add(name);
    const schema = field.schema || {};
    if (schema.enum) {
      const value = schema.enum.find((option) => String(option).toLowerCase() === raw);
      if (value == null) throw new Error("Choose " + schema.enum.join(", ") + " for " + name.replaceAll("_", " ") + ".");
      values[name] = value;
    } else if (schema.type === "integer" || schema.type === "number") {
      const number = Number(raw);
      const range = /range from `(-?\d+(?:\.\d+)?)` to `(-?\d+(?:\.\d+)?)`/.exec(field.description || "");
      const minimum = schema.minimum ?? (range ? Number(range[1]) : -Infinity);
      const maximum = schema.maximum ?? (range ? Number(range[2]) : Infinity);
      const above = /(?:must be|is) greater than `(-?\d+(?:\.\d+)?)`/i.exec(field.description || "");
      if (!/^[-+]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw) || !Number.isFinite(number) ||
          (schema.type === "integer" && !Number.isSafeInteger(number)) || number < minimum || number > maximum ||
          (above && number <= Number(above[1]))) throw new Error("Check the range for " + name.replaceAll("_", " ") + " in the indicator picker.");
      values[name] = number;
    } else if (schema.type === "boolean") {
      if (!/^(?:true|false)$/.test(raw)) throw new Error("Use true or false for " + name.replaceAll("_", " ") + ".");
      values[name] = raw === "true";
    } else {
      // The picker handles documented formats that require free-form input.
      throw new Error(guidance);
    }
  }
  for (const field of fields) {
    if (field.required && values[field.name] == null) throw new Error(guidance);
    const paired = /only used together with `([a-z_]+)`/i.exec(field.description || "");
    if (paired && seen.has(field.name) && !Number(values[paired[1]]))
      throw new Error("Set " + field.name + " and " + paired[1] + " together.");
  }
  return values;
}

export async function runStudyCommand(command, context, { list = preloadLibrary, load = requestProviderStudy } = {}) {
  if (command.verb === "list") {
    const active = [...context.overlays].map(localDescription).concat(context.getRemote().map(({ title, params }) =>
      title + (params?.time_period ? " " + params.time_period : "") + " (Twelve Data)"));
    return reply(active.length ? "On this chart: " + active.join(", ") + "." : "There are no indicators on this chart.");
  }
  let matched = command.provider ? null : findStudy(localSpecs, command.target);
  if (!matched && command.verb === "remove") matched = findStudy(context.getRemote(), command.target);
  if (!matched) {
    try { matched = findStudy(await list(), command.target); }
    catch { return reply("The indicator picker is unavailable. Try again in a moment."); }
  }
  if (!matched) return command.explicit || command.target.startsWith("/") || command.provider
    ? reply("I couldn’t find that indicator. Try its name from the Indicators menu.") : null;
  const { spec, settings } = matched;
  const kind = command.provider ? null : localKinds[spec.route];
  const label = kind ? localName(kind) : spec.title;
  const previous = kind && currentLocal(context, kind);
  if (context.frozen) {
    if (command.verb === "show" && previous && (!settings || localSettings(kind, settings) === previous))
      return { ...reply(localDescription(previous) + " is on this saved chart."), reading: previous };
    return reply("Open a live chart to change its indicators.");
  }
  if (!context.isCurrent()) return reply("The chart changed. Send the request again on the open chart.");
  const installed = () => context.getRemote().find((study) => study.route === spec.route);
  if (command.verb === "remove") {
    if (settings) return reply("Name the indicator to remove without a period or other settings.");
    if (!previous && !installed()) return reply(label + " is already off this chart.");
    if (previous) context.applyLocal(kind, null);
    if (installed()) context.removeRemote(spec.route);
    return reply("Removed " + label + " from the chart.", true);
  }
  const isUpdate = command.verb === "set" || command.verb === "configure" || command.verb === "update";
  if (isUpdate && !settings) return reply("Include the settings you want to change for " + label + ".");
  if (kind) {
    try {
      const id = !settings && previous ? previous : localSettings(kind, settings);
      if (id === previous) return { ...reply(localDescription(id) + " is already on this chart."), reading: id };
      context.applyLocal(kind, id);
      return { ...reply((previous ? "Updated to " : "Added ") + localDescription(id) + (previous ? "." : " to the chart."), true), reading: id };
    } catch (error) { return reply(error.message); }
  }
  if (spec.managed || !spec.available) return reply(spec.managed ? "Twelve Data indicator loads are unavailable in this workspace."
    : label + " is locked on the current data plan.");
  if (!settings && installed()) return reply(label + " is already on this chart.");
  let params, choices;
  try {
    choices = providerSettings(spec, settings, installed());
    params = studyRequestParams(spec, context, choices);
    if (!params.interval) return reply("Choose a supported chart timeframe first.");
  } catch (error) { return reply(error.message); }
  if (matchesProviderStudy(spec, installed(), params)) return reply(label + " is already on this chart with those settings.");
  const inputs = Object.entries(choices).map(([key, value]) => key.replaceAll("_", " ") + " " + value).join(", ");
  const cost = Number(spec.cost);
  const charge = cost > 0 ? cost + (cost === 1 ? " credit" : " credits") : "data credits";
  const initialStudy = installed()?.id;
  return {
    body: "Load " + label + " on " + context.symbol + " · " + intervalLabel(context.interval) +
      (inputs ? " with " + inputs : "") + "? An uncached load uses " + charge + ". It can refresh on new bars while visible.",
    confirm: async () => {
      if (!context.isCurrent()) return reply("The chart changed. Send the request again on the open chart.");
      if (matchesProviderStudy(spec, installed(), params)) return reply(label + " is already on this chart with those settings.");
      if (installed()?.id !== initialStudy) return reply("The indicator settings changed. Send the request again to use the latest chart.");
      try {
        const updated = Boolean(installed());
        const study = await load(spec, params);
        if (!context.isCurrent()) return reply("The chart changed before the indicator finished loading.");
        if (installed()?.id !== study.id) context.applyRemote(study);
        return reply((updated ? "Updated " : "Added ") + label + " on the chart.", true);
      } catch (error) {
        return reply(marketDataMessage(error, "The indicator is unavailable for this chart. Try again in a moment."));
      }
    },
  };
}
