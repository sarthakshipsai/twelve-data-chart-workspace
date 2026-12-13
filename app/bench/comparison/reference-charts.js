export function highchartsStock(host, initial, color, formatTime, onDraw) {
  const row = ({ time, open, high, low, close }) => [time * 1000, open, high, low, close];
  const { width, height } = host.getBoundingClientRect();
  const chart = Highcharts.stockChart(host, {
    chart: { width, height, animation: false, reflow: false, backgroundColor: color.bg, events: { render: onDraw } },
    time: { timezone: "UTC" },
    accessibility: { enabled: false },
    navigator: { enabled: false },
    rangeSelector: { enabled: false },
    scrollbar: { enabled: false },
    xAxis: {
      ordinal: false,
      minRange: 60_000,
      startOnTick: false,
      endOnTick: false,
      gridLineWidth: 1,
      gridLineColor: color.grid,
      labels: { style: { color: color.text }, formatter() { return formatTime(this.value / 1000); } },
    },
    yAxis: {
      opposite: true,
      gridLineColor: color.grid,
      labels: { style: { color: color.text } },
    },
    series: [{
      type: "candlestick", data: [], animation: false, dataGrouping: { enabled: false },
      color: color.down, lineColor: color.down, upColor: color.up, upLineColor: color.up,
    }],
  });
  const series = chart.series[0];
  const last = () => series.points.at(-1);
  return {
    load: () => series.setData(initial.map(row), false),
    update(batch) {
      for (const { bar } of batch) last().update(row(bar), false, false);
      chart.redraw(false);
    },
    view(from, to) {
      chart.xAxis[0].setExtremes(initial[from].time * 1000 - 30_000, initial[to].time * 1000 + 30_000, false, false);
      chart.redraw(false);
    },
    ready(from, to) {
      const { min, max } = chart.xAxis[0].getExtremes();
      return min === initial[from].time * 1000 - 30_000 && max === initial[to].time * 1000 + 30_000;
    },
    lastClose: () => last()?.close,
    close: () => chart.destroy(),
  };
}

export function amchartsCandles(host, initial, color) {
  const root = am5.Root.new(host);
  root.utc = true;
  const palette = root.interfaceColors;
  palette.set("text", am5.color(color.text));
  palette.set("grid", am5.color(color.grid));
  palette.set("positive", am5.color(color.up));
  palette.set("negative", am5.color(color.down));
  const chart = root.container.children.push(am5stock.StockChart.new(root, {
    stockPositiveColor: am5.color(color.up), stockNegativeColor: am5.color(color.down),
  }));
  const panel = chart.panels.push(am5stock.StockPanel.new(root, {}));
  const xAxis = panel.xAxes.push(am5xy.DateAxis.new(root, {
    baseInterval: { timeUnit: "minute", count: 1 },
    groupData: false,
    renderer: am5xy.AxisRendererX.new(root, { minGridDistance: 60 }),
  }));
  const yAxis = panel.yAxes.push(am5xy.ValueAxis.new(root, {
    renderer: am5xy.AxisRendererY.new(root, { opposite: true }),
  }));
  const series = panel.series.push(am5xy.CandlestickSeries.new(root, {
    xAxis, yAxis,
    turboMode: true,
    valueXField: "stamp",
    openValueYField: "open",
    highValueYField: "high",
    lowValueYField: "low",
    valueYField: "close",
  }));
  chart.set("stockSeries", series);
  const row = (bar) => ({ ...bar, stamp: bar.time * 1000 });
  const view = (from, to) => xAxis.zoomToValues(initial[from].time * 1000 - 30_000, initial[to].time * 1000 + 30_000, 0);
  let initialViewPending = true;
  return {
    load: () => series.data.setAll(initial.map(row)),
    view(from, to) {
      if (!initialViewPending) return view(from, to);
      initialViewPending = false;
      series.events.once("datavalidated", () => view(from, to));
    },
    update(batch) {
      const index = initial.length - 1;
      for (const { bar } of batch) series.data.setIndex(index, row(bar));
    },
    ready(from, to) {
      const min = xAxis.positionToValue(xAxis.get("start"));
      const max = xAxis.positionToValue(xAxis.get("end"));
      return Math.abs(min - initial[from].time * 1000) <= 60_000 && Math.abs(max - initial[to].time * 1000) <= 60_000;
    },
    lastClose: () => series.data.getIndex(initial.length - 1)?.close,
    close: () => root.dispose(),
  };
}

export function d3Candles(host, initial, color, formatTime, onDraw) {
  const { width, height } = host.getBoundingClientRect();
  const left = 12, top = 12, right = width - 66, bottom = height - 28;
  const svg = d3.select(host).append("svg").attr("width", width).attr("height", height);
  const xAxis = svg.append("g").attr("transform", `translate(0,${bottom})`);
  const yAxis = svg.append("g").attr("transform", `translate(${right},0)`);
  const series = svg.append("g");
  const x = d3.scaleLinear().range([left, right]);
  const y = d3.scaleLinear().range([bottom, top]);
  let data, from, to;
  function draw() {
    const visible = data.slice(from, to + 1);
    x.domain([visible[0].time - 30, visible.at(-1).time + 30]);
    const low = d3.min(visible, (bar) => bar.low);
    const high = d3.max(visible, (bar) => bar.high);
    const padding = (high - low) * 0.05;
    y.domain([low - padding, high + padding]);
    xAxis.call(d3.axisBottom(x).ticks(8).tickSizeInner(top - bottom).tickFormat(formatTime));
    yAxis.call(d3.axisRight(y).ticks(6).tickSizeInner(left - right));
    svg.selectAll(".tick line").attr("stroke", color.grid);
    const barWidth = Math.max(1, (right - left) * 0.7 / visible.length);
    const bars = series.selectAll(".bench-candle").data(visible, (bar) => bar.time).join((enter) => {
      const group = enter.append("g").attr("class", "bench-candle");
      group.append("line").attr("stroke", "currentColor");
      group.append("rect").attr("fill", "currentColor");
      return group;
    });
    bars.attr("transform", (bar) => `translate(${x(bar.time)},0)`)
      .attr("color", (bar) => bar.close >= bar.open ? color.up : color.down);
    bars.select("line").attr("y1", (bar) => y(bar.high)).attr("y2", (bar) => y(bar.low));
    bars.select("rect").attr("x", -barWidth / 2).attr("width", barWidth)
      .attr("y", (bar) => Math.min(y(bar.open), y(bar.close)))
      .attr("height", (bar) => Math.max(1, Math.abs(y(bar.open) - y(bar.close))));
    onDraw();
  }
  return {
    load() { data = [...initial]; },
    view(start, end) { from = start; to = end; draw(); },
    ready: (start, end) => from === start && to === end,
    update(batch) {
      for (const { bar } of batch) data[data.length - 1] = bar;
      draw();
    },
    lastClose: () => data.at(-1)?.close,
    close: () => svg.remove(),
  };
}
