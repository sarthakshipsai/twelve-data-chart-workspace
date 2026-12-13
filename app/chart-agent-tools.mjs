import { maxNoteLength } from "./public/chart-notes.js";
import { annotationKinds, chartAnnotation } from "./public/analyst-annotations.js";

const snapshotId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const maxUrlLength = 4096;
const maxSymbolLength = 64;
export const maxRequestBytes = 16 * 1024;
export const maxResultBytes = 8 * 1024 * 1024;

const snapshotTool = {
  name: "read_chart_snapshot",
  description:
    "Read a frozen chart and its research evidence by snapshot ID, including any multi-timeframe comparison at its historical cutoff. Pass the Open saved chart link to reproduce candle labels, breakout evidence and other chart marks.",
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string", pattern: snapshotId.source },
      url: {
        type: "string",
        maxLength: maxUrlLength,
        description: "The Open saved chart link from this Twelve Data workspace.",
      },
      reading: { type: "string", enum: annotationKinds },
      note: {
        type: "string",
        maxLength: maxNoteLength,
        description: "Text of a user-written candle label when reading is note.",
      },
      anchor: { type: "integer", description: "Selected candle time in Unix seconds." },
      date: {
        type: "string",
        pattern: datePattern.source,
        description: "Event date in the saved chart’s display zone.",
      },
    },
    oneOf: [{ required: ["id"] }, { required: ["url"] }],
    additionalProperties: false,
  },
};
const methods = [
  {
    name: "read_visible_chart",
    description:
      "Read the local chart viewport, symbol, interval, chart type, display zone, actual market candles, active studies, Tokyo window and pattern evidence, time-axis spacing and a two-candle measurement when present.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "read_market_sessions",
    description:
      "Read the active regional FX windows, observed ranges, relative volatility and available live spread or volume for the connected symbol.",
    inputSchema: {
      type: "object",
      properties: { symbol: { type: "string", minLength: 1, maxLength: maxSymbolLength } },
      required: ["symbol"],
      additionalProperties: false,
    },
  },
  snapshotTool,
  {
    name: "read_strategy_run",
    description: "Read a completed screen or backtest from the local Strategy workspace by its saved run ID. Use the ID from the Strategy result.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", pattern: snapshotId.source } },
      required: ["id"],
      additionalProperties: false,
    },
  },
].map((tool) => ({
  ...tool,
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
}));

export function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function rpcFault(code, message, data) {
  return Object.assign(new Error(message), { code, data });
}

function savedReference(input, origins) {
  if (!Object.hasOwn(input, "url")) return { args: input };
  const link = typeof input.url === "string" && input.url.length <= maxUrlLength
    ? URL.parse(input.url, origins[0])
    : null;
  if (
    Object.hasOwn(input, "id") || !link || link.pathname !== "/" ||
    link.username || link.password || !origins.includes(link.origin)
  ) throw rpcFault(-32602, "Use an Open saved chart link from this Twelve Data workspace.");

  const args = {};
  for (const key of ["snapshot", "reading", "date", "note", "anchor"]) {
    const values = link.searchParams.getAll(key);
    if (values.length > 1) throw rpcFault(-32602, "Saved chart link has duplicate parameters.");
    if (!values.length) continue;
    if (key === "anchor" && !/^\d+$/.test(values[0]))
      throw rpcFault(-32602, "Select a candle timestamp in Unix seconds.");
    args[key === "snapshot" ? "id" : key] = key === "anchor" ? Number(values[0]) : values[0];
  }
  return { args, origin: link.origin };
}

function textResult(text, isError = false) {
  return { content: [{ type: "text", text }], isError };
}

function withAnnotation(snapshot, { reading, anchor, date, note }) {
  if (reading === undefined && anchor === undefined && date === undefined && note === undefined)
    return snapshot;
  if (
    (anchor !== undefined && (!Number.isSafeInteger(anchor) || anchor !== snapshot.candles.at(-1)?.time)) ||
    (reading !== undefined && !annotationKinds.includes(reading)) ||
    (reading === "note" && (anchor === undefined || !note)) ||
    (note !== undefined && (reading !== "note" || typeof note !== "string" || [...note].length > maxNoteLength)) ||
    (date !== undefined && (!reading || typeof date !== "string" || !datePattern.test(date)))
  ) throw rpcFault(-32602, "Check the reading, date and last candle timestamp in the saved analyst link.");

  const analystDrawing = reading ? chartAnnotation(reading, snapshot.candles, anchor ?? null, {
    date,
    note,
    timezone: snapshot.displayZone,
    interval: snapshot.intervalMinutes,
  }) : undefined;
  return { ...snapshot, analystAnchor: anchor ?? null, analystDrawing };
}

export function chartAgentTools({ readWorkspace, readSessions, readSnapshot, readStrategyRun, origins }) {
  const available = methods.filter(({ name }) => {
    if (name === "read_visible_chart") return Boolean(readWorkspace);
    if (name === "read_market_sessions") return Boolean(readSessions);
    if (name === "read_strategy_run") return Boolean(readStrategyRun);
    return name === snapshotTool.name;
  });
  return {
    list: () => available,
    async call(params) {
      const { name, arguments: input = {} } = params ?? {};
      const tool = available.find((candidate) => candidate.name === name);
      if (!tool || !isRecord(input) || Object.keys(input).some((key) => !Object.hasOwn(tool.inputSchema.properties, key)))
        throw rpcFault(-32602, "Unknown tool or invalid tool arguments.");

      let read;
      if (name === "read_visible_chart") read = readWorkspace;
      if (name === "read_market_sessions") {
        const { symbol } = input;
        if (typeof symbol !== "string" || !symbol.trim() || symbol.length > maxSymbolLength)
          throw rpcFault(-32602, "Choose a connected instrument symbol.");
        read = () => readSessions(symbol);
      }
      if (name === snapshotTool.name) {
        const { args, origin } = savedReference(input, origins);
        if (typeof args.id !== "string" || !snapshotId.test(args.id))
          throw rpcFault(-32602, "Provide a valid saved chart ID or Open saved chart link.");
        read = async () => withAnnotation(await readSnapshot(args.id, origin), args);
      }
      if (name === "read_strategy_run") {
        if (typeof input.id !== "string" || !snapshotId.test(input.id))
          throw rpcFault(-32602, "Provide a valid strategy run ID.");
        read = () => readStrategyRun(input.id);
      }

      let payload;
      try {
        const result = await read();
        if (result == null) return textResult("The requested saved result has expired or is unknown.", true);
        payload = JSON.stringify(result);
      } catch (error) {
        return textResult(error.status || error.code === -32602
          ? error.message
          : "The Twelve Data chart context is unavailable.", true);
      }
      if (Buffer.byteLength(payload) > maxResultBytes)
        return textResult("The chart exceeds the MCP response limit. Save a smaller chart window and pass its link.", true);
      return textResult(payload);
    },
  };
}
