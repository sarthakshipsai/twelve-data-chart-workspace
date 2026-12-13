// A tab writes its own immutable change before a shared snapshot is compacted.
// The journal also survives a tab closing before it can acquire the Web Lock.
let revision = 0;
export function browserRecordId() {
  return Date.now().toString(36) + "-" + (revision++).toString(36).padStart(5, "0") + "-" +
    (globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2));
}

function decode(value) {
  try { return JSON.parse(value); } catch { return null; }
}

export function openBrowserHistory(storage, key, merge, locks = globalThis.navigator?.locks) {
  const journalPrefix = key + ":pending:";
  const journal = locks?.request && typeof storage?.key === "function";
  let compacting = false;
  let changed = false;

  function snapshot() {
    const pending = [];
    if (journal) {
      const keys = [];
      for (let index = 0; index < storage.length; index++) {
        const name = storage.key(index);
        if (name?.startsWith(journalPrefix)) keys.push(name);
      }
      for (const name of keys.sort()) {
        const change = decode(storage.getItem(name));
        if (change && typeof change === "object") pending.push([name, change]);
      }
    }
    let data = decode(storage?.getItem(key));
    for (const [, change] of pending) data = merge(data, change);
    return { data, pending };
  }

  function scheduleCompaction() {
    changed = true;
    if (compacting) return;
    compacting = true;
    void locks.request(key, () => {
      changed = false;
      const { data, pending } = snapshot();
      if (!pending.length) return;
      storage.setItem(key, JSON.stringify(data));
      for (const [name] of pending) storage.removeItem(name);
    }).catch(() => {
      // A failed compaction leaves the individual changes intact for later reads.
    }).finally(() => {
      compacting = false;
      if (changed) scheduleCompaction();
    });
  }

  return {
    read() {
      try {
        const { data, pending } = snapshot();
        if (pending.length) scheduleCompaction();
        return data;
      } catch { return null; }
    },
    save(change) {
      if (!storage) throw Error("Browser storage is unavailable.");
      if (!journal) {
        const data = merge(snapshot().data, change);
        storage.setItem(key, JSON.stringify(data));
        return data;
      }
      storage.setItem(journalPrefix + browserRecordId(), JSON.stringify(change));
      scheduleCompaction();
      return snapshot().data;
    },
  };
}
