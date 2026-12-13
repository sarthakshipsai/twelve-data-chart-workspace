import { createChart } from "./chart-engine/index.js";
import { chartColors } from "./chart-engine/renderer.js";
import { lowerBound } from "./chart-engine/series.js";
import { candleContextBars, candlePattern, candleSchedule, candleShape, candleStatus, isNamedCandleShape } from "./candle-shape.js";
import { intervalLabel, tradingDates, zones } from "./chart-tools.js";
import { esc, hydrateLogo, icon, logo, marketDataMessage } from "./shared.js";
import { instrumentArtwork } from "./instrument-art.js";
import { priceFormatter } from "./price-format.js";
import { mountLiveResearchChart } from "./research-live.js";
import { equityScreenConditions, isEquityScreen, positionUnitsLabel, strategyRule } from "./strategy-rules.js";

const percent = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const decimal = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 });
const costRate = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 8 });
const pct = (v, signed = true) => {
  if (!Number.isFinite(v)) return "—";
  const sign = Math.abs(v) < 0.005 ? "" : v < 0 ? "−" : signed ? "+" : "";
  return sign + percent.format(Math.abs(v)) + "%";
};
const tone = v => v < 0 ? "rrLoss" : v > 0 ? "rrGain" : "";
const signalTone = signal => signal === "entry" ? "rrEntry" : signal === "exit" ? "rrExit" : "";
const stat = (label, value, color = "") =>
  '<div><dt>' + esc(label) + '</dt><dd class="' + color + '">' + esc(value) + '</dd></div>';

function dateLabels(interval) {
  let zone;
  try { zone = localStorage.getItem("td-zone"); } catch {}
  if (!Object.hasOwn(zones, zone)) zone = "Asia/Dubai";
  const daily = interval >= 1440;
  const options = { timeZone: daily ? "UTC" : zone, day: "numeric", month: "short" };
  const short = new Intl.DateTimeFormat("en-GB", daily ? options : { ...options, hour:"2-digit", minute:"2-digit", hourCycle:"h23" });
  const full = new Intl.DateTimeFormat("en-GB", { ...short.resolvedOptions(), year:"numeric" });
  const tradingDate = new Intl.DateTimeFormat("en-GB", { ...options, timeZone:"UTC", year:"numeric" });
  const range = (format, a, b) => a === b ? format.format(a) : format.formatRange(a, b);
  return {
    zone,
    short: t => short.format(t * 1000),
    full: t => Number.isFinite(t) ? full.format(t * 1000) : "—",
    range: (from, to) => range(full, from * 1000, to * 1000),
    tradingRange: ({ from, to }) => range(tradingDate, Date.parse(from), Date.parse(to)),
    basis: daily ? "Trading dates" : zones[zone] + " time",
  };
}

function colors(host) {
  const styles = getComputedStyle(host);
  const value = name => styles.getPropertyValue(name).trim();
  return {
    background:value("--panel"), grid:value("--grid"), axis:value("--faint"),
    text:value("--text"),
    accent:value("--blue"), accentText:value("--panel"), crosshair:value("--muted"),
    benchmark:value("--muted"),
    up:value("--candle-up") || chartColors.up, down:value("--candle-down") || chartColors.down,
  };
}

function plotBenchmark(ctx, frame, palette) {
  ctx.save();
  const zero = frame.yForPrice(100);
  if (zero >= frame.top && zero <= frame.top + frame.height) {
    ctx.beginPath();
    ctx.moveTo(frame.left, zero);
    ctx.lineTo(frame.left + frame.width, zero);
    ctx.strokeStyle = palette.grid;
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.setLineDash([4, 4]);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = palette.benchmark;
  frame.bars.forEach((bar, i) => {
    const y = frame.yForPrice(100 + bar.buyHoldPct);
    if (i === 0) ctx.moveTo(frame.xAt(i), y);
    else ctx.lineTo(frame.xAt(i), y);
  });
  ctx.stroke();
  ctx.restore();
}

function plotEvents(ctx, frame, mode, selectedTime, palette) {
  ctx.save();
  frame.bars.forEach((bar, i) => {
    const side = mode === "screen" ? bar.signal : bar.fill;
    const x = frame.xAt(i);
    if (bar.time === selectedTime) {
      ctx.strokeStyle = palette.axis;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, frame.top);
      ctx.lineTo(x, frame.top + frame.height);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = palette.accent;
      ctx.strokeStyle = palette.background;
      ctx.beginPath();
      ctx.arc(x, frame.yForPrice(bar.close), 3.5, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
    }
    if (!side) return;
    const entry = side === "entry", step = entry ? 1 : -1;
    const y = frame.yForPrice(mode === "screen" ? bar.close : (bar.fillPrice ?? bar.open));
    ctx.fillStyle = entry ? palette.up : palette.down;
    ctx.strokeStyle = palette.background;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - 4, y + step * 8);
    ctx.lineTo(x + 4, y + step * 8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  });
  ctx.restore();
}

const equityPrice = new Intl.NumberFormat("en-IN", { style:"currency", currency:"INR", maximumFractionDigits:4 });
const equityVolume = new Intl.NumberFormat("en-IN", { maximumFractionDigits:2 });
const nseTime = new Intl.DateTimeFormat("en-IN", {
  timeZone:"Asia/Kolkata", day:"numeric", month:"short", year:"numeric", hour:"2-digit", minute:"2-digit", hourCycle:"h23",
});
const nseClock = new Intl.DateTimeFormat("en-IN", {
  timeZone:"Asia/Kolkata", hour:"2-digit", minute:"2-digit", hourCycle:"h23",
});

function nseDate(value, withTime = false) {
  const time = typeof value === "string" ? Date.parse(value) : value * 1000;
  if (value == null || !Number.isFinite(time)) return "";
  return withTime && !/^\d{4}-\d{2}-\d{2}$/.test(value) ? nseTime.format(time) + " IST" : tradingDates.format(time);
}

function mountEquityScreen(host, run, { onSave, onRerun, onUseLatest, isSaved }) {
  const { plan, coverage } = run;
  const rows = run.matches;
  const count = run.matchCount ?? rows.length;
  const lastMatchTime = rows.reduce((latest, row) => Math.max(latest, row.priceAsOf ?? 0), 0);
  const day = nseDate(run.sessionDate), asOf = nseDate(run.asOf, true);
  const priceAsOf = nseDate(run.priceAsOf || lastMatchTime || null, true);
  const source = run.dataSource || "Twelve Data";
  const membership = run.universeSource;
  const noSession = run.sessionStatus === "no-session";
  const live = coverage.evaluated > 0 && run.priceKind === "last-trade" && run.volumeStatus === "session-to-date";
  const awaitingClose = !live && (run.sessionStatus === "open" || run.sessionStatus === "pre-open");
  const status = noSession ? "No NSE trading session" : run.sessionStatus === "pre-open" ? "The NSE session has not opened" :
    awaitingClose ? "The completed session is pending" :
    run.status === "unavailable" ? "NSE data unavailable" : run.status === "partial" ? "Partial NSE data coverage" :
    count ? count + (count === 1 ? " matching stock" : " matching stocks") : "No stocks met both filters";
  const number = (format, value) => Number.isFinite(value) ? format.format(value) : "—";
  const perPage = 12;
  let page = 0;
  const provenance = [];
  if (source) provenance.push("Price source · " + source);
  if (membership?.publisher) {
    const dated = nseDate(membership.membershipDate), fetched = nseDate(membership.fetchedAt);
    provenance.push("Constituents · " + membership.publisher +
      (dated ? " · dated " + dated : fetched ? " · list fetched " + fetched : ""));
  }
  if (priceAsOf) provenance.push("Prices as of " + priceAsOf);
  if (asOf) provenance.push("Checked " + asOf);
  const coverageLabel = coverage.evaluated + " of " + coverage.total + " members evaluated";
  const closest = value => value === 0 ? "At high" :
    Number.isFinite(value) ? pct(Math.abs(value), false) + (value > 0 ? " below" : " above") : "—";
  const unavailable = coverage.unavailable || [];
  const reasons = coverage.reasons || [];
  const appendix = !awaitingClose && !noSession && coverage.missing ?
    '<details class="rrDisclosure rrEquityDisclosure"><summary><span>Unavailable NSE data</span><span class="rrLogCount">' +
    esc(coverage.missing + " members") + '</span></summary><div class="rrEquityMissing">' +
    (reasons.length ? '<ul>' + reasons.map(({ reason, count }) =>
      '<li>' + esc(reason) + ' · ' + esc(count) + '</li>').join("") + '</ul>' : '') +
    (unavailable.length ? '<p>' + esc("Affected symbols: " + unavailable.slice(0, 12).map(item => item.symbol).join(", ") +
      (coverage.missing > Math.min(12, unavailable.length) ? " and others" : "")) + '</p>' : '') +
    '</div></details>' : "";
  const defaultNote = noSession ? "The date has no NSE trading session, so there is no closing price or volume to screen." :
    awaitingClose ? "This screen uses final closing prices and daily volume." :
    run.status === "partial" ? "Stocks missing a required reading were excluded from the ranking." : "";
  host.classList.add("runReport");
  host.innerHTML = '<header class="rrHeader"><div class="rrHeading"><div><h2>Nifty 500 screen</h2>' +
    '<p>NSE' + (noSession ? "" : live ? " · Intraday snapshot" : " · Daily close") +
    (day ? ' · ' + esc(day) : '') + '</p></div></div></header>' +
    '<section class="rrEquityResult" aria-labelledby="rrEquityStatus"><h3 id="rrEquityStatus">' + esc(status) + '</h3>' +
    '<p class="rrEquityCoverage">' +
    (run.status === "partial" ? esc(count + (count === 1 ? " match" : " matches") + " · ") : '') + esc(coverageLabel) +
    (!noSession && !awaitingClose && coverage.missing ? ' · ' + esc(coverage.missing + " unavailable") : '') + '</p>' +
    ((run.note || defaultNote) ? '<p class="rrEquityNote">' + esc(run.note || defaultNote) + '</p>' : '') +
    (plan.session !== "latest" && (noSession || awaitingClose) && onUseLatest ?
      '<button type="button" class="rrEquityLatest" data-action="latest">Use latest completed session</button>' : '') +
    '<dl class="rrEquityRules">' + equityScreenConditions(plan).map(([label, value]) => stat(label, value)).join("") + '</dl>' +
    '</section><div class="rrEquityMatches"></div>' +
    appendix + '<footer class="rrFooter rrEquityProvenance"><span>' + provenance.map(esc).join(' · ') + '</span><div>' +
    (onSave ? '<button type="button" data-action="save"' + (isSaved ? ' disabled' : '') + '>' +
      icon(isSaved ? "check" : "bookmark") + (isSaved ? "Saved" : "Save screen") + '</button>' : '') +
    (onRerun ? '<button type="button" data-action="rerun">Run again</button>' : '') + '</div></footer>';

  function drawMatches() {
    if (!rows.length) return;
    const from = page * perPage;
    const current = rows.slice(from, from + perPage);
    const body = current.map((item, index) => '<tr><td class="rrEquityStock"><strong>' +
      esc((from + index + 1) + ". " + item.symbol) + '</strong><small>' + esc(item.name || "") + '</small></td>' +
      '<td><strong>' + esc(number(equityPrice, item.price)) + '</strong><small>' +
      esc(closest(item.distancePct)) + '</small><small>High ' + esc(number(equityPrice, item.high)) + '</small>' +
      (live && Number.isFinite(item.priceAsOf) ? '<small>' + esc(nseClock.format(item.priceAsOf * 1000)) + ' IST</small>' : '') + '</td>' +
      '<td><strong>' + esc(number(decimal, item.volumeMultiple)) + '×</strong><small>' + (live ? 'So far ' : 'Vol ') +
      esc(number(equityVolume, item.volume)) + '</small><small>Avg ' + esc(number(equityVolume, item.averageVolume)) +
      '</small></td></tr>').join("");
    host.querySelector(".rrEquityMatches").innerHTML =
      '<p>Ranked by relative volume, then by distance to the high.</p>' +
      '<div class="rrTableScroll" role="region" aria-label="Ranked Nifty 500 matches" tabindex="0">' +
      '<table><thead><tr><th scope="col">Stock</th><th scope="col">' + (live ? "Last price and " : "Close and ") + esc(plan.highWeeks + "-week high") +
      '</th><th scope="col">Relative volume</th></tr></thead><tbody>' + body + '</tbody></table></div>' +
      (rows.length > perPage ? '<div class="rrPages"><button type="button" data-page="-1"' +
        (page === 0 ? ' disabled' : '') + '>Previous</button><span>' + (from + 1) + '–' +
        Math.min(from + perPage, rows.length) + ' of ' + rows.length + '</span><button type="button" data-page="1"' +
        (from + perPage >= rows.length ? ' disabled' : '') + '>Next</button></div>' : '') +
      (rows.length < count ? '<p>' + esc(rows.length + " of " + count + " matches saved in this browser.") + '</p>' : '');
  }
  drawMatches();
  function onClick(event) {
    const button = event.target.closest("button");
    if (!button || !host.contains(button)) return;
    if (button.dataset.page) {
      page += Number(button.dataset.page);
      drawMatches();
      const control = host.querySelector('button[data-page="' + button.dataset.page + '"]:not(:disabled)');
      (control || host.querySelector(".rrTableScroll")).focus({ preventScroll:true });
    }
    if (button.dataset.action === "latest") onUseLatest?.();
    if (button.dataset.action === "rerun") onRerun?.();
    if (button.dataset.action === "save" && onSave?.() !== false) {
      button.innerHTML = icon("check") + "Saved";
      button.disabled = true;
    }
  }
  host.addEventListener("click", onClick);
  return { destroy() { host.removeEventListener("click", onClick); } };
}

export function mountResearchReport(host, run, { onSave, onRerun, onUseLatest, isSaved = false } = {}) {
  if (isEquityScreen(run.plan)) return mountEquityScreen(host, run, { onSave, onRerun, onUseLatest, isSaved });
  const { plan, rule } = run;
  const isTest = plan.mode === "backtest";
  const reference = strategyRule(plan);
  const dates = dateLabels(plan.interval);
  let row = run.rows.find(item => !item.error) || run.rows[0];
  let view = isTest ? "performance" : "price";
  let chart = null, live = null, page = 0, selectedTime = null;
  let palette, formatter, barIndex, saved = isSaved;
  const $ = selector => host.querySelector(selector);

  function disposePlot() {
    chart?.destroy();
    live?.destroy();
    chart = live = null;
  }

  function marketListing() {
    return { id:row.symbol, ticker:row.symbol.split(/[@:]/)[0], exchange:row.exchange, type:row.type, mic:row.mic };
  }

  function studiedPrice() {
    const art = instrumentArtwork(marketListing());
    return priceFormatter({ symbol:row.symbol, type:art.kind === "forex" ? "Forex" : "" });
  }

  function marketHeader() {
    const marketTabs = run.rows.length === 1 ? "" :
      '<div class="rrSymbols" role="group" aria-label="Result market">' + run.rows.map((item, i) =>
        '<button type="button" data-row="' + i + '" aria-pressed="' + (item === row) + '">' +
        esc(item.symbol) + (item.error ? " · unavailable" : "") + '</button>').join("") + '</div>';
    return '<header class="rrHeader"><div class="rrHeading">' +
      logo(marketListing()) +
      '<div><h2>' + esc(rule.name) + '</h2><p>' + esc(row.symbol) + ' · ' +
      esc(intervalLabel(plan.interval)) + ' · ' + (isTest ? "Backtest" : "Market screen") +
      '</p></div></div></header>' + marketTabs;
  }

  function footer() {
    const archived = row.historySource?.kind === "archive" && Number.isFinite(row.historySource.capturedAt);
    const source = (run.source || "Twelve Data") + (archived ? " · saved " + tradingDates.format(row.historySource.capturedAt * 1000) : "");
    return '<footer class="rrFooter"><span>' + esc(source) + '</span><div>' +
      (onSave ? '<button type="button" class="rrSave" data-action="save"' + (saved ? " disabled" : "") + '>' +
        icon(saved ? "check" : "bookmark") + '<span>' + (saved ? "Saved" : "Save for later") + '</span></button>' : "") +
      (onRerun ? '<button type="button" data-action="rerun">Run again</button>' : "") +
      '</div></footer>';
  }

  function summary() {
    if (isTest) {
      return stat("Strategy return", pct(row.returnPct), tone(row.returnPct)) +
        stat("Buy & hold", pct(row.buyHoldPct), tone(row.buyHoldPct));
    }
    const signal = row.signal === "Entry signal" ? "entry" : row.signal === "Exit signal" ? "exit" : null;
    return stat(plan.dateRange ? "Signal at last tested close" : "Signal at latest close", row.signal, signalTone(signal)) +
      stat("Last close", formatter(row.close));
  }

  function lastScreenTrigger() {
    const index = row.series?.findLastIndex(point => point.signal) ?? -1;
    const point = index >= 0 ? row.series[index] : row.lastTrigger;
    const age = index >= 0 ? row.series.length - index - 1 : point?.barsAgo;
    const label = '<span class="rrRecentLabel">Most recent trigger</span>';
    if (!point) return '<div class="rrRecentSignal"><div>' + label + '<p>' +
      (row.series?.length || row.lastTrigger === null ? "No entry or exit triggered in this window." : "Signal history unavailable.") + '</p></div></div>';
    const entry = point.signal === "entry";
    const detail = signalReading(point);
    const when = age === 0 ? (plan.dateRange ? "Last tested close" : "Latest close") : age + (age === 1 ? " candle ago" : " candles ago");
    return '<div class="rrRecentSignal"><div>' + label + '<p><strong class="' + signalTone(point.signal) + '">' +
      (entry ? "Entry" : "Exit") + '</strong> · ' + esc(dates.full(point.time)) + ' · ' + esc(when) + '</p>' +
      (detail ? '<small>' + esc(detail) + '</small>' : '') + '</div>' +
      (barIndex.has(point.time) ? '<button type="button" class="rrViewSignal" data-event="' + point.time + '">View signal</button>' : '') + '</div>';
  }

  function draw() {
    const expanded = new Set([...host.querySelectorAll(".rrDisclosure[open]")].map(node => node.dataset.section));
    const disclosure = (section, title, className) =>
      '<details class="rrDisclosure" data-section="' + section + '"' + (expanded.has(section) ? " open" : "") +
      '><summary><span>' + title + '</span>' + (section === "log" ? ' <span class="rrLogCount"></span>' : '') +
      '</summary><div class="' + className + '"></div></details>';
    disposePlot();
    palette = colors(host);
    formatter = studiedPrice();
    barIndex = new Map(row.series?.map(point => [point.time, point]));
    host.classList.add("runReport");
    host.innerHTML = marketHeader();
    if (row.error) {
      host.insertAdjacentHTML("beforeend", '<div class="rrEmpty"><h3>History unavailable</h3><p>' +
        esc(marketDataMessage(row.error, "Price history is unavailable for this market.")) + '</p></div>' +
        disclosure("rules", "Rules &amp; assumptions", "rrRules") + footer());
      renderRules();
      return;
    }
    hydrateLogo($(".rrHeading"), marketListing());
    const short = !plan.dateRange && row.bars < plan.bars;
    host.insertAdjacentHTML("beforeend", '<p class="rrPeriod">' +
      esc(dates.range(row.from, row.to)) + ' · ' + esc(dates.basis) +
      (short ? ' <span class="rrCoverage">' + row.bars + ' of ' + plan.bars + ' requested candles</span>' : '') + '</p>' +
      '<div class="rrBody"><section class="rrChartBlock" aria-label="Result chart"><dl class="rrStats' + (isTest ? "" : " rrStatsScreen") + '">' +
      summary() + '</dl>' + (isTest ? '' : lastScreenTrigger()) + '<div class="rrChartActions"><div class="rrViews" role="group" aria-label="Chart view">' +
      (isTest ? '<button type="button" data-view="performance">Performance</button>' : '') +
      '<button type="button" data-view="price">Price</button><button type="button" data-view="live">Live chart</button></div>' +
      '<button type="button" class="rrFit" data-action="fit" title="Fit the full tested period">Fit range</button></div>' +
      '<div class="rrGraphic"><div class="rrLegend"></div>' +
      '<div class="rrPlot"></div><div class="rrCursor"><div class="rrReadout"></div><button type="button" data-action="clear" hidden>Clear focus</button></div>' +
      '<div class="rrCandleReading" aria-live="polite" aria-atomic="true"></div></div></section>' +
      '<div class="rrDetails">' + (isTest ? disclosure("metrics", "Performance details", "rrTradeMetrics") : "") +
      disclosure("log", isTest ? "Trade log" : "Signal history", "rrLedger") +
      disclosure("rules", "Rules &amp; assumptions", "rrRules") + '</div></div>' + footer());
    renderLedger();
    if (isTest) renderMetrics();
    renderRules();
    mountPlot();
  }

  function currency(amount, signed = false) {
    if (!Number.isFinite(amount)) return "—";
    const symbol = row.currency || row.symbol.split("/")[1];
    const options = { maximumFractionDigits:2, minimumFractionDigits:2, signDisplay:signed ? "exceptZero" : "auto" };
    return new Intl.NumberFormat("en-GB",
      /^[A-Z]{3}$/.test(symbol || "") ? { ...options, style:"currency", currency:symbol, currencyDisplay:"code" } : options
    ).format(amount).replace("-", "−");
  }

  function renderRules() {
    const rate = bps => costRate.format((bps || 0) / 100) + "%";
    const sizing = plan.sizing ? positionUnitsLabel(plan.sizing.units) + " per trade, with starting capital of " + currency(plan.sizing.capital) : "Available capital per position";
    const observed = row.error ? "Unavailable" : row.bars + (row.bars === 1 ? " completed candle" : " completed candles");
    const obs = row.evidence;
    const entry = plan.strategy === "custom" ? obs?.entryEvidence : obs;
    const exit = plan.strategy === "custom" ? obs?.exitEvidence : obs;
    const latest = !isTest && obs ? (entry?.indicator === "smaCross" ?
      stat("Latest SMA pair", averagePair(entry)) : Number.isFinite(entry?.value) ?
      stat("Latest RSI", decimal.format(entry.value)) + (Number.isFinite(entry.before ?? entry.previousValue)
        ? stat("Previous RSI", decimal.format(entry.before ?? entry.previousValue)) : "") :
      (Number.isFinite(entry?.upper ?? entry?.level) ? stat("Prior high", formatter(entry.upper ?? entry.level)) : "") +
      (Number.isFinite(exit?.lower ?? exit?.level) ? stat("Prior low", formatter(exit.lower ?? exit.level)) : "")) : "";
    const execution = isTest ?
        stat("Timing", "Signals use the completed candle close. Trades fill at the next available candle open.") +
        stat("Costs", rate(plan.feeBps) + " fee and " + rate(plan.slippageBps) + " slippage per side") +
        stat("Position size", sizing) +
        stat("Valuation", "One long position per market. Any open trade is marked at the final close, with entry costs applied.") +
        stat("Benchmark", "Buy at the first open with the same sizing and entry costs. Mark to the final close.") :
        stat("Timing", "The screen uses the latest completed close. Signal history covers the full observed period.") + latest;
    const description = plan.strategy !== "custom" || plan.rules?.entry?.kind === "smaCross" ? reference.description : "";
    $(".rrRules").innerHTML = (description ? '<p>' + esc(description) + '</p>' : "") +
      '<dl class="rrRuleConditions">' + stat("Entry rule", rule.entry, "rrEntry") + stat("Exit rule", rule.exit, "rrExit") + '</dl>' +
      '<dl>' + execution +
      (row.skippedEntries ? stat("Cash limit", row.skippedEntries + " entries exceeded available cash.") : "") +
      stat("Requested period", plan.dateRange ? dates.tradingRange(plan.dateRange) : plan.bars + " completed candles") +
      stat("Coverage", observed) +
      stat("Data handling", "Split-adjusted prices from Twelve Data. Signals use the candles supplied by the provider across any gaps.") + '</dl>' +
      (reference?.source ? '<p class="rrRuleSource"><a href="' + esc(reference.source) +
        '" target="_blank" rel="noopener noreferrer">' + esc(reference.sourceName) + '</a></p>' : "");
  }

  function renderMetrics() {
    const section = $(".rrTradeMetrics"), m = row.metrics;
    const measure = (label,value,detail) => '<div><dt>' + esc(label) + '</dt><dd>' + esc(value) +
      '</dd>' + (detail ? '<small>' + esc(detail) + '</small>' : "") + '</div>';
    const moneyPnl = v => !Number.isFinite(v) ? "—" : plan.sizing ?
      currency(plan.sizing.capital * v / 100, true) : pct(v);
    const pnlBasis = plan.sizing ? "After trading costs" : "Share of starting capital after costs";
    const marked = row.openPositionMark;
    const position = row.openPosition
      ? measure("Open position", pct(marked?.returnPct), marked ? "Marked at " + formatter(marked.close) : "Long at the end of the tested period")
      : measure("Position at close", "Flat");
    const core = measure("Max drawdown", pct(row.maxDrawdownPct, false), "Largest decline from a prior equity peak") +
      (Number.isFinite(row.buyHoldDrawdownPct) ? measure("Buy & hold drawdown", pct(row.buyHoldDrawdownPct, false)) : "") + position;
    if (!m?.closedTrades) {
      section.innerHTML = '<dl>' + core + '</dl>' + (m ? '<p>Win rate and profit factor appear after the first closed trade.</p>' : "");
      return;
    }
    const unavailable = m.unavailable || {};
    section.innerHTML = '<dl>' + core +
      measure("Profit factor", Number.isFinite(m.profitFactor) ? m.profitFactor.toFixed(2) + "×" : "—",
        unavailable.profitFactor || "Total gains ÷ total losses, after costs") +
      measure("Winning trades", pct(m.winRatePct,false), m.wins + " of " + m.closedTrades + " closed") +
      measure("Winning exit days", pct(m.tradeExitDayWinRatePct,false), unavailable.tradeExitDayWinRatePct ||
        m.winningTradeExitDays + " of " + m.tradeExitDays + " exit days") +
      measure("Average win", moneyPnl(m.avgWinPct), unavailable.avgWinPct || pnlBasis) +
      measure("Average loss", moneyPnl(m.avgLossPct), unavailable.avgLossPct || pnlBasis) +
      measure("Expectancy", moneyPnl(m.expectancyPct), "Average P&L per closed trade") +
      measure("Realized P&L", moneyPnl(m.realizedPnlPct), pnlBasis) + '</dl>';
  }

  function updateReadout(bar) {
    const readout = $(".rrReadout");
    if (!bar) { readout.textContent = ""; return; }
    let fields;
    if (view === "performance") fields = "Strategy " + pct(bar.equityPct) + "   ·   Buy & hold " + pct(bar.buyHoldPct);
    else fields = "O " + formatter(bar.open) + "   H " + formatter(bar.high) + "   L " + formatter(bar.low) +
      (bar.complete === true ? "   C " : "   Last ") + formatter(bar.close);
    const event = view !== "price" ? null : isTest ?
      bar.fill && (bar.fill === "entry" ? "Entry" : "Exit") + " fill at " + formatter(bar.fillPrice ?? bar.open) :
      bar.signal && (bar.signal === "entry" ? "Entry signal" : "Exit signal");
    const text = dates.full(bar.time) + "   ·   " + fields + (event ? "   ·   " + event : "");
    if (readout.textContent !== text) readout.textContent = text;
  }

  function inspectCandle(bars, time, { context = [], preview = false, pinned = false, instrument } = {}) {
    const reading = $(".rrCandleReading"), clear = $('[data-action="clear"]');
    const index = Number.isFinite(time) ? lowerBound(bars, time) : -1;
    const bar = bars[index]?.time === time ? bars[index] : null;
    clear.hidden = !bar || !pinned;
    updateReadout(bar || (view === "price" ? bars.at(-1) : null));
    if (!bar) { reading.replaceChildren(); return; }
    const chartRows = bars.slice(Math.max(0, index - candleContextBars), index + 1);
    const lead = Math.max(0, candleContextBars + 1 - chartRows.length);
    const sample = lead ? context.slice(Math.max(0, context.length - lead)).concat(chartRows) : chartRows;
    const status = candleStatus(bar) + " candle";
    const listing = instrument ? { id:row.symbol, ...instrument } : marketListing();
    const schedule = plan.interval === 1440 ? candleSchedule(listing) : undefined;
    const shape = candleShape(sample, sample.length - 1, false, plan.interval, schedule);
    const pattern = candlePattern(sample, sample.length - 1, plan.interval, schedule);
    const namedShape = shape && (!pattern || isNamedCandleShape(shape));
    const sequence = pattern ? pattern.name + " · " + pattern.bars + " candles" : "";
    const meta = [shape || pattern ? status : "", preview ? "Report history" : ""].filter(Boolean).join(" · ");
    const meaning = pattern?.meaning || shape?.meaning || (bar.complete === false ?
      "These prices cover the interval so far." : bar.complete == null ? "Close status is unavailable." : "");
    const details = '<span class="rrCandlePrices">' + esc($(".rrReadout").textContent) + '</span>' +
      '<div class="rrCandleHead"><strong>' + esc(namedShape ? shape.name : sequence || status) + '</strong>' +
      (meta ? '<span>' + esc(meta) + '</span>' : '') + '</div>' +
      (pattern && namedShape ? '<strong class="rrCandleSequence">' + esc(sequence) + '</strong>' : '') +
      (meaning ? '<p>' + esc(meaning) + '</p>' : '');
    if (reading.innerHTML !== details) reading.innerHTML = details;
  }

  function mountPlot() {
    disposePlot();
    const plot = $(".rrPlot"), legend = $(".rrLegend"), readout = $(".rrReadout");
    plot.replaceChildren();
    readout.textContent = "";
    $(".rrCandleReading").replaceChildren();
    $('[data-action="clear"]').hidden = selectedTime == null || view !== "price";
    for (const b of host.querySelectorAll("[data-view]"))
      b.setAttribute("aria-pressed", String(b.dataset.view === view));
    $(".rrFit").hidden = true;
    const frozenStats = $(".rrStats");
    frozenStats.hidden = view === "live";
    const recentTrigger = $(".rrRecentSignal");
    if (recentTrigger) recentTrigger.hidden = view === "live";
    if (view === "live") {
      legend.textContent = row.symbol + " · " + intervalLabel(plan.interval) + " · Market feed";
      try {
        live = mountLiveResearchChart(plot, { symbol:row.symbol, interval:plan.interval, zone:dates.zone,
          formatPrice:formatter, formatTime:dates.short, formatHistoryTime:dates.full, history:row.series, theme:palette,
          onCandle: (hit, bars, preview, instrument) => inspectCandle(bars, hit?.bar.time, {
            context:preview ? row.candleContext : [], preview, pinned:hit?.pinned, instrument,
          }),
        });
      } catch { plot.textContent = "The live chart could not open. Select Price then try Live chart again."; }
      return;
    }
    const performance = view === "performance";
    legend.innerHTML = performance ? '<span class="rrKey">Strategy</span><span class="rrKey rrBenchmark">Buy &amp; hold</span>' :
      '<span>' + esc(row.symbol) + '</span>' +
      '<span class="rrEventKey rrEntry">▲ Entry ' + (isTest ? 'fill' : 'signal') + '</span>' +
      '<span class="rrEventKey rrExit">▼ Exit ' + (isTest ? 'fill' : 'signal') + '</span>';
    if (!row.series?.length) {
      plot.innerHTML = '<div class="rrEmpty"><p>The candle series for this earlier run is unavailable.</p>' +
        '<button type="button" data-action="rerun">Rerun with current history</button></div>';
      return;
    }
    const bars = performance ? row.series.map(point => {
      const value = 100 + point.equityPct;
      return { time:point.time, open:value, high:value, low:value, close:value,
        equityPct:point.equityPct, buyHoldPct:point.buyHoldPct };
    }) : row.series;
    chart = createChart(plot, { key:row.symbol, intervalSeconds:plan.interval * 60,
      style:performance ? "line" : "candles", visibleBars:bars.length, maxBars:Math.max(1000,bars.length),
      theme:palette, axisWidth:62, insetTop:14, insetBottom:25, showLastPrice:false, showReadout:false,
      font:"10px Montserrat, sans-serif", formatPrice:performance ? n => pct(n - 100) : formatter,
      formatTime:dates.short, formatInspectTime:dates.full,
      getPriceValues:performance ? visible => visible.map(bar => 100 + bar.buyHoldPct) : visible => visible.flatMap(bar => bar.fillPrice == null ? [] : [bar.fillPrice]),
      afterSeries:(ctx,frame) => performance ? plotBenchmark(ctx,frame,palette) :
        plotEvents(ctx,frame,plan.mode,selectedTime,palette),
      onViewport:range => { $(".rrFit").hidden = range.bars >= bars.length; },
      onInspect:hit => {
        if (performance) updateReadout(hit?.bar || bars.at(-1));
        else inspectCandle(bars, hit?.bar.time ?? selectedTime, { context:row.candleContext, pinned:hit?.pinned || selectedTime != null });
      },
      onSelect:() => { selectedTime = null; },
    });
    if (!performance) plot.querySelector("canvas").addEventListener("keydown", event => {
      if (event.key === "Escape" && selectedTime != null) clearCandleFocus();
    });
    chart.setHistory(bars);
    updateReadout(bars.at(-1));
  }

  function dateButton(time, prefix = "") {
    if (!Number.isFinite(time)) return "";
    const text = esc(prefix + dates.full(time));
    if (!barIndex.has(time)) return text;
    return '<button type="button" data-event="' + time + '" title="Inspect this candle on the price chart">' +
      text + '</button>';
  }

  function signalReading(point) {
    const evidence = point?.signalEvidence;
    if (evidence?.indicator === "donchian" && Number.isFinite(evidence.level)) {
      const entry = point.signal === "entry";
      return "Close " + formatter(point.close) + (entry ? " > " : " < ") + "prior " +
        evidence.lookback + "-bar " + (entry ? "high " : "low ") + formatter(evidence.level);
    }
    if (/^rsi\d+$/.test(evidence?.indicator) && [evidence.previousValue, evidence.value, evidence.threshold].every(Number.isFinite))
      return "RSI(" + evidence.indicator.slice(3) + ") " + decimal.format(evidence.previousValue) + " → " +
        decimal.format(evidence.value) + " across " + decimal.format(evidence.threshold);
    if (evidence?.indicator === "smaCross")
      return averagePair(evidence) + " · prev. " + formatter(evidence.previousFast) + " / " + formatter(evidence.previousSlow);
    return "";
  }

  function averagePair({ fastPeriod, slowPeriod, fast, slow }) {
    return "SMA(" + fastPeriod + ") " + formatter(fast) + " · SMA(" + slowPeriod + ") " + formatter(slow);
  }

  function tradeCell(time, price, signal, side, prefix = "") {
    const point = barIndex.get(signal);
    const reading = signalReading(point);
    const hold = plan.rules?.exit?.kind === "hold" && side === "exit";
    return '<td><div class="rrTradePrice">' + esc(formatter(price)) + '</div>' + dateButton(time, prefix) +
      (hold ? '<div class="rrTradeSignal ' + signalTone(side) + '">' + plan.rules.exit.bars + '-bar hold completed</div>' :
        Number.isFinite(signal) && (point?.signal || !barIndex.size) ?
        '<div class="rrTradeSignal ' + signalTone(side) + '">' + dateButton(signal, "Signal · ") +
        (reading ? '<span>' + esc(reading) + '</span>' : '') + '</div>' : '') + '</td>';
  }

  function renderLedger() {
    const title = isTest ? "Trade log" : "Signal history";
    const trades = [...(row.trades || [])];
    const open = row.openPosition;
    if (open) trades.push({ entrySignal:open.signalTime, entryTime:open.time, entryPrice:open.price, open:true });
    const items = (isTest ? trades : (row.series || []).filter(point => point.signal)).reverse();
    const label = isTest ? (row.trades?.length || 0) + " closed" + (open ? " · 1 open" : "") :
      items.length + (items.length === 1 ? " signal" : " signals");
    $(".rrLogCount").textContent = label;
    if (!items.length) {
      $(".rrLedger").innerHTML = '<p>' + (isTest ? "No positions opened in this period." :
        row.series?.length ? "No signals in this period." : "Signal history is unavailable for this run.") + '</p>';
      return;
    }
    const perPage = 6;
    const columns = isTest ? ["Entry fill", "Exit fill / mark", "Net return"] : ["Date", "Signal at close", "Close"];
    const tableRows = items.slice(page * perPage, (page + 1) * perPage).map(item => {
      if (!isTest) return '<tr><td>' + dateButton(item.time) + '</td><td><div class="' + signalTone(item.signal) + '">' +
        (item.signal === "entry" ? "Entry signal" : "Exit signal") + '</div><small>' + esc(signalReading(item)) + '</small></td><td>' +
        esc(formatter(item.close)) + '</td></tr>';
      const mark = item.open ? row.openPositionMark : null;
      const exit = item.open ? (mark ? tradeCell(mark.time, mark.close, null, null, "Last close · ") : "<td>Open</td>") :
        tradeCell(item.exitTime, item.exitPrice, item.exitSignal, "exit");
      const result = item.open ? mark?.returnPct : item.returnPct;
      return "<tr>" + tradeCell(item.entryTime, item.entryPrice, item.entrySignal, "entry") + exit +
        '<td class="rrTradeReturn ' + tone(result) + '">' + esc(pct(result)) +
        (item.open ? '<small>' + (mark ? "Unrealized" : "Open") + '</small>' : '') + '</td></tr>';
    });
    let content = '<div class="rrTableScroll" tabindex="0" role="region" aria-label="' + title +
      '"><table><thead><tr>' + columns.map(c => '<th scope="col">' + c + '</th>').join("") +
      '</tr></thead><tbody>' + tableRows.join("") + '</tbody></table></div>';
    if (items.length > perPage) content += '<div class="rrPages"><button type="button" data-page="-1"' + (page === 0 ? ' disabled' : '') +
      '>Previous</button><span>' + (page * perPage + 1) + '–' + Math.min((page + 1) * perPage,items.length) + ' of ' + items.length +
      '</span><button type="button" data-page="1"' + ((page+1)*perPage >= items.length ? ' disabled' : '') + '>Next</button></div>';
    $(".rrLedger").innerHTML = content;
  }

  function focusCandle(symbol, time) {
    const next = run.rows.find(item => item.symbol === symbol);
    const i = next?.series?.findIndex(bar => bar.time === time) ?? -1;
    if (i < 0) return false;
    const changingMarket = next !== row;
    row = next;
    selectedTime = time;
    view = "price";
    if (changingMarket) { page = 0; draw(); }
    else mountPlot();
    const end = Math.min(i + 14, row.series.length - 1);
    chart.setViewport({ to:row.series[end].time, bars:32, follow:false });
    inspectCandle(row.series, time, { context:row.candleContext, pinned:true });
    $(".rrPlot").scrollIntoView({block:"nearest"});
    return true;
  }

  function clearCandleFocus() {
    selectedTime = null;
    if (view === "live") live?.clearSelection();
    else {
      chart?.clearSelection();
      chart?.invalidate();
    }
    inspectCandle(row.series || []);
  }

  function onClick({ target }) {
    const button = target.closest("button");
    if (!button || !host.contains(button)) return;
    if (button.dataset.row !== undefined) {
      row = run.rows[Number(button.dataset.row)]; page = 0; selectedTime = null; draw(); return;
    }
    if (button.dataset.view && button.dataset.view !== view) { view = button.dataset.view; mountPlot(); return; }
    if (button.dataset.page) { page += Number(button.dataset.page); renderLedger(); return; }
    if (button.dataset.event) {
      if (focusCandle(row.symbol, Number(button.dataset.event))) $(".rrPlot canvas")?.focus({ preventScroll:true });
      return;
    }
    if (button.dataset.action === "clear") clearCandleFocus();
    if (button.dataset.action === "fit") chart?.setViewport({bars:row.series.length,follow:true});
    if (button.dataset.action === "rerun") onRerun?.();
    if (button.dataset.action === "save" && onSave?.() !== false) {
      saved = true;
      button.innerHTML = icon("check") + "<span>Saved</span>";
      button.disabled = true;
    }
  }
  const observer = new MutationObserver(() => {
    palette = colors(host);
    chart?.setOptions({theme:palette});
    live?.setTheme(palette);
  });
  observer.observe(document.documentElement, {attributes:true, attributeFilter:["data-theme"]});
  host.addEventListener("click", onClick);
  draw();
  return { focusCandle, destroy() {
    disposePlot(); observer.disconnect(); host.removeEventListener("click", onClick);
    host.replaceChildren(); host.classList.remove("runReport");
  } };
}
