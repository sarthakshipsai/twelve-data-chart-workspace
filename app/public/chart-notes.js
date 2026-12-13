// A personal label is anchored to a recorded close. Its text is never market evidence.
const command =
  /^(?:please\s+)?(?:label\b|annotate\b|write\b|(?:add|leave|make)\s+(?:a\s+)?note\b|mark\b.{0,35}?\bas\b)/iu;
const instruction =
  "Select a candle, then type Label this candle “Retest” with your own words inside the quotes.";
export const maxNoteLength = 72;

function validText(value) {
  return (
    typeof value === "string" &&
    Boolean(value.trim()) &&
    [...value].length <= maxNoteLength &&
    !/[\p{Cc}\p{Cf}]/u.test(value)
  );
}

export function chartNote(text, rows, anchorTime) {
  if (!Number.isSafeInteger(anchorTime) || !validText(text)) return null;
  const candle = rows.find((row) => row.time === anchorTime);
  if (!candle || !Number.isFinite(candle.close)) return null;
  return {
    kind: "note",
    callout: {
      time: candle.time,
      price: candle.close,
      title: text.trim(),
      detail: "Your note",
    },
  };
}

export function restoreNoteReading(text, active) {
  const drawing = chartNote(text, active.rows, active.anchorTime);
  if (!drawing) return null;
  return {
    title: "Candle labeled",
    body: drawing.callout.title,
    facts: [
      ["Pinned to", active.stamp(drawing.callout.time) + " · " + active.zone],
    ],
    annotation: "note",
    noteText: drawing.callout.title,
    callout: drawing.callout,
    evidence: {
      title: "Where the label is attached",
      body: "Your wording is attached to the selected candle’s recorded close.",
    },
  };
}

export function noteReading(question, active) {
  if (!command.test(question)) return null;
  const quoted =
    question.match(/“([^”]+)”\s*[.!]?$/u) ||
    question.match(/"([^"]+)"\s*[.!]?$/u) ||
    question.match(/(?:^|\s)'([^']+)'\s*[.!]?$/u);
  const afterColon = question.match(/:\s*(.+)$/u);
  const text = (quoted?.[1] ?? afterColon?.[1] ?? "").trim();
  if (!validText(text)) {
    return {
      title: "What should the label say?",
      body: instruction,
      note: "Labels can contain up to 72 characters.",
    };
  }
  return restoreNoteReading(text, active) ?? {
    title: "Choose the candle to label",
    body: instruction,
    action: "pick",
  };
}
