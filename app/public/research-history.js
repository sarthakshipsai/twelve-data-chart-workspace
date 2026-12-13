import { browserRecordId, openBrowserHistory } from "./browser-history.js";

const key = "td-research-chats";
const fields = ["draft", "review", "clarification", "runId", "reportId", "task"];
const savedLimit = 12;
const maxStoredCharacters = 1_600_000;
const validId = (id) => typeof id === "string" && id.length > 0 && id.length <= 100;
const hasContent = (chat) => chat.entries.length || String(chat.draft || "").trim() || chat.review;

function researchState(source) {
  const chats = (Array.isArray(source?.chats) ? source.chats : []).flatMap((chat) => {
    if (!validId(chat?.id) || !Array.isArray(chat.entries)) return [];
    const entries = chat.entries.flatMap((entry, index) => entry && typeof entry === "object"
      ? [{ ...entry, id: validId(entry.id) ? entry.id : "legacy-" + index }] : []);
    return [{ ...chat, entries }];
  });
  const saved = (Array.isArray(source?.saved) ? source.saved : [])
    .filter((item) => typeof item?.id === "string" && item.plan).slice(0, savedLimit);
  return { active: validId(source?.active) ? source.active : null, activeVersion: source?.activeVersion || "", chats, saved };
}

function mergeResearch(source, edit, chatLimit) {
  const state = researchState(source);
  const records = new Map(state.chats.map((chat) => [chat.id, chat]));
  if (validId(edit.active) && typeof edit.version === "string" && edit.version > state.activeVersion) {
    state.active = edit.active;
    state.activeVersion = edit.version;
  }
  for (const patch of Array.isArray(edit.chats) ? edit.chats : []) {
    if (!validId(patch?.id)) continue;
    const record = records.get(patch.id) || { id: patch.id, entries: [] };
    const versions = { ...record.fieldVersions };
    for (const field of fields) {
      if (!Object.hasOwn(patch.fields || {}, field) || edit.version <= (versions[field] || "")) continue;
      if (patch.fields[field] == null) delete record[field];
      else record[field] = patch.fields[field];
      versions[field] = edit.version;
    }
    record.fieldVersions = versions;
    const present = new Set(record.entries.map(({ id }) => id));
    for (const entry of Array.isArray(patch.entries) ? patch.entries : []) {
      if (!validId(entry?.id) || present.has(entry.id)) continue;
      record.entries.push(entry);
      present.add(entry.id);
    }
    record.updatedAt = Math.max(Number(record.updatedAt) || 0, Number(patch.updatedAt) || 0);
    records.set(record.id, record);
  }
  const active = records.get(state.active);
  const chats = [...records.values()].filter((record) => record !== active && hasContent(record))
    .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
  const existingPlans = new Set(state.saved.map(({ id }) => id));
  const additions = (Array.isArray(edit.saved) ? edit.saved : [])
    .filter((item) => typeof item?.id === "string" && item.plan && !existingPlans.has(item.id));
  state.saved = [...additions, ...state.saved].slice(0, savedLimit);
  const retained = chats.slice(0, active && hasContent(active) ? chatLimit - 1 : chatLimit);
  state.chats = active ? [active, ...retained] : retained;
  while (state.chats.length > 1 && JSON.stringify(state).length > maxStoredCharacters) state.chats.pop();
  return state;
}

function fingerprint(chat) {
  return {
    fields: Object.fromEntries(fields.map((field) => [field, JSON.stringify(chat[field] ?? null)])),
    entries: new Set(chat.entries.map(({ id }) => id)),
  };
}

export function openResearchHistory(storage, chatLimit = 20, locks) {
  const journal = openBrowserHistory(storage, key, (state, edit) => mergeResearch(state, edit, chatLimit), locks);
  const initial = researchState(journal.read());
  let current = initial.active;
  const seen = new Map(initial.chats.map((chat) => [chat.id, fingerprint(chat)]));
  let seenPlans = new Set(initial.saved.map(({ id }) => id));
  return {
    initial,
    save({ active, chats, saved }) {
      const edits = chats.flatMap((chat) => {
        const previous = seen.get(chat.id);
        const next = fingerprint(chat);
        const settings = Object.fromEntries(fields.flatMap((field) => previous?.fields[field] === next.fields[field] ||
          (!previous && next.fields[field] === "null") ? [] : [[field, chat[field] ?? null]]));
        const entries = chat.entries.filter(({ id }) => !previous?.entries.has(id));
        return entries.length || Object.keys(settings).length || (!previous && chat.id === active)
          ? [{ id: chat.id, fields: settings, entries, updatedAt: chat.updatedAt }] : [];
      });
      const plans = saved.filter(({ id }) => !seenPlans.has(id));
      const focus = current === active ? null : active;
      const result = edits.length || plans.length || focus
        ? journal.save({ active: focus, version: browserRecordId(), chats: edits, saved: plans })
        : researchState(journal.read());
      current = active;
      for (const chat of chats) seen.set(chat.id, fingerprint(chat));
      for (const chat of result.chats) if (!seen.has(chat.id)) seen.set(chat.id, fingerprint(chat));
      seenPlans = new Set([...saved, ...result.saved].map(({ id }) => id));
      const present = new Set([...chats, ...result.chats].map(({ id }) => id));
      for (const id of seen.keys()) if (!present.has(id)) seen.delete(id);
      return result;
    },
  };
}
