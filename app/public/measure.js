import { measureMove } from "./chart-evidence.js";

export function measurementTool({
  button,
  strip,
  canvas,
  format,
  invalidate,
  onStart,
}) {
  let picking = false,
    first = null,
    last = null,
    cursor = null;
  const note = strip.querySelector("output");
  function clear() {
    picking = false;
    first = last = cursor = null;
    invalidate();
  }
  button.onclick = () => {
    if (picking) return clear();
    clear();
    picking = true;
    onStart();
    canvas.focus({ preventScroll: true });
  };
  strip.querySelector("button").onclick = clear;
  function select(bar) {
    if (!picking || !bar) return false;
    if (first == null) first = bar.time;
    else {
      last = bar.time;
      picking = false;
    }
    cursor = bar.time;
    invalidate();
    return true;
  }
  function draw(rows, indices, bounds, ctx, palette) {
    button.setAttribute("aria-pressed", String(picking));
    const measured = measureMove(rows, first, last ?? cursor);
    // Panning can temporarily hide one of the anchors. Reuse both when they return.
    strip.hidden = !picking && !measured;
    if (strip.hidden) return;
    note.textContent =
      picking && first == null
        ? "Select the first candle · Arrow keys move, Enter selects"
        : picking && last == null
          ? "Select the ending candle"
          : "";
    if (!measured) return;
    const { x, y, T, B, dx } = bounds;
    const xa = x(indices.get(measured.from)),
      xb = x(indices.get(measured.to));
    ctx.save();
    ctx.globalAlpha = 0.09;
    ctx.fillStyle = palette.blue;
    ctx.fillRect(xa - dx / 2, T, xb - xa + dx, B - T);
    ctx.globalAlpha = 0.9;
    ctx.strokeStyle = palette.blue;
    ctx.fillStyle = palette.blue;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(xa, y(measured.startClose));
    ctx.lineTo(xb, y(measured.endClose));
    ctx.stroke();
    for (const [px, py] of [
      [xa, y(measured.startClose)],
      [xb, y(measured.endClose)],
    ]) {
      ctx.beginPath();
      ctx.arc(px, py, 3, 0, 2 * Math.PI);
      ctx.fill();
    }
    ctx.restore();
    const pct =
      (measured.changePercent >= 0 ? "+" : "") +
      measured.changePercent.toFixed(2) +
      "%";
    note.textContent =
      (picking ? "Select end · " : "Close to close · ") +
      pct +
      " · " +
      format(measured.startClose) +
      " → " +
      format(measured.endClose) +
      " · " +
      measured.bars +
      " bars";
  }
  return {
    select,
    draw,
    clear,
    active: () => picking,
    hover: (time) => {
      cursor = time;
    },
    restore(value) {
      first = value?.from ?? null;
      last = value?.to ?? null;
      cursor = null;
      picking = false;
    },
    value: (rows) => measureMove(rows, first, last),
  };
}
