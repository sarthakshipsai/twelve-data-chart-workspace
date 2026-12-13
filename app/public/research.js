import { comparisonCards } from "./compare-panel.js";
import { intervalLabel, intervals, zones } from "./chart-tools.js";
import {
  readChart,
  readSavedReading,
  evidenceForReading,
  isEvidenceQuestion,
  isCandleReading,
  requestedPatternName,
  rangeScanRequest,
  rangeScanAnswer,
} from "./analyst-readings.js";
import { analystTimeframe as timeframe, chartQuestionIntent, patternScanDates, timeframeMinutes } from "./chart-intent.js";
import { api, esc, icon, isGreeting, marketDataMessage } from "./shared.js";
import { candlesThrough, dateCandle, requestedDate } from "./analyst-annotations.js";
import { volumeComparison } from "./volume-comparison.js";
import { localStudyRequests, parseStudyCommand, runStudyCommand } from "./study-command.js";
import { parseStudy, studies, studyLabel } from "./studies.js";
import { candleContextBars } from "./candle-shape.js";
import { chartMarketRequest } from "./analyst-market.js";
import { analystSnapshotLink, maxAnalystTurns, openAnalystThreads } from "./analyst-thread.js";

const rangeQuestion = "How did price move?";
const candleFields = ["time", "open", "high", "low", "close", "complete", "volume"];
const archiveMarkets = new Set(["BTC/USD", "EUR/USD"]);

function archiveScanTarget(question, active, scan) {
  if (scan?.intervals.length !== 1 || scan.intervals[0] !== 1440) return null;
  const target = chartMarketRequest(question, { id: active.symbol });
  if (target?.venue || target?.message) return null;
  const market = target?.ticker || active.symbol;
  if (!archiveMarkets.has(market)) return null;
  const dates = patternScanDates(question, "UTC", undefined, true);
  return dates?.start != null && dates.cutoff < Math.floor(Date.now() / 1000) ? market : null;
}
const actions = {
  indicators: "Choose an indicator",
  measure: "Use chart ruler",
  pick: "Choose candle on chart",
  range: "Read the price range",
};

function starterForView(rows, anchorTime) {
  if (anchorTime != null) return "Read this candle’s prices";
  if (rows.some(({ complete, volume }) => complete && Number.isFinite(volume) && volume >= 0))
    return "Show the highest-volume candle";
  return "Mark the visible high and low";
}

function asksToShare(text) {
  const request = text
    .replace(/^(?:can|could|would) you\s+/i, "")
    .replace(/^please\s+|[.!?]+$/gi, "")
    .replace(/\s+please$/i, "");
  if (/^(?:share|get|copy|give me|send me) (?:a |the )?link$/i.test(request)) return true;
  const verb = /^(?:share (?:a link (?:to|for) )?|(?:(?:copy|get|show me|give me|send me) )?(?:a |the )?link (?:to|for) )/i;
  return verb.test(request) && /^(?:(?:this|that|the|my) )?(?:current )?(?:chart|reading|view|analysis|comparison)$/i.test(request.replace(verb, ""));
}

const drawingRequest = /\b(?:mark|draw|plot|highlight|annotate)\b(?:(?!\b(?:mark|draw|plot|highlight|annotate)\b)[^.!?]){0,75}\b(?:range|high and low|low and high|support|resistance|breakout|failed break|channel|triangle)\b/i;
const chartScanPrompt = "Scan the last 48 closed candles for the latest break of the prior 20 candles’ high or low. Mark both edges and the break. Give the Dubai time, level and distance in pips. Did it wick through or close beyond? Did the next two closes hold or return inside? Compare with the last 1h close vs EMA20 as of the break close. Lead with a verdict. If no break qualifies, show the current range.";
const hourScanPrompt = chartScanPrompt.replace("last 1h close", "last 4h close");

function applyRequestedStudies(text, context) {
  if (!context || /\b(?:remove|what (?:if|happens if|would happen if)|how (?:does|is|do you calculate)|what is an?)\b/i.test(text)) return {};
  const requests = localStudyRequests(text);
  if (!requests.length) return {};
  const notes = requests.flatMap(({ error }) => error ? [error] : []);
  const valid = requests.filter(({ error }) => !error);
  const ready = context.isCurrent();
  const changed = [];
  for (const { kind, period, id: specified } of ready ? valid : []) {
    const existing = [...context.overlays].find((id) => parseStudy(id).kind === kind);
    const id = specified || (period == null && existing ? existing : studies[kind].defaultId ?? kind + (period ?? studies[kind].period));
    if (id === existing) continue;
    context.applyLocal(kind, id);
    changed.push(id);
  }
  return { notes, valid, changed };
}

function plusStudyReadings(answer, text, active, applied) {
  if (!applied.valid?.length || !drawingRequest.test(text) || !answer.annotation) return answer;
  const studyText = applied.valid.map(({ kind, period }) => studies[kind].name + (period ? " " + period : "")).join(", ");
  const indicators = readChart(studyText, active);
  const facts = indicators.evidence?.facts.map(([label, value]) => [label, value.split(" · ")[0]]) || [];
  return { ...answer, facts: [...(answer.facts || []), ...facts],
    note: [answer.note, indicators.note || (!facts.length ? indicators.body : null)].filter(Boolean).join(" ") };
}

function typedComparison(question, { interval, daily }) {
  if (!/\bcompar(?:e|ing|ison)\b/i.test(question)) return null;
  const times = [...question.matchAll(timeframe)];
  if (!times.length) return null;
  const directlyNamed = /\bcompare(?:\s+(?:the|with|against|to))?\s*$/i.test(question.slice(0, times[0].index));
  if (times.length < 2 && !directlyNamed && !/\b(?:timeframes?|intervals?|this chart|current chart)\b/i.test(question)) return null;
  const picked = times.map(timeframeMinutes);
  const extra = [...new Set(picked.filter((minutes) => minutes !== interval))];
  if (!extra.length || extra.length > 2 || extra.some((minutes) => !Object.hasOwn(intervals, minutes) || (daily && minutes < 1440)))
    return { message: daily ? "Choose one or two other timeframes, such as daily, weekly or monthly." :
      "Choose one or two other timeframes, such as 15m, 1h, 4h or daily." };
  return { extra };
}

function asksForProviderReading(question) {
  return /\b(?:get|fetch|retrieve|look up|check|read|show|find)\b/i.test(question) &&
    /\b(?:from|via|using)\s+(?:the\s+)?(?:Twelve Data|provider)\b/i.test(question);
}

function needsChartReasoning(question, reading) {
  if (reading.annotation === "candle" && isCandleReading(question)) return false;
  if (asksForProviderReading(question)) return true;
  if (reading.action === "suggestions") return true;
  if (reading.action) return false;
  if (/^(?:please\s+)?(?:show|mark|draw|plot|find|read)\b/i.test(question)) return false;
  if (/\b(?:why|explain|interpret|assess|evaluate|infer|characteri[sz]e|imply|implications?|stands? out|suggests?|make of|what can you tell|shaping|drivers?)\b/i.test(question)) return true;
  // The range reader also matches general words like “price” and “trend”.
  // Preserve direct range measurements and send broader requests for analysis.
  const asksForRange = /\b(?:price range|price change|high and low|low and high|how (?:far )?did .{0,24}\bmove|what happened)[?.!\s]*$/i;
  return reading.annotation === "range" && !asksForRange.test(question);
}

function factsMarkup(items) {
  if (!items.length) return "";
  return '<dl class="answerFacts">' + items.map(([key, value]) =>
    "<div><dt>" + esc(key) + "</dt><dd>" + esc(value) + "</dd></div>",
  ).join("") + "</dl>";
}

function sequenceMarkup(steps) {
  if (!steps?.length) return "";
  return '<ol class="answerSequence" role="list" aria-label="Price sequence">' + steps.map(({ label, value, time, detail }) =>
    '<li><div class="sequencePrice"><span>' + esc(label) + "</span><strong>" + esc(value) + "</strong></div>" +
    '<div class="sequenceTiming">' +
    (time ? '<time datetime="' + esc(time.value) + '">' + esc(time.label) + "</time>" : "") +
    (detail ? "<span>" + esc(detail) + "</span>" : "") + "</div></li>",
  ).join("") + "</ol>";
}

function answerCopy({ title, body, summary, modelReply, note }, heading) {
  const text = summary || body;
  return (title ? `<${heading}>${esc(title)}</${heading}>` : "") +
    (text ? (modelReply ? '<p class="modelReply">' : "<p>") + esc(text) + "</p>" : "") +
    (note ? '<small class="readingNote">' + esc(note) + "</small>" : "");
}

function answerMarkup(answer) {
  const { facts = [], steps, volumeEvidence, volumeCutoff, readingMeta, action, comparison, timezone, sharedChart } = answer;
  const copy = { ...answer, summary: steps?.length ? undefined : answer.summary, note: undefined };
  return '<div class="answerReading">' + answerCopy(copy, "h3") + factsMarkup(facts) +
    (readingMeta ? '<small class="readingMeta">' + esc(readingMeta) + "</small>" : "") +
    sequenceMarkup(steps) + volumeComparison(volumeEvidence, volumeCutoff) +
    (answer.note ? '<small class="readingNote">' + esc(answer.note) + "</small>" : "") +
    (comparison ? '<div class="analystComparison">' + comparisonCards(comparison, timezone) + "</div>" : "") +
    (actions[action] ? '<button type="button" class="answerAction" data-action="' + action + '">' +
      actions[action] + icon("chev") + "</button>" : "") +
    (sharedChart ? '<a class="answerShare" target="_blank" rel="noopener" href="' +
      esc(sharedChart) + '">Open chart view ↗</a>' : "") +
    '<div class="answerTools"></div></div>';
}

function patternScanAnswer(report, active, question, dates) {
  const rows = Array.isArray(report.results) ? report.results : [];
  const byInterval = rows.filter((row) => Object.hasOwn(intervals, row.interval));
  const examined = byInterval.filter((row) => row.status === "ok");
  const label = (match) => match.kind === "candlestick" || /^possible\b/i.test(match.name) ? match.name : "Possible " + match.name;
  const dated = (time, minutes) => minutes >= 1440 ? new Date(time * 1000).toISOString().slice(0, 10) : active.instant(time);
  const choose = (row) => /\b(?:latest|most recent|newest)\b/i.test(question)
    ? row.recent || row.latest || row.strongest : row.strongest || row.recent || row.latest;
  const matches = byInterval.flatMap((row) => {
    const match = choose(row);
    return row.status === "ok" && match?.name && Number.isSafeInteger(match.to) ? [{ interval: row.interval, match }] : [];
  });
  const noun = byInterval.length === 1 ? "interval" : "intervals";
  const named = report.requestedPattern;
  const title = matches.length === 1 && byInterval.length === 1 ? label(matches[0].match)
    : matches.length ? matches.length + " " + (matches.length === 1 ? "interval has" : "intervals have") + " a matching pattern"
      : examined.length ? (named ? "No " + named + " match" : "No supported pattern found") : "Pattern scan unavailable";
  const facts = byInterval.map((row) => {
    const context = intervalLabel(row.interval);
    if (row.status !== "ok") return [context, row.status === "skipped" ? "Skipped after the provider limit"
      : /no archived history covers/i.test(row.message || "") ? "Outside the archive. Connect the market for provider history."
        : marketDataMessage(row.message, "History unavailable")];
    const match = choose(row);
    const sample = Number.isSafeInteger(row.examined) ? row.examined + " closed candles checked" : "Closed candles checked";
    const source = row.historySource?.kind === "archive" ? " · Archived market history" : "";
    return [context, (match?.name && Number.isSafeInteger(match.to) ? label(match) + " · " + dated(match.to, row.interval) + " · " + sample : "No match · " + sample) + source];
  });
  const note = [matches.length === 1 && byInterval.length === 1 ? matches[0].match.meaning : report.scope,
    dates?.start != null && "Scans check up to " + report.lookback + " closed candles per interval in the date window."].filter(Boolean).join(" ");
  const dateScope = dates ? " " + (dates.before ? "Before " : dates.through ? "As of " : "Date scope ") + dates.label + "." : "";
  const cutoff = Number.isSafeInteger(report.cutoff) ? " Through " + active.instant(report.cutoff) + (active.zone ? " · " + active.zone : "") + "." : "";
  return {
    title, body: "Checked " + examined.length + " of " + byInterval.length + " " + noun + " for " + active.symbol + " using closed candles." + dateScope + cutoff,
    facts, note, matches,
    evidence: { title: "What the pattern scan checked", body: report.scope, facts },
  };
}

export function mountAnalyst(
  host,
  { getScope, getStudyContext, navigateInstrument, onNavigate, onFormation, onRange, onCallout, onDrawingChange, onNote, onTool, onViewChart, onPickCandle, onClearCandle, close },
) {
  host.innerHTML = `<button id="closeAnalyst" class="iconButton" aria-label="Close chart panel" hidden>${icon("close")}</button>
    <div class="analystContext"><div><b id="analysisSymbol"></b><small id="analysisWindow">Waiting for candles</small></div><div class="analysisContextActions"><button type="button" id="refreshAnalysis" title="Use the visible chart for your next question" hidden>Use current chart</button></div></div>
    <p id="analysisNavigation" class="readingNote" role="status" hidden></p><div class="analystBody">
      <section id="readPage">
        <ul class="analystStarters" id="analysisStart" role="list" aria-label="Suggested chart questions" hidden>
          <li><button id="contextPrompt" type="button"></button></li>
          <li><button type="button" data-prompt="ema">Plot EMA20 and mark the range</button></li>
          <li><button type="button" data-prompt="rsi">Add RSI 14 and mark support and resistance</button></li>
          <li id="scanStarter"><button type="button" data-prompt="scan">Check a range break against an hourly EMA</button></li>
        </ul>
        <div id="answers" role="log" aria-label="Chart conversation" aria-live="polite" aria-relevant="additions text"></div>
      </section>
    </div>
    <form id="askForm"><div class="analysisInput"><textarea id="question" rows="2" maxlength="8000" aria-label="Ask about this chart" placeholder="Ask Twelve Analyst about this market…"></textarea>
    <div class="composerActions"><div class="composerCandle"><button type="button" id="pickAnalysisCandle">${icon("candles")}<span id="analysisAnchor" aria-live="polite">Choose candle</span></button><button type="button" id="clearAnalysisCandle" aria-label="Clear selected candle" title="Clear selected candle" hidden>${icon("close")}</button></div><button type="button" id="addAnalysisNote" aria-label="Add a note" hidden>Add note</button><button id="sendQuestion" class="primary" type="submit" aria-label="Send question" title="Send question" hidden>${icon("send")}</button></div></div></form>`;
  const $ = (id) => host.querySelector("#" + id);
  const thread = $("answers"),
    body = host.querySelector(".analystBody");
  const send = $("sendQuestion");
  const contextPrompt = $("contextPrompt");
  const answerDrawings = new WeakMap();
  let loadingTarget = false;
  const storedTurns = new WeakMap();
  const view = host.ownerDocument.defaultView;
  let storage;
  try { storage = view.localStorage; } catch {}
  const store = openAnalystThreads(storage);
  let activeThread, restoredReading, pendingTurn;
  let scope = null,
    saved = null,
    anchorTime = null;
  let answering = false,
    hasRows = false;
  let latestContext = "",
    previousReading = null,
    modelController = null,
    studyRun = null,
    conversation = [];
  view.addEventListener("pagehide", store.flush);

  function getActive(forAnswer, options) {
    const active = getScope(forAnswer, anchorTime, options);
    active.anchorTime = anchorTime;
    return active;
  }

  function composerState() {
    const draft = $("question").value.trim();
    const hasDraft = Boolean(draft);
    const busy = answering || loadingTarget;
    send.hidden = !hasDraft && !busy;
    let allowArchive = false;
    if (hasDraft && !hasRows) {
      const active = getActive(false);
      const intent = chartQuestionIntent(draft, { namedPattern: requestedPatternName(draft), currentInterval: active.interval, daily: active.daily });
      allowArchive = Boolean(archiveScanTarget(draft, active, intent.scan));
    }
    send.disabled = busy || !hasDraft || (!hasRows && !allowArchive && !isGreeting(draft));
    $("analysisStart").hidden = !hasRows || answering || thread.childElementCount > 0;
    $("addAnalysisNote").hidden = anchorTime == null || !hasRows || answering || hasDraft;
    $("question").setAttribute("aria-busy", String(busy));
  }

  function context(active) {
    const { symbol, interval, rangeLabel, timezone } = active;
    const rows = candlesThrough(active.rows, anchorTime);
    const anchored = anchorTime != null;
    hasRows = rows.length > 0;
    $("analysisSymbol").textContent = symbol + " · " + intervalLabel(interval);
    $("analysisSymbol").title = $("analysisSymbol").textContent;
    const windowLabel = $("analysisWindow");
    windowLabel.hidden = hasRows && (!scope || anchored);
    if (!windowLabel.hidden) windowLabel.textContent = hasRows
      ? "Pinned · " + rangeLabel(rows[0].time, rows.at(-1).time)
      : anchored ? "Selected candle outside view" : "Waiting for candles";
    const anchorStatus = anchored
      ? hasRows
        ? active.stamp(anchorTime) + (interval < 1440 ? " · " + (zones[timezone] || timezone) : "")
        : "Select a visible candle"
      : "Choose candle";
    if ($("analysisAnchor").textContent !== anchorStatus)
      $("analysisAnchor").textContent = anchorStatus;
    $("pickAnalysisCandle").setAttribute("aria-label", anchored ? "Change selected candle" : "Choose candle on chart");
    $("pickAnalysisCandle").title = anchored ? anchorStatus : "Choose candle on chart";
    $("clearAnalysisCandle").hidden = !anchored;
    const starter = starterForView(rows, anchorTime);
    if (contextPrompt.textContent !== starter) contextPrompt.textContent = starter;
    $("scanStarter").hidden = interval >= 1440;
    $("scanStarter").firstElementChild.textContent = "Check a range break against the " + (interval === 60 ? "4h" : "1h") + " EMA20";
    composerState();
  }

  function chartLink(active, snapshot) {
    if (!snapshot) return;
    const params = new URLSearchParams({ snapshot: snapshot.id });
    if (active.anchorTime != null && snapshot.chart.candles.at(-1)?.time === active.anchorTime)
      params.set("anchor", active.anchorTime);
    if (active.annotation) params.set("reading", active.annotation);
    if (active.annotationDate) params.set("date", active.annotationDate);
    if (active.annotationScan) params.set("scan", active.annotationScan);
    if (active.annotation === "note" && active.annotationNote) params.set("note", active.annotationNote);
    return analystSnapshotLink("/?" + params);
  }
  function shareAnswer(active, snapshot) {
    const sharedChart = chartLink(active, snapshot);
    if (!sharedChart) return { body: "I couldn’t create a link for this view. Choose Use current chart and try again." };
    return {
      body: "Here’s a link to reopen this view in this workspace.",
      sharedChart,
    };
  }
  function hasDrawing(drawing) {
    return Boolean(drawing?.pattern?.boundaries || drawing?.levels?.length || drawing?.callout);
  }
  function showDrawing(drawing, selectedButton = null) {
    onFormation(drawing?.pattern || null);
    onRange(drawing?.levels || null);
    onCallout?.(drawing?.callout || null);
    onDrawingChange?.(hasDrawing(drawing), drawing);
    for (const button of thread.querySelectorAll("[data-show-drawing]")) {
      const displayed = button === selectedButton;
      button.toggleAttribute("data-view-chart", displayed);
      button.textContent = displayed ? "View on chart" : "Show on chart";
    }
  }
  function applyDrawing(answer, date, selectedButton) {
    scope.annotation = answer?.annotation ?? null;
    scope.annotationDate = scope.annotation && scope.annotation !== "note" ? date : null;
    scope.annotationNote = scope.annotation === "note" ? answer.noteText : null;
    scope.annotationScan = answer?.annotationScan;
    showDrawing(answer, selectedButton);
  }
  function rememberReading(turn, answer, date, originalChart) {
    previousReading = answer;
    let draw;
    if (hasDrawing(answer)) {
      draw = document.createElement("button");
      draw.type = "button";
      draw.className = "answerAction";
      draw.dataset.showDrawing = "";
      draw.textContent = "Show on chart";
      answerDrawings.set(draw, { answer, date, scope, originalChart });
      turn.querySelector(".answerTools").append(draw);
    }
    applyDrawing(answer, date, draw);
  }
  function restoreReading({ reading, date, note, scan, anchor = null, snapshot }) {
    if (!reading && !snapshot?.chart?.comparison) return selectCandle(anchor);
    const candles = snapshot?.chart?.candles;
    if (!snapshot?.id || !candles?.length || (anchor != null && candles.at(-1).time !== anchor))
      return false;
    const active = {
      ...getScope(true, anchor),
      rows: candles,
      anchorTime: anchor,
      comparison: snapshot.chart.comparison,
      measurement: snapshot.chart.measurement,
    };
    const answer = reading ? readSavedReading(reading, active, { date, note, scan }) : comparisonAnswer(active);
    if (!answer) return selectCandle(anchor);
    rebindChart({ symbol:active.symbol });
    anchorTime = anchor;
    scope = active;
    saved = Promise.resolve(snapshot);
    context(active);
    $("refreshAnalysis").hidden = false;
    const originalChart = chartLink({ ...active, annotation:reading, annotationDate:date,
      annotationNote:note, annotationScan:scan }, snapshot);
    let turn = originalChart && [...thread.children].findLast(node => storedTurns.get(node)?.originalChart === originalChart);
    if (turn) turn.querySelector(".answerTools a.answerShare")?.remove();
    else {
      turn = document.createElement("article");
      restoredReading = turn;
      turn.innerHTML = answerMarkup(answer);
      thread.append(turn);
    }
    composerState();
    rememberReading(turn, answer, date, originalChart);
    return true;
  }
  function pin(options) {
    if (options?.fresh) rebindChart({clearAnchor:false});
    if (scope) return scope;
    const active = getActive(true, options);
    if (!candlesThrough(active.rows, anchorTime).length) return null;
    scope = active;
    $("refreshAnalysis").hidden = false;
    saved = captureChart(active);
    context(active);
    return active;
  }
  async function captureChart(active) {
    try {
      const snapshot = await active.capture();
      const rows = candlesThrough(active.rows, active.anchorTime);
      const captured = snapshot.chart.candles;
      const same = captured.length === rows.length && captured.every((row, i) =>
        candleFields.every((field) => (row[field] ?? null) === (rows[i][field] ?? null)),
      );
      if (!same) return null;
      active.comparison = snapshot.chart.comparison;
      return snapshot;
    } catch {
      return null;
    }
  }
  function comparisonAnswer(active) {
    const answer = readChart("Compare timeframes", active);
    if (!active.comparison) return { body: "Name a timeframe to compare, such as “Compare this chart with 1h.”" };
    return { ...answer, comparison: active.comparison, timezone: active.timezone };
  }

  async function compareTimeframes(active, base, request) {
    if (request.message) return { body: request.message };
    if (!base) return { body: "I couldn’t compare this view. Choose Use current chart and try again." };
    try {
      const snap = await api(
        "/api/v1/compare?" +
          new URLSearchParams({
            snapshot: base.id,
            intervals: request.extra.join(","),
          }),
        {},
      );
      if (scope !== active) return;
      active.comparison = snap.chart.comparison;
      saved = Promise.resolve(snap);
      return comparisonAnswer(active);
    } catch (error) {
      return { body: marketDataMessage(error, "The comparison is unavailable. Try again in a moment.") };
    }
  }

  async function compareRangeBreak(active, base, scan, answer) {
    const { compareAt } = answer;
    if (!compareAt) return answer;
    const { cutoff, interval, id } = compareAt;
    if (active.comparison?.study?.id === id && active.comparison.study.cutoff === cutoff &&
        active.comparison.study.intervalMinutes === interval) return rangeScanAnswer(active, scan, active.comparison.study);
    const unavailable = (error) => rangeScanAnswer(active, scan, { id, intervalMinutes: interval, cutoff, error });
    if (!base || active.frozen) return unavailable("No matching comparison was captured for this view");
    if (interval === active.interval) return unavailable("Choose a timeframe different from the scan timeframe");
    try {
      const snap = await api("/api/v1/compare?" + new URLSearchParams({
        snapshot: base.id, intervals: interval, cutoff, indicator: id,
      }), {});
      if (scope !== active) return answer;
      active.comparison = snap.chart.comparison;
      saved = Promise.resolve(snap);
      return rangeScanAnswer(active, scan, active.comparison?.study);
    } catch (error) {
      return unavailable(marketDataMessage(error, "History unavailable at the comparison cutoff"));
    }
  }

  async function askChart(question, snapshot, anchor, historical) {
    if (!snapshot) return {
      body: "I couldn’t read this view. Choose Use current chart and try again.",
    };
    modelController = new AbortController();
    try {
      const response = await fetch("/api/v1/research/chart", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, snapshotId: snapshot.id, anchor, conversation, historical: Boolean(historical) }),
        signal: modelController.signal,
      });
      const result = await response.json();
      if (!response.ok || typeof result.text !== "string" || !result.text.trim())
        return { body: marketDataMessage(result.error, "A reply is unavailable right now. Try again in a moment.") };
      const structured = typeof result.body === "string" && result.body.trim().length > 0;
      const facts = Array.isArray(result.facts) ? result.facts.filter(pair => Array.isArray(pair) &&
        pair.length === 2 && pair.every(value => typeof value === "string" && value.trim())).slice(0, 4) : [];
      return {
        title: structured && typeof result.title === "string" ? result.title : "",
        body: structured ? result.body : result.text.trim(),
        facts,
        note: structured && typeof result.note === "string" ? result.note : "",
        modelReply: true,
      };
    } catch {
      return { body: "A reply is unavailable right now. Try again in a moment." };
    }
  }

  function answerText(answer) {
    const facts = answer.facts?.map(([label, value]) => label + " · " + value).join("\n");
    const steps = answer.steps?.map(({ label, value, time }) => label + " · " + value + (time ? " · " + time.label : "")).join("\n");
    return [answer.title, answer.summary || answer.body, facts, steps, answer.note].filter(Boolean).join("\n").slice(0, 1600);
  }

  function refreshConversation() {
    conversation = (activeThread?.turns || []).slice(-3).flatMap(({ question, answer }) => [
      { role:"user", text:question }, { role:"assistant", text:answerText(answer) },
    ]);
  }

  function commitTurn(turn, answer, { reading = false, originalChart, active } = {}) {
    const content = turn.querySelector(".answerPending, .answerReading");
    if (!content) return;
    content.outerHTML = answerMarkup(answer);
    if (pendingTurn === turn) pendingTurn = null;
    const record = store.turn(activeThread, { question:turn.querySelector(".askedQuestion").textContent,
      answer, reading, originalChart, scope:active ? intervalLabel(active.interval) : undefined }, storedTurns.get(turn));
    if (record) storedTurns.set(turn, record);
    refreshConversation();
    return turn;
  }

  function addTurn(text, status) {
    const turn = document.createElement("article");
    turn.innerHTML = '<p class="askedQuestion"></p><div class="answerPending pendingFeedback" role="status"></div>';
    turn.querySelector("p").textContent = text;
    turn.querySelector(".answerPending").textContent = status;
    thread.append(turn);
    if (thread.childElementCount > maxAnalystTurns) thread.firstElementChild.remove();
    body.scrollTop = body.scrollHeight;
    return turn;
  }

  function reflectStudies() {
    rebindChart({ clearAnchor: false, resetDrawing: false });
  }

  async function respondToStudy(text, command) {
    const current = {};
    studyRun = current;
    const turn = addTurn(text, "Reading chart indicators…");
    pendingTurn = turn;
    answering = true;
    composerState();
    const studyContext = getStudyContext();
    let answer;
    try {
      answer = await runStudyCommand(command, studyContext);
      if (answer?.confirm && studyRun === current) {
        turn.querySelector(".answerPending").textContent = "Loading the requested indicator…";
        answer = await answer.confirm();
      }
    }
    catch { answer = { body: "I couldn’t read the chart indicators. Try again in a moment." }; }
    if (studyRun !== current) return true;
    studyRun = null;
    answering = false;
    if (!answer) { pendingTurn = null; turn.remove(); return false; }
    let reading, active;
    if (answer.reading) {
      active = getActive(true, { refreshStudies: true });
      if (active.symbol === studyContext.symbol && active.interval === studyContext.interval) {
        const closed = active.rows.filter((row) => row.complete === true &&
          (active.anchorTime == null || row.time <= active.anchorTime));
        if (closed.length) {
          const last = closed.at(-1);
          reading = readChart(studyLabel(answer.reading), { ...active, rows: closed, anchorTime: last.time, remote: [] });
          answer = { ...answer, ...reading, body: answer.body + " " + reading.body };
        } else answer.note = "The reading will be available once this view has a closed candle.";
      }
    }
    commitTurn(turn, answer, { active, reading: Boolean(reading) });
    if (answer.changed) reflectStudies();
    if (reading) previousReading = reading;
    composerState();
    body.scrollTop = body.scrollHeight;
    return true;
  }

  function navigationStatus(text = "") {
    const status = $("analysisNavigation");
    status.hidden = !text;
    status.textContent = text;
  }

  async function prepareChart(text, intent) {
    if (!navigateInstrument && !onNavigate) return { ok: true };
    const current = getActive(false);
    loadingTarget = true;
    composerState();
    const target = intent.interval ? intervalLabel(intent.interval) : null;
    navigationStatus(target ? "Loading " + target + " candles…" : "Checking the requested market…");
    const controller = new AbortController();
    try {
      const market = await navigateInstrument?.(text, intent.interval, controller.signal);
      if (market) return { ...market, changed: market.ok === true };
      if (intent.interval != null && (getActive(false).symbol !== current.symbol || getActive(false).interval !== current.interval))
        return { ok: false, message: "The chart selection changed. Ask again on the current chart." };
      if (intent.interval != null && current.interval !== intent.interval) {
        const result = await onNavigate?.({ interval: intent.interval, signal: controller.signal });
        return result ? { ...result, changed: result.ok === true } : { ok: true };
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, message: marketDataMessage(error, "The requested chart could not load.") };
    } finally {
      controller.abort();
      loadingTarget = false;
      navigationStatus();
      composerState();
    }
  }

  function appendScanLinks(turn, active, matches) {
    const tools = turn.querySelector(".answerTools");
    if (!tools || !onNavigate) return;
    for (const { interval, match } of matches) {
      const action = document.createElement("button");
      action.type = "button";
      action.className = "answerAction";
      action.textContent = "View " + intervalLabel(interval) + " match";
      action.onclick = async () => {
        const current = getActive(false);
        if (answering || loadingTarget || current.symbol !== active.symbol) return;
        loadingTarget = true;
        composerState();
        navigationStatus("Opening the " + intervalLabel(interval) + " match…");
        try {
          const selected = await onNavigate({ interval, time: match.to, match });
          if (selected?.ok) {
            navigationStatus();
            onViewChart?.();
          } else navigationStatus(selected?.message || "The matching candle could not be opened.");
        } catch (error) {
          navigationStatus(marketDataMessage(error, "The matching candle could not be opened."));
        } finally {
          loadingTarget = false;
          composerState();
        }
      };
      tools.append(action);
    }
  }

  async function runPatternScan(text, request, name, archivedMarket) {
    const current = getActive(true);
    const visible = archivedMarket ? { ...current, symbol: archivedMarket, interval: 1440 } : current;
    const periodLabels = request.intervals.every((minutes) => minutes >= 1440);
    const zone = periodLabels ? (archivedMarket ? "UTC" : visible.exchangeTimeZone || "UTC") : visible.timezone;
    const dates = patternScanDates(text, zone, undefined, periodLabels);
    if (dates?.error) {
      const turn = addTurn(text, "");
      commitTurn(turn, { title: "Check the scan dates", body: dates.error }, { active: visible });
      composerState();
      return;
    }
    const historical = !archivedMarket && (visible.frozen || (!dates && (visible.anchorTime != null || (visible.following === false && !visible.atLatest))));
    const active = historical ? pin({ fresh: true, historyBars: candleContextBars + 1 }) : visible;
    if (!active) return;
    const prefix = request.intervals.length === 1 ? "Scanning " : "Scanning " + request.intervals.length + " timeframes · ";
    const turn = addTurn(text, prefix + request.intervals.map(intervalLabel).join(", ") + "…");
    pendingTurn = turn;
    answering = true;
    composerState();
    const controller = new AbortController();
    modelController = controller;
    try {
      const params = new URLSearchParams({ symbol: active.symbol, intervals: request.intervals.join(",") });
      const length = /\blast\s+(\d+)\s+(?:(?:closed|completed)\s+)?(?:candles?|bars?)\b/i.exec(text);
      if (length) params.set("lookback", length[1]);
      else if (dates?.start != null) params.set("lookback", "500");
      if (name) params.set("name", name);
      if (dates) {
        params.set("cutoff", dates.cutoff);
        if (dates.start != null) params.set("start", dates.start);
      }
      if (historical) {
        const snapshot = await saved;
        if (pendingTurn !== turn) return;
        if (!snapshot) {
          commitTurn(turn, { body: "The historical view could not be captured. Choose the candle again and retry." }, { active });
          return;
        }
        params.set("snapshot", snapshot.id);
      }
      const report = await api("/api/v1/pattern-scan?" + params, {}, controller.signal);
      if (pendingTurn !== turn) return;
      if (report.symbol !== active.symbol || !Array.isArray(report.results)) throw Error("Unexpected scan response.");
      const answer = patternScanAnswer(report, active, text, dates);
      const { matches, ...presentation } = answer;
      commitTurn(turn, presentation, { active, reading: true });
      previousReading = presentation;
      if (current.symbol === active.symbol) appendScanLinks(turn, active, matches);
      if (!request.broad && matches.length === 1 && current.symbol === active.symbol && /\b(?:mark|draw|plot|annotate)\b/i.test(text)) {
        const { interval, match } = matches[0];
        const marked = await onNavigate?.({ interval, time: match.to, match });
        if (marked && !marked.ok && turn.isConnected && getActive(false).symbol === active.symbol) {
          presentation.note = [presentation.note, marked.message].filter(Boolean).join(" ");
          commitTurn(turn, presentation, { active, reading: true });
          appendScanLinks(turn, active, matches);
        }
      }
    } catch (error) {
      if (pendingTurn === turn)
        commitTurn(turn, { title: "Pattern scan unavailable", body: marketDataMessage(error, "The closed-candle scan could not finish. Try again in a moment.") }, { active });
    } finally {
      if (modelController === controller) {
        modelController = null;
        answering = false;
        context(getActive(false));
        body.scrollTop += turn.getBoundingClientRect().top - body.getBoundingClientRect().top - 8;
      }
    }
  }

  async function respond(text) {
    if (!text || answering || loadingTarget) return;
    if (isGreeting(text)) {
      const turn = addTurn(text, "");
      commitTurn(turn, {
        body: "Hi! What would you like to look at on the chart?",
      });
      composerState();
      body.scrollTop = body.scrollHeight;
      return;
    }
    const share = asksToShare(text);
    const scan = !share && rangeScanRequest(text);
    const shortStudy = !scan && !share && getStudyContext && parseStudyCommand(text);
    if (shortStudy?.verb === "show" && await respondToStudy(text, shortStudy)) return;
    const isNote = /^(?:please\s+)?(?:label\b|annotate\b|write\b|(?:add|leave|make)\s+(?:a\s+)?note\b|mark\b.{0,35}?\bas\b)/iu.test(text);
    const preflight = !share && !isEvidenceQuestion(text) && !isNote && !scan?.error && getActive(false);
    const name = preflight && requestedPatternName(text);
    const intent = preflight && chartQuestionIntent(text, {
      allowPattern: !scan, namedPattern: name, currentInterval: preflight.interval, daily: preflight.daily,
    });
    const archivedMarket = intent && archiveScanTarget(text, preflight, intent.scan);
    if (archivedMarket) return runPatternScan(text, intent.scan, name, archivedMarket);
    let navigated = false;
    if (intent && !intent.comparison) {
      if (intent.invalid != null) {
        const turn = addTurn(text, "");
        commitTurn(turn, { title: "Choose a supported timeframe", body: "Try 1m, 5m, 15m, 30m, 45m, 1h, 2h, 4h, 8h, 1D, 1W or 1 month." });
        composerState();
        return;
      }
      const submittedTo = activeThread;
      const ready = await prepareChart(text, intent);
      if (!ready.ok) {
        if (submittedTo !== activeThread) return;
        const turn = addTurn(text, "");
        commitTurn(turn, { title: "Couldn’t switch the chart", body: ready.message });
        composerState();
        return;
      }
      navigated = Boolean(ready.changed);
    }
    const studiesRequested = localStudyRequests(text);
    const drawing = studiesRequested.length ? text.match(drawingRequest)?.[0] : null;
    const command = !drawing && studiesRequested.length <= 1 && !intent?.interval && shortStudy;
    if (command && await respondToStudy(text, command)) return;
    if (intent?.scan) return runPatternScan(text, intent.scan, name);
    const date = isNote || share ? null : requestedDate(text);
    let datedOutsideViewport = false;
    if (date) {
      const basis = scope || getActive(false);
      const dated = dateCandle(candlesThrough(basis.rows, anchorTime), { ...basis, date });
      if (dated && dated.time !== anchorTime) {
        const current = getScope(false, dated.time);
        if (current.rows.some((row) => row.time === dated.time)) selectCandle(dated.time);
        else datedOutsideViewport = true;
      }
    }
    const applied = !scan && !share && !isNote && !date && !isEvidenceQuestion(text) && !asksForProviderReading(text)
      ? applyRequestedStudies(text, getStudyContext?.()) : {};
    if (applied.changed?.length) reflectStudies();
    const active = pin({
      refreshStudies: Boolean(applied.changed?.length),
      fresh: navigated,
      historyBars: scan && !scan.error ? scan.scan + scan.lookback : isCandleReading(text) && anchorTime != null ? candleContextBars + 1 : 0,
    });
    if (!active) return;
    answering = true;
    context(active);
    const turn = addTurn(text, share ? "Preparing the link…" : "Reading chart data…");
    pendingTurn = turn;
    try {
      // A local reading remains available if the server can no longer save this revision.
      const snapshot = await saved;
      if (scope !== active) return;
      if (share) {
        commitTurn(turn, shareAnswer(active, snapshot), { active });
        return;
      }
      const asksForMethod = isEvidenceQuestion(text);
      const explainModelReply = asksForMethod && previousReading?.modelReply;
      const followup = asksForMethod && !explainModelReply;
      const requestedComparison = !scan && !isNote && !asksForMethod && !datedOutsideViewport ? typedComparison(text, active) : null;
      let answer = followup
        ? evidenceForReading(previousReading)
        : datedOutsideViewport
          ? { title: "Bring the requested date into view", body: "Pan the chart to " + date + " and select a candle to read it.", action: "pick" }
          : scan ? rangeScanAnswer(active, scan, active.comparison?.study)
          : onNote?.(text, active) ?? readChart(drawing || text, active);
      if (scan && !datedOutsideViewport) {
        if (answer.compareAt) turn.querySelector(".answerPending").textContent = "Checking the earlier timeframe close…";
        answer = await compareRangeBreak(active, snapshot, scan, answer);
        if (scope !== active) return;
      } else if (requestedComparison) {
        if (requestedComparison.extra?.length)
          turn.querySelector(".answerPending").textContent = "Loading " + requestedComparison.extra.map(intervalLabel).join(" and ") + " for comparison…";
        answer = await compareTimeframes(active, snapshot, requestedComparison);
        if (scope !== active) return;
      } else if (answer.action === "compare") {
        answer = comparisonAnswer(active);
      } else if (!applied.changed?.length && !drawingRequest.test(text) && !isNote && !followup && !datedOutsideViewport &&
        (explainModelReply || needsChartReasoning(text, answer))) {
        turn.querySelector(".answerPending").textContent = "Preparing the reply…";
        answer = await askChart(text, snapshot, active.anchorTime, active.frozen);
        if (scope !== active) return;
        if (navigated && !answer.modelReply && /^(?:please\s+)?(?:analy[sz]e|review|summarize|take a look at)\b/i.test(text))
          answer = readChart(rangeQuestion, active);
      }
      answer = plusStudyReadings(answer, text, active, applied);
      if (applied.notes?.length) answer.note = [answer.note, ...applied.notes].filter(Boolean).join(" ");
      const originalChart = hasDrawing(answer) ? chartLink({ ...active, annotation:answer.annotation,
        annotationDate:answer.annotation === "note" ? null : date, annotationNote:answer.noteText,
        annotationScan:answer.annotationScan }, await saved) : undefined;
      if (scope !== active) return;
      commitTurn(turn, answer, { active, reading:!followup, originalChart });
      if (!followup) rememberReading(turn, answer, date, originalChart);
    } catch {
      if (scope === active && turn.querySelector(".answerPending"))
        commitTurn(turn, { body:"Unable to read this view. Try using the current chart." }, { active });
    } finally {
      if (scope === active) {
        modelController = null;
        answering = false;
        context(active);
        // Keep the start of a long answer in view. Do not scroll the chart offscreen.
        const offset = turn.getBoundingClientRect().top - body.getBoundingClientRect().top;
        body.scrollTop += offset - 8;
      }
    }
  }
  $("askForm").onsubmit = (event) => {
    event.preventDefault();
    if (send.disabled) return;
    const text = $("question").value.trim();
    $("question").value = "";
    store.draft(activeThread, "");
    void respond(text);
  };
  $("question").oninput = () => {
    store.draft(activeThread, $("question").value);
    composerState();
  };
  function fillPrompt(text) {
    const input = $("question");
    input.value = text;
    store.draft(activeThread, text);
    input.focus({ preventScroll: true });
    input.setSelectionRange(text.length, text.length);
    composerState();
  }
  $("analysisStart").onclick = (event) => {
    const starter = event.target.closest("button");
    if (!starter || answering) return;
    const active = getActive(false);
    const prompts = {
      ema: "Plot EMA20 and mark the visible high and low.",
      rsi: "Add RSI 14 and mark support and resistance.",
      scan: active.interval === 60 ? hourScanPrompt : chartScanPrompt,
    };
    fillPrompt(prompts[starter.dataset.prompt] || starter.textContent);
  };
  $("addAnalysisNote").onclick = () => {
    const input = $("question");
    if (input.value.trim()) return;
    input.value = 'Label this candle “…”';
    store.draft(activeThread, input.value);
    const placeholder = input.value.indexOf("…");
    input.focus();
    input.setSelectionRange(placeholder, placeholder + 1);
    composerState();
  };
  $("question").onkeydown = (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      $("askForm").requestSubmit();
    }
  };
  $("readPage").onclick = (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const prior = answerDrawings.get(button);
    if (prior) {
      if (button.hasAttribute("data-view-chart")) {
        onViewChart?.();
        return;
      }
      if (prior.scope !== scope) {
        if (prior.originalChart) view.open(prior.originalChart, "_blank", "noopener");
        else {
          const unavailable = document.createElement("small");
          unavailable.className = "readingNote";
          unavailable.textContent = "The original chart capture is unavailable.";
          button.replaceWith(unavailable);
        }
        return;
      }
      applyDrawing(prior.answer, prior.date, button);
      onViewChart?.();
      return;
    }
    switch (button.dataset.action) {
      case "range":
        fillPrompt(rangeQuestion);
        break;
      case "measure":
      case "indicators":
        rebindChart({clearAnchor:false});
        onTool(button.dataset.action);
        break;
      case "pick":
        onPickCandle();
        break;
    }
  };
  $("closeAnalyst").onclick = close;
  function refreshContext() {
    if (scope || host.hidden) return;
    const active = getActive(false);
    if (active.symbol !== activeThread?.symbol) {
      rebindChart({symbol:active.symbol});
      return;
    }
    const key = [
      active.symbol,
      active.interval,
      active.timezone,
      active.rows.length,
      active.rows[0]?.time,
      active.rows.at(-1)?.time,
      active.comparison?.cutoff,
      active.anchorTime,
      starterForView(active.rows, anchorTime),
    ].join("|");
    if (key !== latestContext) {
      latestContext = key;
      context(active);
    }
  }

  function restoreThread(symbol) {
    store.flush();
    activeThread = store.open(symbol);
    previousReading = activeThread?.turns.findLast(turn => turn.reading)?.answer || null;
    refreshConversation();
    thread.replaceChildren();
    for (const entry of activeThread?.turns || []) {
      const turn = document.createElement("article");
      turn.innerHTML = '<p class="askedQuestion"></p>' + answerMarkup(entry.answer);
      turn.querySelector(".askedQuestion").textContent = entry.question;
      if (entry.originalChart) {
        const link = document.createElement("a");
        link.className = "answerShare";
        link.href = entry.originalChart;
        link.target = "_blank";
        link.rel = "noopener";
        link.textContent = "Open original chart ↗";
        turn.querySelector(".answerTools").append(link);
      }
      storedTurns.set(turn, entry);
      thread.append(turn);
    }
    $("question").value = activeThread?.draft || "";
    body.scrollTop = body.scrollHeight;
  }

  function rebindChart({ symbol = getScope(false, null).symbol, clearAnchor = true, resetDrawing = true } = {}) {
    modelController?.abort();
    modelController = null;
    if (studyRun?.button) studyRun.button.textContent = "Load indicator";
    studyRun = null;
    if (pendingTurn?.isConnected)
      commitTurn(pendingTurn, { body:"The chart changed while this question was open. Ask again on the current chart." }, { active:scope });
    pendingTurn = null;
    if (clearAnchor || symbol !== activeThread?.symbol) anchorTime = null;
    scope = saved = null;
    answering = false;
    latestContext = "";
    restoredReading?.remove();
    restoredReading = null;
    $("refreshAnalysis").hidden = true;
    if (resetDrawing) showDrawing(null);
    if (symbol !== activeThread?.symbol) restoreThread(symbol);
    context(getActive(false));
  }
  function selectCandle(time) {
    if ((time != null && !Number.isSafeInteger(time)) || time === anchorTime) return false;
    anchorTime = time;
    rebindChart({clearAnchor:false});
    return true;
  }
  $("pickAnalysisCandle").onclick = () => onPickCandle();
  $("clearAnalysisCandle").onclick = () => {
    selectCandle(null);
    onClearCandle();
    $("pickAnalysisCandle").focus();
  };
  function clearDrawing() {
    showDrawing(null);
  }
  $("refreshAnalysis").onclick = () => {
    onClearCandle();
    rebindChart();
    $("question").focus();
  };
  restoreThread(getScope(false, null).symbol);
  composerState();
  return { rebindChart, refreshContext, restoreReading, selectCandle, showDrawing, clearDrawing, getAnchor: () => anchorTime };
}
