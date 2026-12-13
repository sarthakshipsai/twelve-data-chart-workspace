export const studies = {
  macd: { name: "MACD", period: 12, defaultId: "macd12x26x9", pane: true },
  atr: { name: "Average true range", period: 14, pane: true },
  roc: { name: "Rate of change", period: 10, pane: true },
  mom: { name: "Momentum", period: 10, pane: true },
  wma: { name: "Weighted moving average", period: 20 },
  sma: { name: "Simple moving average", period: 20 },
  ema: { name: "Exponential moving average", period: 9 },
  rsi: { name: "Relative strength index", period: 14, pane: true },
  bb: { name: "Bollinger Bands", period: 20 },
};

export function parseStudy(id) {
  if (id.startsWith("macd")) {
    const m = /^macd([1-9]\d{0,2})x([1-9]\d{0,2})x([1-9]\d{0,2})$/.exec(id);
    if (!m || m.slice(1).some((v) => +v < 2 || +v > 200) || +m[1] >= +m[2])
      throw Error(
        "Use periods of 2–200 bars and a slow period longer than the fast period.",
      );
    return { kind: "macd", period: +m[1], slow: +m[2], signal: +m[3] };
  }
  const match = /^(sma|ema|bb|rsi|atr|mom|roc|wma)([1-9]\d{0,2})$/.exec(id);
  if (!match || +match[2] < 2 || +match[2] > 200)
    throw Error("Select a study period between 2 and 200 bars.");
  return { kind: match[1], period: +match[2] };
}

export function parseStudies(value = "sma20,ema9") {
  const ids = value === "" ? [] : value.split(",");
  const kinds = ids.map((id) => parseStudy(id).kind);
  if (new Set(kinds).size !== kinds.length)
    throw Error("Select one period per indicator.");
  return ids;
}

export function linesFor(id) {
  if (parseStudy(id).kind === "macd")
    return [id + "Line", id + "Signal", id + "Histogram"];
  return parseStudy(id).kind === "bb"
    ? [id + "Upper", id + "Middle", id + "Lower"]
    : [id];
}

export function studyLabel(id) {
  const { kind, period } = parseStudy(id);
  if (kind === "macd") return "MACD " + id.slice(4).replaceAll("x", ", ");
  return kind.toUpperCase() + " " + period;
}

// Checkpoint only the scalar accumulators. Lookbacks read the bounded source series.
function nextEma(state, name, period, count, value) {
  if (value == null) return null;
  if (count <= period) {
    state[name + "Sum"] = (state[name + "Sum"] ?? 0) + value;
    if (count === period) state[name] = state[name + "Sum"] / period;
  } else state[name] += ((value - state[name]) * 2) / (period + 1);
  return state[name] ?? null;
}

function calculate(spec, state, row, raw, i) {
  const { kind, period, id, fields } = spec;
  const prev = raw[i - 1],
    expired = raw[i - period];
  if (kind === "macd") {
    const a = nextEma(state, "fast", period, i + 1, row.close);
    const b = nextEma(state, "slow", spec.slow, i + 1, row.close);
    const line = b == null ? null : a - b;
    const signal = nextEma(
      state,
      "signal",
      spec.signal,
      i + 2 - spec.slow,
      line,
    );
    [row[fields[0]], row[fields[1]], row[fields[2]]] = [
      line,
      signal,
      signal == null ? null : line - signal,
    ];
    return;
  }
  if (kind === "mom" || kind === "roc") {
    row[id] = !expired
      ? null
      : kind === "mom"
        ? row.close - expired.close
        : 100 * (row.close / expired.close - 1);
    return;
  }
  if (kind === "atr") {
    const range = prev
      ? Math.max(
          row.high - row.low,
          Math.abs(row.high - prev.close),
          Math.abs(row.low - prev.close),
        )
      : 0;
    state.atr =
      i <= period
        ? (state.atr ?? 0) + range / period
        : state.atr + (range - state.atr) / period;
    row[id] = i < period ? null : state.atr;
    return;
  }
  if (kind === "rsi") {
    const diff = prev ? row.close - prev.close : 0;
    const up = Math.max(diff, 0),
      down = Math.max(-diff, 0);
    state.gain =
      i <= period
        ? (state.gain ?? 0) + up / period
        : state.gain + (up - state.gain) / period;
    state.loss =
      i <= period
        ? (state.loss ?? 0) + down / period
        : state.loss + (down - state.loss) / period;
    row[id] =
      i < period
        ? null
        : state.gain + state.loss === 0
          ? 50
          : (100 * state.gain) / (state.gain + state.loss);
    return;
  }
  if (kind === "wma") {
    state.weighted ??= 0;
    state.sum ??= 0;
    if (expired) {
      state.weighted -= state.sum;
      state.sum -= expired.close;
    }
    state.weighted += row.close * Math.min(i + 1, period);
    state.sum += row.close;
    row[id] =
      i < period - 1 ? null : state.weighted / ((period * (period + 1)) / 2);
    return;
  }
  const origin = raw[0].close,
    delta = row.close - origin;
  state.sum = (state.sum ?? 0) + delta;
  state.squares = (state.squares ?? 0) + delta * delta;
  if (expired) {
    const old = expired.close - origin;
    state.sum -= old;
    state.squares -= old * old;
  }
  if (i < period - 1) {
    for (const field of fields) row[field] = null;
    return;
  }
  const mean = origin + state.sum / period;
  if (kind === "bb") {
    const offset =
      2 *
      Math.sqrt(
        Math.max(0, state.squares / period - (state.sum / period) ** 2),
      );
    [row[fields[0]], row[fields[1]], row[fields[2]]] = [
      mean + offset,
      mean,
      mean - offset,
    ];
  } else if (kind === "ema") {
    state.ema =
      state.ema == null
        ? mean
        : state.ema + ((row.close - state.ema) * 2) / (period + 1);
    row[id] = state.ema;
  } else row[id] = mean;
}

export function createStudySeries(ids, { heikin = false } = {}) {
  const specs = ids.map((id) => ({
    ...parseStudy(id),
    id,
    fields: linesFor(id),
  }));
  const output = [],
    checkpoints = new Map();
  const fresh = () => specs.map(() => ({}));
  const copy = (states) => states.map((s) => ({ ...s }));
  let tail = fresh();
  // Each checkpoint stores the state BEFORE its candle. The open candle gets
  // its own checkpoint so a one-second correction costs just one step per study.
  function update(raw, changed = 0) {
    const lastIndex = output.length - 1;
    let first = 0,
      states;
    if (changed > 0 && lastIndex >= 0 && changed >= lastIndex) {
      first = lastIndex;
      states = copy(tail);
    } else if (
      changed >= 128 &&
      checkpoints.has(Math.floor(changed / 128) * 128)
    ) {
      first = Math.floor(changed / 128) * 128;
      states = copy(checkpoints.get(first));
    } else states = fresh();
    for (let i = first; i < raw.length; i++) {
      if (i % 128 === 0) checkpoints.set(i, copy(states));
      if (i === raw.length - 1) tail = copy(states);
      const row = { ...raw[i] };
      specs.forEach((spec, k) => calculate(spec, states[k], row, raw, i));
      if (heikin) {
        const prev = output[i - 1];
        row.haClose = (row.open + row.high + row.low + row.close) / 4;
        row.haOpen = prev
          ? (prev.haOpen + prev.haClose) / 2
          : (row.open + row.close) / 2;
        row.haHigh = Math.max(row.high, row.haOpen, row.haClose);
        row.haLow = Math.min(row.low, row.haOpen, row.haClose);
      }
      output[i] = row;
    }
    output.length = raw.length;
    for (const i of checkpoints.keys())
      if (i >= raw.length) checkpoints.delete(i);
    return output;
  }
  return { update };
}

export function withStudies(candles, ids) {
  return ids.length
    ? createStudySeries(ids).update(candles)
    : candles.map((bar) => ({ ...bar }));
}
