import { createStudySeries } from "./studies.js";
import { lowerBound } from "./chart-engine/series.js";

export { lowerBound };
const historyLimit = 5000;

export function validFeedBars(bars) {
  return Array.isArray(bars) && bars.length <= historyLimit && bars.every((bar, index) =>
    Number.isSafeInteger(bar?.time) && Math.abs(bar.time) <= 8.64e12 &&
    (!index || bars[index - 1].time < bar.time) &&
    [bar.open, bar.high, bar.low, bar.close].every(Number.isFinite) &&
    bar.high >= Math.max(bar.open, bar.close) && bar.low <= Math.min(bar.open, bar.close) &&
    (bar.complete == null || typeof bar.complete === "boolean") &&
    (bar.volume == null || (Number.isFinite(bar.volume) && bar.volume >= 0)),
  );
}

// The streaming adapter owns a bounded source window so full-history studies and
// snapshots have identical seeds. The chart receives only the affected suffix.
export function deskSeries(studies, heikin) {
  let raw = [],
    output = [],
    revision = -1,
    derived = createStudySeries(studies, { heikin });
  function history(rows, nextRevision) {
    if (!Number.isSafeInteger(nextRevision) || nextRevision < 0)
      throw new RangeError("The feed did not supply a valid history revision.");
    raw = rows.slice(-historyLimit);
    revision = nextRevision;
    output = derived.update(raw);
    return output;
  }
  function apply(changes, nextRevision, firstTime) {
    if (!Number.isSafeInteger(nextRevision) || nextRevision <= revision)
      return null;
    revision = nextRevision;
    let dirty = raw.length;
    for (const row of changes) {
      const i = lowerBound(raw, row.time);
      if (raw[i]?.time === row.time) raw[i] = row;
      else raw.splice(i, 0, row);
      dirty = Math.min(dirty, i);
    }
    const trim = Math.max(
      raw.length - historyLimit,
      Number.isFinite(firstTime) ? lowerBound(raw, firstTime) : 0,
    );
    if (trim > 0) {
      raw.splice(0, trim);
      dirty = 0;
    }
    if (dirty < raw.length || trim > 0) output = derived.update(raw, dirty);
    return { rows: output, changed: output.slice(dirty), reset: trim > 0 };
  }
  return {
    history,
    apply,
    configure(ids, useHeikin) {
      derived = createStudySeries(ids, { heikin: useHeikin });
      output = derived.update(raw);
      return output;
    },
  };
}
