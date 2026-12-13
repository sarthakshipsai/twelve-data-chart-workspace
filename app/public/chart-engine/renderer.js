// Draws into a 2D target in CSS pixels. Coordinate mapping belongs to the core.
export const chartColors = Object.freeze({
  background: "#1b1c1f",
  grid: "#303137",
  axis: "#9da3ae",
  text: "#f0f1f5",
  up: "#089981",
  down: "#F23645",
  accent: "#6ba4ff",
  accentText: "#101826",
  crosshair: "#a3aab7",
});

export function plotLayout(
  width,
  height,
  { axisWidth = 77, insetTop = 13, insetBottom = 25 } = {},
) {
  const right = Math.min(Math.max(40, axisWidth), width * 0.48);
  const left = 8;
  return {
    left,
    top: Math.min(insetTop, height * 0.25),
    width: width - left - right,
    height:
      height -
      Math.min(insetTop, height * 0.25) -
      Math.min(insetBottom, height * 0.3),
  };
}

function segment(ctx, x1, y1, x2, y2) {
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
}

function gridStep(span, target) {
  const estimate = span / target;
  const unit = 10 ** Math.floor(Math.log10(estimate));
  return (
    [1, 2, 2.5, 5, 10].find((multiplier) => multiplier >= estimate / unit) *
    unit
  );
}

function axes(ctx, frame, width, height, options, theme) {
  const {
    left,
    top,
    width: plotWidth,
    height: plotHeight,
    domain,
    bars,
    xAt,
    yForPrice,
  } = frame;
  const right = left + plotWidth;
  const bottom = top + plotHeight;
  const step = gridStep(
    domain.high - domain.low,
    Math.max(2, Math.floor(plotHeight / 52)),
  );
  if (Number.isFinite(step) && step > 0) {
    const first = Math.ceil(domain.low / step);
    const last = Math.floor(domain.high / step);
    ctx.beginPath();
    ctx.textAlign = "left";
    for (let i = 0; i <= Math.min(20, last - first); i++) {
      const price = (first + i) * step,
        y = yForPrice(price);
      if (y < top || y > bottom) continue;
      segment(ctx, left, y, right, y);
      ctx.fillStyle = theme.axis;
      ctx.fillText(
        options.formatPrice(price),
        right + 6,
        y,
        Math.max(1, width - right - 9),
      );
    }
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.strokeStyle = theme.grid;
  ctx.beginPath();
  segment(ctx, left, bottom, right, bottom);
  segment(ctx, right, top, right, bottom);
  ctx.stroke();

  // Draw fewer labels on narrower charts. Track label edges for irregular spacing.
  const slots = Math.min(bars.length, Math.max(2, Math.floor(plotWidth / 86)));
  let previousRight = -Infinity;
  ctx.textAlign = "left";
  ctx.fillStyle = theme.axis;
  for (let i = 0; i < slots; i++) {
    const index = Math.round((i * (bars.length - 1)) / Math.max(1, slots - 1));
    const label = options.formatTime(bars[index].time, frame);
    const labelWidth = ctx.measureText(label).width;
    const x = Math.max(
      left,
      Math.min(right - labelWidth, xAt(index) - labelWidth / 2),
    );
    if (x < previousRight + 7 || labelWidth > plotWidth) continue;
    ctx.fillText(label, x, (bottom + height) / 2);
    previousRight = x + labelWidth;
  }
}

// At subpixel density combine only candles that land in the same column. The
// painted column retains the first open, last close and all observed extremes.
function candleColumns(rows, frame) {
  if (frame.step >= 1) return rows;
  const columns = [];
  for (let i = 0; i < rows.length; i++) {
    const bar = rows[i];
    const column = Math.floor(frame.xAt(i));
    const last = columns.at(-1);
    if (last?.x === column + 0.5) {
      last.high = Math.max(last.high, bar.high);
      last.low = Math.min(last.low, bar.low);
      last.close = bar.close;
    } else
      columns.push({
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        x: column + 0.5,
      });
  }
  return columns;
}

function paintCandles(ctx, frame, rows, style, theme) {
  const bodyWidth = Math.max(1, Math.min(15, frame.step * 0.62));
  const columns = candleColumns(rows, frame);
  const xAt = frame.step < 1 ? (bar) => bar.x : (_, i) => frame.xAt(i);
  for (const rising of [true, false]) {
    const color = rising ? theme.up : theme.down;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < columns.length; i++) {
      const b = columns[i];
      if (b.close >= b.open !== rising) continue;
      const x = xAt(b, i),
        y = frame.yForPrice;
      segment(ctx, x, y(b.high), x, y(b.low));
      if (style === "bars")
        segment(ctx, x - bodyWidth / 2, y(b.open), x, y(b.open));
      if (style === "bars" || style === "hlc")
        segment(ctx, x, y(b.close), x + bodyWidth / 2, y(b.close));
    }
    ctx.stroke();
    if (style === "bars" || style === "hlc") continue;
    for (let i = 0; i < columns.length; i++) {
      const b = columns[i];
      if (b.close >= b.open !== rising) continue;
      const open = frame.yForPrice(b.open),
        close = frame.yForPrice(b.close);
      const x = xAt(b, i) - bodyWidth / 2;
      const bodyTop = Math.min(open, close),
        bodyHeight = Math.max(1, Math.abs(open - close));
      if (style === "hollow" && rising && bodyWidth > 2) {
        ctx.fillStyle = theme.background;
        ctx.fillRect(x, bodyTop, bodyWidth, bodyHeight);
        ctx.strokeRect(x, bodyTop, bodyWidth, bodyHeight);
      } else ctx.fillRect(x, bodyTop, bodyWidth, bodyHeight);
    }
  }
}

function paintLine(ctx, frame, rows, style, theme) {
  const bottom = frame.top + frame.height;
  const { xAt, yForPrice } = frame;
  let start = 0;
  while (start < rows.length) {
    let end = start + 1;
    while (
      end < rows.length &&
      (frame.timeMode !== "elapsed" ||
        rows[end].time - rows[end - 1].time <= frame.intervalSeconds * 1.5)
    )
      end++;
    ctx.beginPath();
    ctx.moveTo(xAt(start), yForPrice(rows[start].close));
    for (let i = start + 1; i < end; i++)
      ctx.lineTo(xAt(i), yForPrice(rows[i].close));
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 1.6;
    if (end - start === 1) {
      const x = xAt(start),
        y = yForPrice(rows[start].close);
      ctx.fillStyle = theme.accent;
      ctx.arc(x, y, 2, 0, 2 * Math.PI);
      ctx.fill();
    } else {
      ctx.stroke();
      if (style === "area") {
        ctx.lineTo(xAt(end - 1), bottom);
        ctx.lineTo(xAt(start), bottom);
        ctx.closePath();
        const fill = ctx.createLinearGradient(0, frame.top, 0, bottom);
        fill.addColorStop(0, theme.accent);
        fill.addColorStop(1, theme.background);
        ctx.fillStyle = fill;
        ctx.globalAlpha = 0.16;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }
    start = end;
  }
}

function priceTag(ctx, text, x, y, width, color, background) {
  ctx.fillStyle = background;
  ctx.fillRect(x, y - 9, width, 18);
  ctx.textAlign = "center";
  ctx.fillStyle = color;
  ctx.fillText(text, x + width / 2, y, Math.max(1, width - 6));
}

function paintCursor(ctx, frame, hit, width, height, options, theme) {
  const { left, top } = frame,
    right = left + frame.width,
    bottom = top + frame.height;
  ctx.strokeStyle = theme.crosshair;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  segment(ctx, hit.x, top, hit.x, bottom);
  const priceVisible = hit.y >= top && hit.y <= bottom;
  if (priceVisible) segment(ctx, left, hit.y, right, hit.y);
  ctx.stroke();
  ctx.setLineDash([]);
  if (priceVisible) priceTag(
    ctx,
    options.formatPrice(hit.price),
    right,
    hit.y,
    width - right,
    theme.background,
    theme.crosshair,
  );

  const label = options.formatInspectTime(hit.bar.time);
  const labelWidth = Math.min(frame.width, ctx.measureText(label).width + 14);
  const tx = Math.min(
    right - labelWidth,
    Math.max(left, hit.x - labelWidth / 2),
  );
  priceTag(
    ctx,
    label,
    tx,
    (bottom + height) / 2,
    labelWidth,
    theme.background,
    theme.crosshair,
  );
}

export function renderChart(ctx, frame, size, options, hit, displayBars) {
  const { width, height } = size;
  const theme = options.theme;
  ctx.save();
  try {
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = theme.background;
    ctx.fillRect(0, 0, width, height);
    ctx.font = options.font;
    ctx.textBaseline = "middle";
    if (!frame?.bars.length) {
      ctx.fillStyle = theme.axis;
      ctx.textAlign = "center";
      if (options.emptyText)
        ctx.fillText(
          options.emptyText,
          width / 2,
          height / 2,
          Math.max(1, width - 12),
        );
      return;
    }

    axes(ctx, frame, width, height, options, theme);
    const rows = displayBars?.length === frame.bars.length ? displayBars : frame.bars;
    const last = rows.at(-1);
    const lineStyle = options.style === "line" || options.style === "area";
    const lastColor = lineStyle ? theme.accent : last.close >= last.open ? theme.up : theme.down;
    ctx.save();
    try {
      ctx.beginPath();
      ctx.rect(frame.left, frame.top, frame.width, frame.height);
      ctx.clip();

      if (options.beforeSeries) {
        ctx.save();
        try {
          options.beforeSeries(ctx, frame);
        } finally {
          ctx.restore();
        }
      }
      if (lineStyle)
        paintLine(ctx, frame, rows, options.style, theme);
      else paintCandles(ctx, frame, rows, options.style, theme);
      if (options.afterSeries) {
        ctx.save();
        try {
          options.afterSeries(ctx, frame);
        } finally {
          ctx.restore();
        }
      }

      if (options.showLastPrice) {
        const close = rows.at(-1).close,
          y = frame.yForPrice(close);
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        segment(ctx, frame.left, y, frame.left + frame.width, y);
        ctx.strokeStyle = lastColor;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.setLineDash([]);
      }
    } finally {
      ctx.restore();
    }
    if (options.showLastPrice) {
      const close = last.close;
      const right = frame.left + frame.width;
      const y = frame.yForPrice(close);
      if (y >= frame.top && y <= frame.top + frame.height) priceTag(
        ctx,
        options.formatPrice(close),
        right,
        y,
        width - right,
        lineStyle ? theme.accentText : "#0b1418",
        lastColor,
      );
    }
    if (hit) paintCursor(ctx, frame, hit, width, height, options, theme);
  } finally {
    ctx.restore();
  }
}
