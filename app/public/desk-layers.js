import { lowerBound } from "./desk-series.js";
import { insideSession } from "./market-sessions.js";
import { linesFor, parseStudy, studies } from "./studies.js";

export function deskLayers({ settings, ruler, colorFor }) {
  let lines = [],
    indices = new Map();
  function priceValues(rows) {
    if (!rows.length) return [];
    const { local, remote, palette } = settings();
    indices = new Map(rows.map((b, i) => [b.time, i]));
    lines = [];
    for (const id of local) {
      if (studies[parseStudy(id).kind].pane) continue;
      for (const key of linesFor(id))
        lines.push({ key, points: rows, color: colorFor(id) });
    }
    for (const study of remote) {
      if (study.group !== "Overlap studies") continue;
      const start = lowerBound(study.values, rows[0].time);
      const end = lowerBound(study.values, rows.at(-1).time + 1);
      const points = study.values.slice(start, end);
      study.fields.forEach((key, i) =>
        lines.push({
          key,
          points,
          color: [palette.sma20, palette.ema9, palette.blue][i % 3],
        }),
      );
    }
    return lines.flatMap(({ key, points }) =>
      points
        .filter((b) => indices.has(b.time))
        .map((b) => b[key])
        .filter(Number.isFinite),
    );
  }
  function under(ctx, f) {
    const { shade, interval, palette } = settings();
    if (!shade || interval >= 1440) return;
    ctx.save();
    ctx.fillStyle = palette.blue;
    ctx.globalAlpha = 0.075;
    f.bars.forEach((b, i) => {
      if (insideSession(b.time, shade))
        ctx.fillRect(f.xAt(i) - f.step / 2, f.top, f.step, f.height);
    });
    ctx.restore();
  }
  function over(ctx, f) {
    const { pattern, range, anchorTime, callout, annotationStamp, palette } = settings();
    ctx.save();
    for (const { key, points, color } of lines) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      let previous = -2;
      for (const b of points) {
        const i = indices.get(b.time);
        if (i === undefined || !Number.isFinite(b[key])) continue;
        const x = f.xAt(i),
          y = f.yForPrice(b[key]);
        if (i === previous + 1) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
        previous = i;
      }
      ctx.stroke();
    }
    function dot(time, price, radius) {
      const i = indices.get(time);
      if (i === undefined) return;
      ctx.beginPath();
      ctx.arc(f.xAt(i), f.yForPrice(price), radius, 0, Math.PI * 2);
      ctx.fill();
    }
    const anchorIndex = indices.get(anchorTime);
    if (anchorIndex !== undefined) {
      const x = f.xAt(anchorIndex);
      ctx.save();
      ctx.fillStyle = palette.blue;
      ctx.globalAlpha = 0.09;
      ctx.fillRect(x - 3, f.top, 6, f.height);
      ctx.globalAlpha = 0.68;
      ctx.strokeStyle = palette.blue;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      ctx.moveTo(x, f.top);
      ctx.lineTo(x, f.top + f.height);
      ctx.stroke();
      ctx.restore();
    }
    if (pattern?.boundaries) {
      ctx.strokeStyle = ctx.fillStyle = palette.sma20;
      for (const boundary of Object.values(pattern.boundaries)) {
        const samples = pattern.sampleTimes;
        if (samples?.length) {
          ctx.beginPath();
          ctx.setLineDash([5, 3]);
          let started = false;
          for (let position = 0; position < samples.length; position++) {
            const i = indices.get(samples[position]);
            if (i === undefined) continue;
            const x = f.xAt(i);
            const y = f.yForPrice(boundary.start + position * boundary.slopePerBar);
            if (started) ctx.lineTo(x, y);
            else ctx.moveTo(x, y);
            started = true;
          }
          ctx.stroke();
          ctx.setLineDash([]);
        } else {
          const a = indices.get(pattern.from), b = indices.get(pattern.to);
          if (a !== undefined && b !== undefined) {
            ctx.beginPath();
            ctx.setLineDash([5, 3]);
            ctx.moveTo(f.xAt(a), f.yForPrice(boundary.start));
            ctx.lineTo(f.xAt(b), f.yForPrice(boundary.end));
            ctx.stroke();
            ctx.setLineDash([]);
          }
        }
        for (const t of boundary.touches) dot(t.time, t.price, 2.6);
      }
    }
    for (const point of range || []) {
      const i = indices.get(point.time);
      const start = point.from == null ? undefined : lowerBound(f.bars, point.from);
      const end = point.to == null ? undefined : lowerBound(f.bars, point.to + 1) - 1;
      const spans = start !== undefined && end !== undefined && start <= end;
      if (i === undefined && !spans) continue;
      const isUpper = /high|resistance/i.test(point.label);
      const color = point.reference ? palette.ema9 : point.touches ? palette.sma20 : palette.blue;
      const y = f.yForPrice(point.price);
      if (y < f.top || y > f.top + f.height) continue;
      ctx.strokeStyle = ctx.fillStyle = color;
      if (spans) {
        ctx.beginPath();
        ctx.setLineDash([5, 4]);
        ctx.moveTo(f.xAt(start), y);
        ctx.lineTo(f.xAt(end), y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      for (const touch of point.touches ?? [point]) dot(touch.time, touch.price, 3);
      const labelWidth = ctx.measureText(point.label).width;
      const desired = f.xAt(i ?? end) - labelWidth - 7;
      const x = Math.max(f.left + 5, Math.min(f.left + f.width - labelWidth - 5, desired));
      const baseline = Math.max(f.top + 12, Math.min(f.top + f.height - 4, y + (isUpper ? -8 : 14)));
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillStyle = palette.panel;
      ctx.fillRect(x - 3, baseline - 10, labelWidth + 6, 13);
      ctx.fillStyle = color;
      ctx.fillText(point.label, x, baseline);
    }
    ruler.draw(
      f.bars,
      indices,
      { x: f.xAt, y: f.yForPrice, T: f.top, B: f.top + f.height, dx: f.step },
      ctx,
      palette,
    );
    if (callout && indices.has(callout.time))
      paintCallout(ctx, f, callout, f.xAt(indices.get(callout.time)), palette, annotationStamp);
    ctx.restore();
  }
  return { priceValues, under, over };
}

function paintCallout(ctx, frame, callout, x, palette, stamp) {
  const { left, top, width, height } = frame;
  if (width < 90 || height < 74) return;
  const y = frame.yForPrice(callout.price);
  if (y < top || y > top + height) return;
  const format = stamp ?? ((time) => new Date(time * 1000).toISOString().slice(0, 10));
  const font = "11px Montserrat, sans-serif";
  const bold = "600 " + font;
  const maxText = Math.min(218, width - 28);
  const date = callout.originTime ? format(callout.originTime) + " → " + format(callout.time) : format(callout.time);
  const lines = [[callout.title, bold, palette.text], [date, font, palette.muted]];
  if (callout.detail) lines.push([callout.detail, font, palette.text]);
  const wrapped = [];
  let textWidth = 0;
  for (const [text, face, color] of lines) {
    ctx.font = face;
    let line = "";
    for (const word of text.split(/\s+/)) {
      if (line && ctx.measureText(line + " " + word).width > maxText) {
        wrapped.push([line, face, color]);
        textWidth = Math.max(textWidth, ctx.measureText(line).width);
        line = word;
      } else line += (line ? " " : "") + word;
    }
    if (line) {
      wrapped.push([line, face, color]);
      textWidth = Math.max(textWidth, ctx.measureText(line).width);
    }
  }
  const rows = wrapped.slice(0, Math.min(5, Math.floor((height - 19) / 15)));
  const boxWidth = Math.min(textWidth, maxText) + 18;
  const boxHeight = rows.length * 15 + 10;
  const onRight = left + width - x > boxWidth + 20;
  const boxX = Math.max(left + 4, Math.min(left + width - boxWidth - 4, onRight ? x + 16 : x - boxWidth - 16));
  const boxY = Math.max(top + 4, Math.min(top + height - boxHeight - 4, y - boxHeight - 10));
  const joinX = onRight ? boxX : boxX + boxWidth;
  ctx.lineWidth = 1;
  ctx.strokeStyle = ctx.fillStyle = palette.blue;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(joinX, boxY + boxHeight / 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y, 3, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = palette.panel;
  ctx.fillRect(boxX, boxY, boxWidth, boxHeight);
  ctx.strokeStyle = palette.line;
  ctx.strokeRect(boxX, boxY, boxWidth, boxHeight);
  ctx.fillStyle = palette.blue;
  ctx.fillRect(boxX, boxY, 2, boxHeight);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  rows.forEach(([text, face, color], i) => {
    ctx.font = face;
    ctx.fillStyle = color;
    ctx.fillText(text, boxX + 9, boxY + 16 + i * 15, boxWidth - 16);
  });
}
