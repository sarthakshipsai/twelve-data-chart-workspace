const key = "td-analyst-threads-v1";
const maxThreads = 12;
const maxStoredCharacters = 800_000;
const maxQuestionLength = 8000;
export const maxAnalystTurns = 16;

const text = (value, limit) => typeof value === "string" ? value.slice(0, limit) : "";
const marketKey = /^[\p{L}\p{N}.^=_/!+&*#$-]{1,64}(?:[@:][\p{L}\p{N} ._&()-]{1,60})?$/u;
const snapshotKey = /^[a-z0-9_-]{1,100}$/i;
const chartFields = ["snapshot", "anchor", "reading", "date", "scan", "note"];

export function analystSnapshotLink(value) {
  if (!text(value, 3000).startsWith("/?snapshot=")) return undefined;
  const query = new URLSearchParams(value.slice(2));
  if (!snapshotKey.test(query.get("snapshot") || "")) return undefined;
  const safe = new URLSearchParams();
  for (const name of chartFields) {
    const field = query.get(name);
    if (field && field.length <= 1200) safe.set(name, field);
  }
  return "/?" + safe;
}

function savedAnswer(value, evidence = false) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const answer = {};
  for (const [field, limit] of [["title", 200], ["body", 4000], ["summary", 1600], ["note", 900], ["readingMeta", 350]]) {
    const item = text(value[field], limit);
    if (item) answer[field] = item;
  }
  if (Array.isArray(value.facts)) answer.facts = value.facts.slice(0, 16).flatMap(fact =>
    Array.isArray(fact) && typeof fact[0] === "string" ? [[text(fact[0], 120), text(fact[1], 240)]] : []);
  if (Array.isArray(value.steps)) answer.steps = value.steps.slice(0, 8).flatMap(step => {
    if (!step || typeof step.label !== "string") return [];
    const time = text(step.time?.value, 48);
    return [{label:text(step.label, 120), value:text(step.value, 120), detail:text(step.detail, 240),
      ...(time && Number.isFinite(Date.parse(time)) && {time:{value:time, label:text(step.time.label, 120)}})}];
  });
  if (value.modelReply === true) answer.modelReply = true;
  if (!evidence && value.evidence) answer.evidence = savedAnswer(value.evidence, true);
  const sharedChart = analystSnapshotLink(value.sharedChart);
  if (sharedChart) answer.sharedChart = sharedChart;
  return answer;
}

function savedTurn(value, legacyId) {
  const question = text(value?.question, maxQuestionLength);
  if (!question || !value.answer) return null;
  const id = text(value.id, 100) || legacyId;
  return { id, version: text(value.version, 100) || id, question, answer:savedAnswer(value.answer), reading:value.reading === true,
    originalChart:analystSnapshotLink(value.originalChart), scope:text(value.scope, 80) };
}

function readThreads(source) {
  return (Array.isArray(source) ? source.slice(0, maxThreads) : []).flatMap((item) => {
    const { symbol, draft, draftVersion, turns } = item || {};
    if (typeof symbol !== "string" || !marketKey.test(symbol)) return [];
    return [{ symbol, draft: text(draft, maxQuestionLength), draftVersion: text(draftVersion, 100),
      turns: Array.isArray(turns) ? turns.slice(-maxAnalystTurns)
        .map((turn, i) => savedTurn(turn, "legacy-" + i)).filter(Boolean) : [] }];
  });
}

function mergeThreads(source, edits) {
  const records = new Map(readThreads(source).reverse().map((record) => [record.symbol, record]));
  for (const patch of (Array.isArray(edits) ? edits : [])) {
    if (!patch || typeof patch.symbol !== "string" || !marketKey.test(patch.symbol)) continue;
    const record = records.get(patch.symbol) || { symbol: patch.symbol, draft: "", draftVersion: "", turns: [] };
    if (patch.draft && typeof patch.draft.version === "string" && patch.draft.version > record.draftVersion) {
      record.draft = text(patch.draft.value, maxQuestionLength);
      record.draftVersion = text(patch.draft.version, 100);
    }
    for (const entry of Array.isArray(patch.turns) ? patch.turns : []) {
      const turn = savedTurn(entry);
      if (!turn?.id) continue;
      const index = record.turns.findIndex((prior) => prior.id === turn.id);
      if (index < 0) record.turns.push(turn);
      else if (turn.version > record.turns[index].version) record.turns[index] = turn;
    }
    record.turns = record.turns.slice(-maxAnalystTurns);
    records.delete(record.symbol);
    records.set(record.symbol, record);
  }
  const active = [...records.values()].reverse().filter((item) => item.draft.trim() || item.turns.length).slice(0, maxThreads);
  while (active.length > 1 && JSON.stringify(active).length > maxStoredCharacters) active.pop();
  return active;
}

export function openAnalystThreads(storage, locks) {
  const history = openBrowserHistory(storage, key, mergeThreads, locks);
  const records = new Map(), edits = new Map();

  let timer;
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (!edits.size) return;
    try {
      history.save([...edits.values()]);
      edits.clear();
    } catch {}
  }
  function changed(record) {
    const patch = edits.get(record.symbol) || { symbol: record.symbol, turns: [] };
    edits.set(record.symbol, patch);
    records.delete(record.symbol);
    records.set(record.symbol, record);
    if (records.size > maxThreads) records.delete(records.keys().next().value);
    clearTimeout(timer);
    timer = setTimeout(flush, 150);
    return patch;
  }
  return {
    open(symbol) {
      if (typeof symbol !== "string" || !marketKey.test(symbol)) return null;
      if (edits.has(symbol) && records.has(symbol)) return records.get(symbol);
      const stored = readThreads(history.read()).find((record) => record.symbol === symbol);
      return stored || {symbol, draft:"", turns:[]};
    },
    draft(record, value) {
      if (!record) return;
      const draft = text(value, maxQuestionLength);
      if (draft === record.draft) return;
      record.draft = draft;
      changed(record).draft = { value: draft, version: browserRecordId() };
    },
    turn(record, value, previous) {
      if (!record) return null;
      const version = browserRecordId();
      const turn = savedTurn({ ...value, id: previous?.id || version, version });
      if (!turn) return null;
      const index = previous?.id ? record.turns.findIndex((prior) => prior.id === previous.id) : -1;
      if (index < 0) record.turns.push(turn);
      else record.turns[index] = turn;
      if (record.turns.length > maxAnalystTurns) record.turns.shift();
      const patch = changed(record);
      const pending = patch.turns.findIndex((prior) => prior.id === turn.id);
      if (pending < 0) patch.turns.push(turn);
      else patch.turns[pending] = turn;
      if (patch.turns.length > maxAnalystTurns) patch.turns.shift();
      return turn;
    },
    flush,
  };
}
import { browserRecordId, openBrowserHistory } from "./browser-history.js";

