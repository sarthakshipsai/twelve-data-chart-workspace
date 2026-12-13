import { api, esc, icon, isGreeting, marketDataMessage } from "./shared.js";
import { isNiftyHighVolumeRequest, isNiftyScreenFeedback, planFromPrompt, planNiftyHighVolume, refersToPreviousPlan } from "./strategy-intent.js";
import { examples, historicalExamples } from "./strategy-catalog.js";
import { equityScreenConditions, equityScreenPrompt, isEquityScreen, strategyRule, planWindowLabel, positionUnitsLabel } from "./strategy-rules.js";
import { mountResearchReport } from "./research-report.js";
import { browserRecordId } from "./browser-history.js";
import { openResearchHistory } from "./research-history.js";

const byId = (id) => document.getElementById(id);
const question = byId("researchQuestion");
const composer = byId("researchComposer");
const transcript = byId("researchTranscript");
const thread = byId("researchThread");
const previewPanel = byId("researchPreview");
const reportHost = byId("researchReport");
const resultsPane = byId("researchResultsPane");
const layout = byId("researchMain");
const send = byId("researchSubmit");
const resumeReview = byId("resumeResearchReview");
const starters = byId("researchStarters");
const exampleSection = byId("researchExamples");
const moreExamples = byId("researchMoreExamples");
const exampleStatus = byId("researchExampleStatus");
const researchTask = byId("researchTask");
const workspace = byId("researchWorkspace");
const historyDialog = byId("researchHistoryDialog");
const historyPanel = byId("researchHistoryPanel");
const historyList = byId("researchHistory");
const openHistory = byId("openResearchHistory");
const closeHistory = byId("closeResearchHistory");
const tabs = [...document.querySelectorAll(".researchMobileTabs button")];
const mobile = matchMedia("(max-width: 820px)");
const dockedHistory = matchMedia("(min-width: 1100px)");
const historyPreference = "td-research-history-open";
const maxChats = 20;
const examplesPerPage = 3;
const runReference = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const runRequest = /^(?:(?:can|could|would|will) you\s+|i (?:want|would like) to\s+)?(?:(?:help me|please)\s+)?(?:screen|scan|back[ -]?test|run|simulate|test)\b/i;
const changeRequest = /^(?:(?:can|could|would|will) you\s+)?(?:(?:please|now|then)\s+)?(?:and if|what about|what if|use|add|include|try|switch|rerun|repeat|same|keep|change|make it)\b/i;
const pastResult = /\b(?:explain|why|did|what (?:was|does|did|happened)|how (?:did|does)|interpret|meaning)\b/i;
const historicalIntent = /\b(?:have (?:worked|performed|returned)|historically|what if|simulate|back[ -]?test)\b/i;
const strategyIntent = /\b(?:buy(?:ing)?|bought|sell(?:ing)?|hold(?:ing)?|entry|exit|enter(?:ing)?|trade|rule|strategy|breakout|rsi|moving average)\b/i;
const metricQuestion = /^(?:what|how) about\b.*\b(?:drawdown|return|profit|loss|benchmark|position|trade count)\b/i;
const explanationRequest = /^(?:(?:can|could|would) you\s+)?(?:explain|why|what (?:is|are|does|did|was|were)|how (?:do|does|did))\b/i;
const namedWorkflow = /\b(?:screen(?:ing)?|scan(?:ning)?|back[ -]?test(?:ing)?)\b/i;
const unauthorisedExecution = /^(?:please\s+)?(?:buy|sell|place|execute)\b.*\b(?:now|market order|limit order|for me)\b/i;
const suggestions = {
  screen: [...historicalExamples.screen, ...examples.screen],
  backtest: [...historicalExamples.backtest, ...examples.backtest],
  ask: [
    ["Confirm a failed breakout", "If BTC/USD trades above its 20-day high but closes back inside the range, what does the upper wick tell me? What would confirm a close-based Donchian entry?"],
    ["Read return and drawdown", "If a backtest ends up 12% but has a 20% maximum drawdown, what does each number measure? How does the timing of the equity peak matter?"],
    ["Trend or rebound?", "If SPY’s daily RSI(14) crosses from 28 to 32 while price is still below its prior 20-day high, how would a Wilder RSI recovery rule and a Donchian breakout read that close?"],
    ["Identify a sideways market", "If EUR/USD repeatedly fails to close outside its recent range on four-hour candles, what evidence would distinguish a sideways market from the start of a breakout?"],
    ["Understand trade timing", "If Apple closes above its prior 20-day high and opens 2% higher the next morning, how do a signal at the close and a fill at the next open affect measured return?"],
    ["Read a session gap", "If SPY closes at 100 on Friday and opens at 103 on Monday, how should I treat the gap in candle analysis and in a simulation that fills at the next open?"],
  ],
};
const placeholders = {
  ask: "Ask about a candle, indicator, or market…",
  screen: "Name the markets, signal, and candle interval…",
  backtest: "Describe the trading rule, market, and test period…",
};
const reportQuestions = {
  equity: [
    ["Coverage", "How many stocks could this report check and why were others missing?"],
    ["Volume filter", "What volume minimum does this report use?"],
  ],
  screen: [
    ["Signals", "What were the latest signals in this screen?"],
    ["Rules", "What would count as a buy signal under these rules?"],
  ],
  backtest: [
    ["Performance", "How did this strategy compare with buying and holding?"],
    ["Trade log", "What triggered the last trade to close?"],
  ],
};
const requestFailures = {
  run: "I couldn't run this strategy. Try again or change the market or dates.",
  plan: "I couldn't prepare a plan. Try naming the market and the rule you'd like to test.",
  question: "I couldn't answer that right now. Try again in a moment.",
};
const pending = new Map();
const fullRuns = new Map();
const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
const percentage = new Intl.NumberFormat("en", { style: "percent", maximumSignificantDigits: 12 });
const durations = new Intl.NumberFormat("en", { style: "unit", unit: "minute", unitDisplay: "long" });
const historyDate = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" });
let storage;
let historyExpanded = true;
try {
  storage = localStorage;
  historyExpanded = localStorage.getItem(historyPreference) !== "false";
} catch {}
const store = openResearchHistory(storage, maxChats);
let { chats, saved } = store.initial;
let chat = chats.find((item) => item.id === store.initial.active) || freshChat();
let preview;
let report;
let mountedRun;
let reportRequest = 0;
let reportLoading = false;
let storageError = false;
let saveTimer;
let starterPage = 0;

function freshChat() {
  return { id: crypto.randomUUID?.() || String(Date.now()) + Math.random(), entries: [], runId: null, reportId: null };
}

function researchZone() {
  try { return localStorage.getItem("td-zone") || "Asia/Dubai"; } catch { return "Asia/Dubai"; }
}

function compactRun({ rows, ...run }) {
  if (isEquityScreen(run.plan)) {
    const { matches, coverage } = run;
    return { ...run, matches: matches.slice(0, 24), matchCount: run.matchCount ?? matches.length,
      coverage: { ...coverage, unavailable: coverage.unavailable?.slice(0, 12) } };
  }
  return {
    ...run,
    rows: rows.map(({ series, candleContext, ...row }) => row),
  };
}

function cacheRun(run) {
  fullRuns.delete(run.id);
  fullRuns.set(run.id, run);
  if (fullRuns.size > 5) fullRuns.delete(fullRuns.keys().next().value);
}

function hasContent(item) {
  return item.entries.length || item.draft?.trim() || item.review;
}

function touchChat(session) {
  session.updatedAt = Date.now();
  chats = [session, ...chats.filter((item) => item.id !== session.id)];
}

function saveLocal() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  chats = chats.filter(hasContent).slice(0, maxChats);
  const records = chats.includes(chat) ? chats : [...chats, chat];
  try {
    const current = new Map(records.map((session) => [session.id, session]));
    const merged = store.save({ active: chat.id, chats: records, saved });
    chats = merged.chats.map((session) => current.get(session.id) || session);
    saved = merged.saved;
    storageError = false;
  } catch {
    storageError = true;
  }
  if (!historyPanel.hidden) renderHistory();
}

function rememberDraft(value, deferred = false) {
  if ((chat.draft || "") === value) return;
  chat.draft = value;
  touchChat(chat);
  if (deferred) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveLocal, 180);
  } else saveLocal();
}

addEventListener("pagehide", () => { if (saveTimer) saveLocal(); });

function linkRun(id) {
  const url = new URL(location.href);
  if (id) url.searchParams.set("run", id);
  else url.searchParams.delete("run");
  history.replaceState(history.state, "", url);
}

function setPanel(name) {
  const previous = layout.dataset.panel;
  const previousPane = byId(previous === "chat" ? "researchChatPane" : "researchResultsPane");
  const moveFocus = mobile.matches && name !== previous && previousPane.contains(document.activeElement);
  layout.dataset.panel = name;
  for (const tab of tabs) {
    const selected = tab.dataset.panel === name;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    if (selected && moveFocus) tab.focus({ preventScroll: true });
  }
}

function exposeReport() {
  layout.dataset.reportOpen = "true";
}
for (const tab of tabs) {
  tab.onclick = () => setPanel(tab.dataset.panel);
  tab.onkeydown = (event) => {
    const index = ["Home", "ArrowLeft"].includes(event.key) ? 0
      : ["End", "ArrowRight"].includes(event.key) ? 1 : -1;
    if (index < 0) return;
    event.preventDefault();
    setPanel(tabs[index].dataset.panel);
    tabs[index].focus();
  };
}

function panelRoles() {
  for (const tab of tabs) {
    const pane = byId(tab.getAttribute("aria-controls"));
    if (mobile.matches) {
      pane.setAttribute("role", "tabpanel");
      pane.setAttribute("aria-labelledby", tab.id);
    } else {
      pane.removeAttribute("role");
      pane.removeAttribute("aria-labelledby");
    }
  }
}
mobile.addEventListener("change", panelRoles);
panelRoles();

const modeName = (mode) => mode === "backtest" ? "Backtest" : "Screen";
const planMarkets = plan => isEquityScreen(plan) ? "Nifty 500" : plan.symbols.join(", ");
const runName = run => run.rule?.name || strategyRule(run.plan).name;
function planKey(plan) {
  if (isEquityScreen(plan)) {
    const { universe, highWeeks, withinPct, volumePeriod, minVolumeMultiple, session } = plan;
    return JSON.stringify([plan.strategy, universe, highWeeks, withinPct, volumePeriod, minVolumeMultiple, session]);
  }
  const key = [plan.mode, plan.strategy, plan.symbols, plan.interval, plan.bars, plan.feeBps];
  const options = [plan.dateRange, plan.sizing, plan.slippageBps, plan.rules];
  if (options.some((value) => value !== undefined)) key.push(options);
  return JSON.stringify(key);
}
const fact = (label, value) => "<div><dt>" + esc(label) + "</dt><dd>" + esc(value) + "</dd></div>";

function priceInterval(interval) {
  if (interval === 1440) return "Daily";
  if (interval === 10080) return "Weekly";
  if (interval === 43200) return "Monthly";
  const hours = interval / 60;
  return Number.isInteger(hours) ? "Every " + hours + (hours === 1 ? " hour" : " hours")
    : "Every " + durations.format(interval);
}

function priceWindow({ dateRange, bars }) {
  return dateRange
    ? planWindowLabel({ dateRange })
    : "Latest " + bars.toLocaleString("en") + " candles";
}

function ruleDescription(rule, forScreen) {
  const plainRule = (sentence) => sentence.replace(/\b(\d+)-bar\b/g, "$1-period").replace(/\bbars\b/g, "candles");
  return '<dl class="researchRule">' +
    fact(forScreen ? "Buy signal" : "When to buy", plainRule(rule.entry)) +
    fact(forScreen ? "Sell signal" : "When to sell", plainRule(rule.exit)) + "</dl>";
}

function setError(message = "") {
  const error = byId("researchPromptError");
  error.textContent = message;
  error.hidden = !message;
}

function reportNotice(message = "", error = false, waiting = false, retry) {
  const status = byId("researchReportStatus");
  status.textContent = message;
  status.hidden = !message;
  status.classList.toggle("researchError", error);
  status.classList.toggle("pendingFeedback", waiting);
  if (retry) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "raised";
    button.textContent = "Retry report";
    button.onclick = retry;
    status.append(" ", button);
  }
}

function showPreview(next, focus = false) {
  preview = next;
  updateSend();
  previewPanel.hidden = !next;
  byId("researchReportEmpty").hidden = Boolean(next || mountedRun || reportLoading);
  if (!next) {
    previewPanel.replaceChildren();
    if (!chat.reportId && !mountedRun && pending.get(chat.id)?.kind !== "run") {
      layout.dataset.reportOpen = "false";
      setPanel("chat");
    }
    return;
  }
  exposeReport();
  const { plan } = next, rule = strategyRule(plan), mode = plan.mode;
  const backtest = mode === "backtest";
  const equity = isEquityScreen(plan);
  const fee = plan.feeBps ? percentage.format(plan.feeBps / 10_000) : "None";
  const facts = equity ? fact("Universe", "Nifty 500 · NSE") +
    fact("NSE session", plan.session === "latest" ? "Latest completed session" : "Today") +
    fact("Price and volume", "NSE data in INR") :
    fact("Markets", planMarkets(plan)) +
    fact(plan.dateRange ? "Dates" : "Period", priceWindow(plan)) +
    fact("Price interval", priceInterval(plan.interval)) +
    (backtest ? fact("Trading fee", fee === "None" ? fee : fee + " when buying or selling") : "");
  const assumptions = equity ? '<p class="researchScreenNote">' + esc(
    "Completed sessions use the closing price and final volume. During the session, readings depend on live NSE access. A full screen can use one Twelve Data credit per stock, plus daily history for candidates that need verification.") +
    '</p>' : '<details class="researchAssumptions"><summary>Assumptions</summary><dl>' +
    (backtest ? fact("Trade timing", "A signal at the close fills at the next available candle open.") +
    fact("Trade size", plan.sizing ? positionUnitsLabel(plan.sizing.units) : "One long position per market using the available balance") +
    (plan.sizing ? fact("Starting balance", plan.sizing.capital.toLocaleString("en") + " in the market's currency") : "") +
    fact("Slippage", plan.slippageBps ? percentage.format(plan.slippageBps / 10_000) + " when buying or selling" : "None") +
    fact("Open position", "Marked at the last completed close.") :
    fact("Latest signal", "Evaluated at the most recent completed close. Prior signals appear in Signal history.")) +
    fact("Price history", "Uses completed candles supplied by Twelve Data. Markets with too little history are flagged separately.") +
    "</dl></details>";
  previewPanel.tabIndex = -1;
  previewPanel.innerHTML =
    '<header class="researchPlanHeading"><p class="researchPlanLabel">' + (backtest ? "Review backtest" : "Review screen") +
    '</p><h2 id="researchPlanTitle">' + esc(rule.name) + "</h2></header>" +
    '<dl class="researchPlanDetails">' + facts + "</dl>" +
    (equity ? '<dl class="researchRule">' + equityScreenConditions(plan).map(([label, value]) => fact(label, value)).join("") + "</dl>" :
      ruleDescription(rule, !backtest)) + assumptions +
    '<div class="researchPreviewActions"><button id="confirmResearchRun" class="primary" type="button">Run ' +
    mode + '</button><button class="researchTextButton" type="button" id="editResearchPlan">Edit prompt</button></div>';
  setPanel("results");
  resultsPane.scrollTop = 0;
  if (focus) previewPanel.focus({ preventScroll: true });
}

function stagePreview(next) {
  chat.review = next;
  touchChat(chat);
  saveLocal();
  showPreview(next, true);
}

function findRun(id, session = chat) {
  return session.entries.findLast((entry) => entry.type === "run" && entry.run.id === id)?.run;
}

function lastRun(session = chat) {
  return session.entries.findLast((entry) => entry.type === "run")?.run;
}

function threadStatus() {
  const task = pending.get(chat.id), activity = byId("researchActivity");
  activity.textContent = task?.status || "";
  activity.hidden = !task;
  activity.dataset.kind = task?.kind || "";
  activity.classList.toggle("pendingFeedback", Boolean(task));
  updateSend();
  const context = byId("selectedResearchRun"), run = findRun(chat.runId);
  context.hidden = !run;
  context.firstElementChild.textContent = run
    ? runName(run) + " · " + (isEquityScreen(run.plan) ? "Nifty 500" :
      (run.plan.symbols.length === 1 ? run.plan.symbols[0] : run.plan.symbols.length + " markets"))
    : "";
}

function updateSend() {
  const text = question.value.trim();
  send.textContent = describesStrategy(text) || taskWorkflow(text) ? "Review plan" : "Send";
  send.hidden = Boolean(preview);
  send.disabled = Boolean(preview) || pending.has(chat.id) || !question.value.trim();
  resumeReview.hidden = !preview;
  researchTask.hidden = Boolean(preview) || layout.dataset.chatEmpty !== "true";
  exampleSection.hidden = Boolean(preview) || (layout.dataset.chatEmpty !== "true" && layout.dataset.linkedWelcome !== "true");
}

function historyItem(type, id, label, detail, active = false) {
  return '<li><button type="button" class="researchHistoryItem" data-' + type + '="' + esc(id) +
    '" title="' + esc(label) + '"' + (active ? ' aria-current="true"' : "") + ">" +
    icon(type === "chat" ? "chat" : "bookmark") + '<span><span class="researchHistoryLabel">' + esc(label) +
    "</span>" + (detail ? '<small>' + esc(detail) + "</small>" : "") + "</span></button></li>";
}

function renderHistory() {
  const focused = document.activeElement?.closest(".researchHistoryItem");
  const list = (items, empty) => items.length ? "<ul>" + items.join("") + "</ul>" : "<p>" + empty + "</p>";
  const conversationItems = chats.filter(hasContent).map((item) => {
    const run = lastRun(item);
    const title = item.entries.find((message) => message.type === "user" && !message.greeting)?.text ||
      (run ? runName(run) : "") || item.review?.text || item.draft?.trim() || item.entries[0]?.text || "Chat";
    const date = Number.isFinite(item.updatedAt) ? historyDate.format(item.updatedAt) : "";
    const state = item.review ? "Plan ready" : item.draft?.trim() ? "Draft" : "";
    return historyItem("chat", item.id, title.replace(/\s+/g, " "), [state, date].filter(Boolean).join(" · "), item === chat);
  });
  historyList.innerHTML = '<section><h3>Conversations</h3>' + list(conversationItems, "Your chats will appear here.") +
    '</section><section><h3>Saved strategies</h3>' + list(saved.map(({ id, plan }) =>
      historyItem("saved-plan", id, strategyRule(plan).name, modeName(plan.mode) + " · " + planMarkets(plan))),
    "Save a completed strategy to find it here.") + "</section>";
  if (focused) {
    const next = [...historyList.querySelectorAll(".researchHistoryItem")].find((item) =>
      focused.dataset.chat ? focused.dataset.chat === item.dataset.chat : focused.dataset.savedPlan === item.dataset.savedPlan);
    (next || closeHistory).focus({ preventScroll: true });
  }
  const status = byId("researchHistoryStorage");
  status.textContent = storageError ? "This browser could not save the latest changes." : "Stored in this browser";
  status.classList.toggle("researchError", storageError);
}

function savePlan(plan) {
  const id = planKey(plan);
  if (!saved.some((entry) => entry.id === id)) {
    saved = [{ id, plan }, ...saved].slice(0, 12);
    saveLocal();
  }
  return true;
}

function runLink(run) {
  const equity = isEquityScreen(run.plan);
  const complete = equity ? [] : run.rows.filter((row) => !row.error);
  const errors = equity ? 0 : run.rows.length - complete.length;
  const one = complete.length === 1 ? complete[0] : null;
  const change = one?.returnPct;
  const matchCount = equity ? (run.matchCount ?? run.matches.length) : 0;
  const summary = equity ? "Nifty 500 · " + (run.sessionStatus === "pre-open" ? "NSE has not opened" :
    run.status === "no-session" ? "No NSE session" :
    run.coverage.evaluated ? matchCount + (matchCount === 1 ? " match" : " matches") + " · " +
      run.coverage.evaluated + " evaluated" : "NSE data unavailable") :
    planMarkets(run.plan) + (errors ? " · " + errors + " unavailable" : "");
  return '<div class="researchMessage"><button class="researchRunLink" type="button" data-run-link="' +
    esc(run.id) + '" aria-current="' + String(run.id === chat.reportId) + '"><span><strong>' +
    esc(modeName(run.plan.mode) + " · " + runName(run)) + "</strong><small>" + esc(summary) +
    "</small></span>" + (Number.isFinite(change)
      ? '<b class="' + (change > 0 ? "researchGain" : change < 0 ? "researchLoss" : "") + '">' + change.toFixed(2) + "%</b>"
      : "") + icon("chev") + "</button></div>";
}

function plainLine(line) {
  return line
    .replace(/\[([^\]\n]+)\]\([^\n)]*\)/g, "$1")
    .replace(/(\*\*|__|~~|`)(.+?)\1/g, "$2")
    .replace(/(^|\s)[*_]([^*_\n]+)[*_](?=[\s.,:;!?)]|$)/g, "$1$2")
    .replace(/^>\s*/, "")
    .trim();
}

function replyMarkup(text) {
  const blocks = [];
  let block;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^(?:```|~~~|\[\[reference:)/i.test(line)) {
      block = undefined;
      continue;
    }
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    const bullet = /^(?:([-*+•])|(\d+[.)]))\s+(.+)$/.exec(line);
    const type = heading ? "h3" : bullet ? (bullet[1] ? "ul" : "ol") : "p";
    const value = plainLine(heading?.[1] ?? bullet?.[3] ?? line);
    if (!value) continue;
    if (!blocks.length && /^(?:(?:twelve analyst|finding|answer|summary):?\s*)$/i.test(value)) continue;
    if (block?.type !== type || type === "h3") {
      block = { type, lines: [] };
      blocks.push(block);
    }
    block.lines.push(value);
  }
  const first = blocks.find(({ type }) => type !== "h3");
  let lead = "";
  if (first?.type === "p") {
    const opening = first.lines.join(" ").replace(/^(?:twelve analyst|finding|answer|summary):\s*/i, "");
    const sentence = sentences.segment(opening)[Symbol.iterator]().next().value?.segment ?? opening;
    lead = '<p class="researchReplyLead">' + esc(sentence.trim()) + "</p>";
    first.lines = [opening.slice(sentence.length).trim()].filter(Boolean);
  }
  return lead + blocks.map(({ type, lines }) => {
    if (!lines.length) return "";
    const content = type === "p" || type === "h3"
      ? esc(lines.join(" "))
      : lines.map((line) => "<li>" + esc(line) + "</li>").join("");
    return "<" + type + ">" + content + "</" + type + ">";
  }).join("");
}

function entryMarkup(entry) {
  if (entry.type === "run") return runLink(entry.run);
  if (entry.type === "user")
    return '<p class="researchMessage" data-role="user">' + esc(entry.text) + "</p>";
  const focus = entry.focus;
  if (entry.type === "error")
    return '<p class="researchMessage researchError">' +
      esc(entry.displayMessage || marketDataMessage(entry.text, "I couldn't complete that request. Try again.")) + "</p>";
  return '<article class="researchMessage researchReply">' + replyMarkup(entry.text) +
    (focus
      ? '<button type="button" class="researchTextButton researchCandleLink" data-candle-run="' + esc(focus.runId) +
        '" data-candle-symbol="' + esc(focus.symbol) + '" data-candle-time="' + esc(focus.time) + '">View candle</button>'
      : "") + "</article>";
}

function revealThread() {
  const empty = !chat.entries.length;
  const linkedRun = chat.entries.length === 1 && chat.entries[0].type === "run"
    ? chat.entries[0].run : null;
  layout.dataset.chatEmpty = String(empty);
  layout.dataset.linkedWelcome = String(Boolean(linkedRun));
  transcript.hidden = empty || Boolean(linkedRun);
  byId("researchWelcome").hidden = !empty;
  byId("researchLinkedWelcome").hidden = !linkedRun;
  if (empty || linkedRun) renderStarters(linkedRun && linkedRun.id === chat.runId ?
    isEquityScreen(linkedRun.plan) ? "equity" : linkedRun.plan.mode : "");
  question.placeholder = linkedRun || findRun(chat.runId)
    ? "Ask about this result or refine the strategy…"
    : placeholders[empty ? chat.task : "ask"] || placeholders.ask;
  for (const button of researchTask.querySelectorAll("[data-task]"))
    button.setAttribute("aria-pressed", String(button.dataset.task === (chat.task || "ask")));
  exampleSection.hidden = Boolean(preview) || (!empty && !linkedRun);
  if (linkedRun) {
    const backtest = linkedRun.plan.mode === "backtest";
    byId("researchLinkedTitle").textContent = backtest ? "Ask about this backtest" : "Ask about this screen";
  }
}

function write(session, entry) {
  entry.id = browserRecordId();
  session.entries.push(entry);
  touchChat(session);
  saveLocal();
  if (chat !== session) return;
  revealThread();
  transcript.insertAdjacentHTML("beforeend", entryMarkup(entry));
  threadStatus();
  thread.scrollTop = thread.scrollHeight;
}

function saveRunEntry(session, run) {
  cacheRun(run);
  session.runId = run.id;
  session.reportId = run.id;
  if (!findRun(run.id, session)) write(session, { type: "run", run: compactRun(run) });
  else saveLocal();
}

function clearReport() {
  report?.destroy();
  report = undefined;
  mountedRun = undefined;
  reportHost.replaceChildren();
}

function mountReport(run) {
  clearReport();
  mountedRun = run;
  byId("researchReportEmpty").hidden = true;
  report = mountResearchReport(reportHost, run, {
    isSaved: saved.some((entry) => entry.id === planKey(run.plan)),
    onSave: () => savePlan(run.plan),
    onRerun: () => stageSavedPlan(run.plan),
    onUseLatest: () => stageSavedPlan({ ...run.plan, session: "latest" }),
  });
}

function scrollToReport(reveal) {
  if (reveal && preview) {
    resultsPane.scrollTop += reportHost.getBoundingClientRect().top - resultsPane.getBoundingClientRect().top;
  } else resultsPane.scrollTop = 0;
}

async function openResult(id, { reveal = true, attach = false, selectContext = true } = {}) {
  const ticket = ++reportRequest, session = chat;
  if (mountedRun?.id !== id) clearReport();
  reportLoading = false;
  chat.reportId = id;
  if (selectContext) chat.runId = id;
  linkRun(id);
  if (id) {
    exposeReport();
    if (reveal) setPanel("results");
  }
  for (const button of transcript.querySelectorAll("[data-run-link]"))
    button.setAttribute("aria-current", String(button.dataset.runLink === id));
  if (id) saveLocal();
  threadStatus();
  if (!id) {
    reportNotice();
    showPreview(preview);
    return;
  }
  if (!runReference.test(id)) {
    reportNotice("That research run reference is invalid. Start a new chat to run a strategy.", true);
    byId("researchReportEmpty").hidden = true;
    return;
  }
  let run = fullRuns.get(id);
  if (!run) {
    reportLoading = true;
    byId("researchReportEmpty").hidden = true;
    reportNotice("Loading the recorded report…", false, true);
    try {
      run = await api("/api/v1/research/runs/" + encodeURIComponent(id), undefined, AbortSignal.timeout(15_000));
      if (run?.id !== id || !run.plan || !(isEquityScreen(run.plan)
        ? Array.isArray(run.matches) && run.coverage
        : Array.isArray(run.rows)))
        throw Error("Invalid saved research report.");
      cacheRun(run);
    } catch (error) {
      if (ticket !== reportRequest) return;
      reportLoading = false;
      const earlier = findRun(id, session);
      if (earlier) {
        mountReport(earlier);
        scrollToReport(reveal);
      } else clearReport();
      if (error.status === 404) {
        reportNotice(earlier
          ? isEquityScreen(earlier.plan)
            ? "The full screen has expired. Saved coverage and top matches appear below. Run again for an updated screen."
            : "The recorded chart series has expired. The saved figures are shown below. Rerun to refresh the chart."
          : "This research run has expired. Start a new chat to run a strategy.", true);
      } else {
        const message = marketDataMessage(error, "The recorded report could not be loaded.");
        reportNotice(message + (earlier ? " Saved figures appear below." : ""), true, false,
          () => openResult(id, { reveal, attach, selectContext }));
      }
      return;
    }
  } else cacheRun(run);
  if (ticket !== reportRequest) return;
  reportLoading = false;
  if (attach && !findRun(run.id, session)) saveRunEntry(session, run);
  mountReport(run);
  scrollToReport(reveal);
  reportNotice();
  return true;
}

function showChat(next, { focus = true, direct = null } = {}) {
  chat = next;
  starterPage = 0;
  exampleStatus.textContent = "";
  question.value = chat.draft ?? chat.review?.text ?? "";
  clearReport();
  reportNotice();
  reportLoading = false;
  showPreview();
  setError();
  setPanel("chat");
  revealThread();
  transcript.innerHTML = chat.entries.map(entryMarkup).join("");
  threadStatus();
  thread.scrollTop = thread.scrollHeight;
  if (historyDialog.open) historyDialog.close();
  saveLocal();
  const id = direct || chat.reportId || lastRun()?.id || null;
  void openResult(id, { reveal: Boolean(direct), attach: Boolean(direct), selectContext: Boolean(direct) });
  if (chat.review) showPreview(chat.review, focus);
  else if (focus) question.focus({ preventScroll: true });
}

async function sendRequest(text, task, path, data, complete, { recordPrompt = true, preserveDraft = false } = {}) {
  const session = chat;
  pending.set(session.id, task);
  if (!preserveDraft) {
    question.value = "";
    rememberDraft("");
  }
  showPreview();
  if (recordPrompt) write(session, { type: "user", text });
  else threadStatus();
  if (task.kind === "run") {
    setPanel("results");
    byId("researchReportEmpty").hidden = true;
    reportNotice(task.status, false, true);
    resultsPane.scrollTop = 0;
  } else question.focus({ preventScroll: true });
  try {
    complete(session, await api(path, data));
  } catch (error) {
    const message = marketDataMessage(error, requestFailures[task.kind]);
    if (!session.draft) {
      session.draft = text;
      if (chat === session) question.value = text;
    }
    write(session, { type: "error", displayMessage: message });
    if (chat === session && task.kind === "run") reportNotice(message, true);
  } finally {
    pending.delete(session.id);
    if (chat === session) threadStatus();
  }
}

function runPlan(next) {
  if (!next || pending.has(chat.id)) return;
  const { plan, text, recorded } = next;
  const preserveDraft = Boolean(chat.draft && chat.draft.trim() !== text.trim());
  delete chat.review;
  delete chat.clarification;
  saveLocal();
  const status = isEquityScreen(plan) ? "Checking NSE price and volume coverage…" :
    plan.mode === "backtest" ? "Running the backtest…" : "Checking signals…";
  void sendRequest(text, { kind: "run", status }, "/api/v1/research/run", plan, (session, run) => {
    saveRunEntry(session, run);
    if (chat === session) {
      const stillReviewing = layout.dataset.panel === "results";
      void openResult(run.id, { reveal: stillReviewing });
    }
  }, { recordPrompt: !recorded, preserveDraft });
}

function askAnalyst(text) {
  const conversation = chat.entries
    .filter((entry) => !entry.greeting && (entry.type === "user" || entry.type === "assistant"))
    .slice(-8)
    .map((entry) => ({ role: entry.type, text: entry.text.slice(0, 1_500) }));
  const run = findRun(chat.runId);
  void sendRequest(text, { kind: "question", status: "Preparing the reply…" },
    "/api/v1/research/chat", { question: text, consent: true, zone: researchZone(), conversation, ...(run ? { runId: run.id } : {}) },
    (session, answer) => {
      const focus = answerCandle(run, answer);
      write(session, { type: "assistant", text: answer.text, focus });
      if (focus && chat === session && chat.reportId === focus.runId && !mobile.matches)
        void locateCandle(focus, false);
    },
  );
}

function planWithAnalyst(text, priorPlan, continuation, workflow) {
  const original = continuation ? chat.clarification : undefined;
  const questionText = original?.question || text;
  const scopedWorkflow = original?.workflow || workflow;
  const clarification = original
    ? [original.answers, "Question: " + original.lastQuestion + "\nAnswer: " + text].filter(Boolean).join("\n").slice(-3_200)
    : "";
  void sendRequest(text, { kind: "plan", status: "Drafting a strategy plan…" },
    "/api/v1/research/plan", {
      question: scopedWorkflow ? "Prepare a " + scopedWorkflow + " for this request:\n" + questionText : questionText,
      priorPlan: original?.priorPlan || priorPlan,
      ...(original ? { clarification } : {}),
      zone: researchZone(),
    }, (session, reply) => {
      if (reply.plan) {
        delete session.clarification;
        session.review = { plan: reply.plan, text: questionText, recorded: true };
        if (!session.draft) session.draft = questionText;
        touchChat(session);
        saveLocal();
        if (session === chat) {
          question.value = session.draft;
          showPreview(session.review, true);
        }
      } else if (reply.question) {
        const clarificationQuestion =
          /https?:\/\/|\b(?:GET|POST)\s+\/|\/api\/|\b(?:time_series|mic_code|warm[- ]?up|request params)\b/i.test(reply.question)
            ? marketDataMessage(reply.question, "Which market and rule would you like to test?")
            : reply.question.replace(/YYYY-MM-DD/g, "a date like Jan 15, 2025");
        session.clarification = {
          question: questionText,
          priorPlan: original?.priorPlan || priorPlan,
          lastQuestion: clarificationQuestion,
          answers: clarification,
          workflow: scopedWorkflow,
        };
        write(session, { type: "assistant", text: clarificationQuestion });
      } else throw Error("Twelve Analyst couldn't draft a valid plan. Try specifying a market and a rule.");
    },
  );
}

function answerCandle(run, { focus, runId }) {
  if (!run?.rows || !focus || (runId && run.id !== runId) || !Number.isSafeInteger(focus.time)) return;
  const row = (fullRuns.get(run.id) || run).rows.find(
    (item) => item.symbol === focus.symbol && !item.error,
  );
  if (!row || focus.time < row.from || focus.time > row.to ||
    (row.series && !row.series.some((candle) => candle.time === focus.time))) return;
  return { runId: run.id, symbol: focus.symbol, time: focus.time };
}

async function locateCandle(focus, reveal = true) {
  const session = chat;
  if (mountedRun?.id !== focus.runId || !fullRuns.has(focus.runId)) {
    if (!await openResult(focus.runId, { reveal })) return;
  } else if (reveal) setPanel("results");
  if (chat !== session || mountedRun?.id !== focus.runId) return;
  if (report?.focusCandle?.(focus.symbol, focus.time)) {
    resultsPane.scrollTop = 0;
    if (!pending.get(chat.id) || pending.get(chat.id).kind !== "run") reportNotice();
  } else if (reveal) {
    reportNotice("The recorded candle is unavailable. Rerun this strategy to load current history.", true);
  }
}

function stageSavedPlan(plan) {
  if (pending.has(chat.id)) return;
  setError();
  const text = isEquityScreen(plan) ? equityScreenPrompt(plan) :
    modeName(plan.mode) + " " + strategyRule(plan).name + " on " +
    planMarkets(plan) + " · " + priceInterval(plan.interval) + " · " + priceWindow(plan) +
    (plan.feeBps ? " · " + percentage.format(plan.feeBps / 10_000) + " fee when buying or selling" : "");
  if (!chat.draft?.trim()) {
    question.value = text;
    rememberDraft(text);
  }
  stagePreview({ plan, text });
}

function describesStrategy(text) {
  return isNiftyHighVolumeRequest(text) || runRequest.test(text) ||
    (historicalIntent.test(text) && strategyIntent.test(text) && !pastResult.test(text));
}

function taskWorkflow(text) {
  return text && !chat.entries.some(entry => !entry.greeting) &&
    (chat.task === "screen" || chat.task === "backtest") && !explanationRequest.test(text) &&
    !isNiftyScreenFeedback(text)
    ? chat.task : "";
}

composer.addEventListener("submit", (event) => {
  event.preventDefault();
  const text = question.value.trim();
  if (!text || pending.has(chat.id) || preview) return;
  setError();
  if (isGreeting(text)) {
    question.value = "";
    rememberDraft("");
    write(chat, { type: "user", text, greeting: true });
    write(chat, {
      type: "assistant",
      text: "Hi! I can help you screen markets, test a strategy, or understand a result.",
      greeting: true,
    });
    question.focus({ preventScroll: true });
    return;
  }
  const previousPlan = findRun(chat.runId)?.plan;
  const explicitRun = describesStrategy(text);
  const workflow = taskWorkflow(text);
  const workflowHint = workflow && !namedWorkflow.test(text) && !historicalIntent.test(text) ? workflow : "";
  const changesRun = previousPlan && !pastResult.test(text) && !metricQuestion.test(text) &&
    (changeRequest.test(text) || /\binstead[.!?]?$/i.test(text) ||
      (explicitRun && refersToPreviousPlan(text)));
  if (unauthorisedExecution.test(text)) {
    setError("Research is read-only. Describe a screen or backtest instead.");
    return;
  }
  const equity = planNiftyHighVolume(text);
  if (equity) {
    if (equity.plan) {
      delete chat.clarification;
      return stagePreview({ plan: equity.plan, text });
    }
    if (equity.rewrite) return planWithAnalyst(text);
    setError(equity.error);
    question.focus();
    return;
  }
  if (chat.clarification && !explicitRun && !pastResult.test(text) && !metricQuestion.test(text))
    return planWithAnalyst(text, previousPlan, true);
  if (!explicitRun && !changesRun && !workflow) return askAnalyst(text);
  delete chat.clarification;
  delete chat.review;
  const { plan, error } = planFromPrompt(text, workflow || previousPlan?.mode || "screen", previousPlan);
  if (/Choose one (?:candle count|fee) from/i.test(error || "")) {
    showPreview();
    setError(error);
    question.focus();
    return;
  }
  const hasExtendedSettings = previousPlan && (previousPlan.strategy === "custom" ||
    previousPlan.dateRange || previousPlan.sizing || previousPlan.slippageBps !== undefined);
  if (changesRun && hasExtendedSettings)
    return planWithAnalyst(text, previousPlan, false, workflowHint);
  if (plan) return stagePreview({ plan, text });
  if (!explicitRun && !workflow && !/\b(?:stop|sell|buy|fees?|risk|basis points|bps|leverage|hours?|bars?|candles?|instead)\b/i.test(text))
    return askAnalyst(text);
  showPreview();
  planWithAnalyst(text, changesRun ? previousPlan : undefined, false, workflowHint);
});

question.addEventListener("input", () => {
  if (preview) {
    delete chat.review;
    showPreview();
  }
  else updateSend();
  rememberDraft(question.value, true);
  setError();
});
question.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!send.disabled) composer.requestSubmit();
  }
});
byId("removeResearchRun").onclick = () => {
  chat.runId = null;
  saveLocal();
  revealThread();
  threadStatus();
  question.focus();
};
previewPanel.addEventListener("click", (event) => {
  if (event.target.id === "confirmResearchRun") runPlan(preview);
  if (event.target.id === "editResearchPlan") {
    delete chat.review;
    saveLocal();
    showPreview();
    setPanel("chat");
    question.focus();
  }
});
resumeReview.onclick = () => {
  setPanel("results");
  previewPanel.focus({ preventScroll: true });
};

function renderStarters(mode) {
  const task = chat.task || "ask";
  const context = mode ? "report-" + mode : task;
  if (starters.dataset.mode !== context) {
    starterPage = 0;
    exampleStatus.textContent = "";
  }
  if (starters.dataset.mode === context && starters.dataset.page === String(starterPage)) return;
  starters.dataset.mode = context;
  starters.dataset.page = String(starterPage);
  const options = reportQuestions[mode] || suggestions[task];
  const first = starterPage * examplesPerPage;
  starters.innerHTML = options.slice(first, first + examplesPerPage).map(([label, text]) =>
    '<li><button type="button"><span><strong>' + esc(label) + "</strong>" +
    '<span class="researchStarterPrompt">' + esc(text) + "</span></span>" + icon("chev") + "</button></li>"
  ).join("");
  moreExamples.hidden = options.length <= examplesPerPage;
  const pages = Math.ceil(options.length / examplesPerPage);
  moreExamples.textContent = starterPage < pages - 1 ? "More examples" : pages === 2 ? "Previous examples" : "First examples";
}
moreExamples.onclick = () => {
  const count = suggestions[chat.task || "ask"].length;
  starterPage = (starterPage + 1) % Math.ceil(count / examplesPerPage);
  renderStarters();
  const first = starterPage * examplesPerPage + 1;
  exampleStatus.textContent = "Showing examples " + first + " to " + Math.min(first + examplesPerPage - 1, count) + " of " + count + ".";
};
researchTask.onclick = (event) => {
  const button = event.target.closest("[data-task]");
  if (!button) return;
  chat.task = button.dataset.task;
  revealThread();
  setError();
  updateSend();
  saveLocal();
};
starters.onclick = (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  question.value = button.querySelector(".researchStarterPrompt").textContent;
  rememberDraft(question.value);
  updateSend();
  setError();
  question.focus();
  question.setSelectionRange(question.value.length, question.value.length);
};
transcript.onclick = (event) => {
  const candle = event.target.closest("[data-candle-run]");
  if (candle) {
    void locateCandle({
      runId: candle.dataset.candleRun,
      symbol: candle.dataset.candleSymbol,
      time: Number(candle.dataset.candleTime),
    });
    return;
  }
  const button = event.target.closest("[data-run-link]");
  if (!button) return;
  void openResult(button.dataset.runLink);
};

function renderHistoryPosition() {
  const docked = dockedHistory.matches;
  if (docked && historyDialog.open) historyDialog.close();
  const host = docked ? workspace : historyDialog;
  if (historyPanel.parentElement !== host) host.prepend(historyPanel);
  const visible = docked ? historyExpanded : historyDialog.open;
  historyPanel.hidden = !visible;
  workspace.dataset.historyOpen = String(docked && visible);
  openHistory.setAttribute("aria-expanded", String(visible));
  if (docked) openHistory.removeAttribute("aria-haspopup");
  else openHistory.setAttribute("aria-haspopup", "dialog");
  if (visible) renderHistory();
}

function toggleHistory(open) {
  if (dockedHistory.matches) {
    historyExpanded = open;
    try { localStorage.setItem(historyPreference, String(open)); } catch {}
  } else if (open) {
    historyPanel.hidden = false;
    historyDialog.showModal();
  } else historyDialog.close();
  renderHistoryPosition();
  (open ? closeHistory : openHistory).focus({ preventScroll: true });
}

dockedHistory.addEventListener("change", renderHistoryPosition);
addEventListener("resize", () => {
  if (dockedHistory.matches !== (historyPanel.parentElement === workspace)) renderHistoryPosition();
});
historyDialog.addEventListener("close", renderHistoryPosition);
historyDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  toggleHistory(false);
});
historyDialog.addEventListener("click", (event) => {
  if (event.target === historyDialog) toggleHistory(false);
});
openHistory.onclick = () => toggleHistory(true);
closeHistory.onclick = () => toggleHistory(false);
for (const button of document.querySelectorAll("[data-new-research-chat]")) {
  button.insertAdjacentHTML("afterbegin", icon("chat"));
  button.onclick = () => showChat(freshChat());
}
openHistory.insertAdjacentHTML("afterbegin", icon("sidebar"));
closeHistory.innerHTML = icon("close");
historyList.onclick = (event) => {
  const item = event.target.closest(".researchHistoryItem");
  if (!item) return;
  if (item.dataset.chat) {
    const next = chats.find(({ id }) => id === item.dataset.chat);
    if (next) showChat(next);
  } else {
    const entry = saved.find(({ id }) => id === item.dataset.savedPlan);
    if (!entry) return;
    showChat(freshChat(), { focus: false });
    stageSavedPlan(entry.plan);
  }
};

function theme() {
  const dark = document.documentElement.dataset.theme === "dark";
  const button = byId("researchTheme");
  button.innerHTML = icon(dark ? "sun" : "moon");
  button.setAttribute("aria-label", "Switch to " + (dark ? "light" : "dark") + " theme");
}
byId("researchTheme").onclick = () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("er-theme", next); } catch {}
  theme();
};
byId("removeResearchRun").innerHTML = icon("close");

theme();
renderHistoryPosition();
const direct = new URLSearchParams(location.search).get("run");
if (direct && direct !== chat.reportId) {
  const linked = chats.find((item) => findRun(direct, item));
  showChat(linked || freshChat(), { direct, focus: false });
} else {
  showChat(chat, { focus: false });
  if (direct && !chat.review && !chat.draft) setPanel("results");
}
