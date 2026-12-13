import { api, esc, icon } from "./shared.js";
import {
  dubaiDateLabel,
  dubaiScheduleTime,
  dubaiSessionWindow,
  dubaiTimeLabel,
  instrumentSession,
  regionalSessionSummary,
  sessionClock,
} from "./market-sessions.js";
import { priceFormatter } from "./price-format.js";
import { flyout } from "./flyout.js";

const cities = ["New York", "London", "Tokyo", "Sydney"];
const sessionProfiles = {
  "New York": "US desks are active. The morning overlap with London often brings deeper trading in USD pairs such as EUR/USD and GBP/USD.",
  London: "European desks are active. EUR and GBP pairs often see greater activity as London opens and again when New York joins.",
  Tokyo: "Tokyo overlaps Sydney early in its session. JPY pairs are a natural place to watch the Asian trading day.",
  Sydney: "Sydney opens the FX trading week. AUD and NZD pairs are in focus before Tokyo joins the session.",
};
const number = (n) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const iso = (time) => new Date(time * 1000).toISOString();
const clockTime = (time, now) => dubaiScheduleTime(time, now);
const fullTime = (time) => dubaiDateLabel(time) + " " + dubaiTimeLabel(time);
const preciseWindow = ({ start, end }) =>
  fullTime(start) + " to " + fullTime(end) + " Dubai time";

function tradingStatus({ state, label, window, holiday }, now) {
  if (state === "continuous") return "24/7";
  if (state === "unavailable") return "Hours unavailable";
  if (label === "Typical spot FX")
    return state === "open"
      ? "Week ends " + clockTime(window.end, now)
      : "Week opens " + clockTime(window.start, now);
  if (state === "open") return "Open until " + clockTime(window.end, now);
  const closed = holiday ? "Holiday" : "Closed";
  return window ? closed + " · Opens " + clockTime(window.start, now) : closed;
}

function assetScheduleLink({ label, state }) {
  if (state === "continuous")
    return [
      "24/7 spot trading",
      "https://www.kraken.com/gb/learn/what-makes-crypto-24-7-365",
    ];
  if (label === "Typical spot FX")
    return [
      "Spot FX hours",
      "https://www.forex.com/en-us/help-and-support/market-trading-hours/",
    ];
  if (label === "Nasdaq regular session")
    return [
      "Nasdaq calendar",
      "https://www.nasdaq.com/market-activity/stock-market-holiday-schedule",
    ];
  if (label.startsWith("NYSE ") && label.endsWith("regular session"))
    return ["NYSE calendar", "https://www.nyse.com/trade/hours-calendars"];
  return null;
}

function readingRow(label, value, kind = "") {
  return (
    '<div class="sessionRow"><span>' +
    esc(label) +
    '</span><strong class="' +
    kind +
    '">' +
    esc(value) +
    "</strong></div>"
  );
}

export function sessionPanel({ instrument }) {
  const strip = document.getElementById("marketSessions");
  const panel = document.getElementById("sessionPanel");
  strip.innerHTML =
    '<div class="marketSessionsHead">' +
    '<div class="marketDubai"><span>Dubai</span><time></time></div>' +
    '<button id="sessions" class="marketSessionDetails" type="button" aria-haspopup="dialog" aria-controls="sessionPanel" aria-expanded="false"><span class="marketSessionLabel"></span>' +
    icon("chev") + '<span class="sessionRail">' + cities.map(city =>
      '<span class="sessionRailItem" data-region="' + city + '"><i></i>' + city + ' FX</span>').join("") + "</span></button></div>";
  panel.innerHTML =
    '<div class="flyTitle"><h2>Regional sessions</h2><button type="button" class="iconButton" data-close aria-label="Close market sessions">' +
    icon("close") +
    "</button></div>" +
    '<div class="sessionCities" aria-label="Choose a regional FX window">' +
    cities
      .map(
        (city) =>
          '<button type="button" data-city="' +
          city +
          '" aria-pressed="false"><i aria-hidden="true"></i>' +
          city +
          "</button>",
      )
      .join("") +
    "</div>" +
    '<div data-window></div><p class="sessionProfile" data-profile></p><div data-instrument></div><div data-observed></div>' +
    '<p class="marketSessionSource">Regional sessions follow local weekday hours. All times are shown in Dubai time.</p>' +
    '<p class="marketSessionSource"><a class="marketHoursSource" href="https://www.forex.com/en-uk/trading-guides/forex-market-hours/" target="_blank" rel="noreferrer">Session hours</a><span data-asset-source></span></p>';
  const button = strip.querySelector("#sessions");
  const clock = strip.querySelector(".marketDubai time");
  const summary = strip.querySelector(".marketSessionLabel");
  const regionLabels = [...strip.querySelectorAll("[data-region]")];
  const profile = panel.querySelector("[data-profile]");
  const asset = panel.querySelector("[data-instrument]");
  const cityButtons = [...panel.querySelectorAll("[data-city]")];
  const scheduleReading = panel.querySelector("[data-window]");
  const priceReading = panel.querySelector("[data-observed]");
  const sourceReading = panel.querySelector("[data-asset-source]");
  let now, sessions, current, selected, data, poll, clockTimer;
  let lastMinute, lastInstrument;
  let seq = 0;
  const popup = flyout(panel, () => {
    clearInterval(poll);
    seq++;
  });

  function renderDetails() {
    const session = sessions.find((entry) => entry.name === selected);
    for (const city of cityButtons) {
      city.setAttribute("aria-pressed", String(city.dataset.city === selected));
      city.querySelector("i").classList.toggle(
        "active",
        sessions.some(
          (entry) => entry.name === city.dataset.city && entry.active,
        ),
      );
    }
    const window = session.active ? session.window : session.next;
    scheduleReading.innerHTML =
      '<div class="sessionTitle"><strong>' +
      session.name +
      "</strong><span>" +
      (session.active ? "Active now" : "Next session") +
      '</span></div><small title="' +
      esc(preciseWindow(window)) +
      '">' +
      esc(dubaiSessionWindow(window, now)) +
      " · Dubai time</small>";
    profile.textContent = sessionProfiles[selected];
    const trading = instrumentSession(now, current);
    asset.innerHTML = trading.state === "unavailable" ? "" : readingRow(trading.label, tradingStatus(trading, now));
    const link = assetScheduleLink(trading);
    const href = link?.[1] || "";
    if (sourceReading.dataset.href !== href) {
      sourceReading.dataset.href = href;
      sourceReading.innerHTML = link
        ? ' · <a class="marketHoursSource" href="' +
          href +
          '" target="_blank" rel="noreferrer">' +
          link[0] +
          "</a>"
        : "";
    }

    const reported = data?.centres?.find((entry) => entry.name === selected);
    const stats =
      reported?.window?.start === session.window?.start
        ? reported?.stats
        : null;
    if (!stats || !Number.isFinite(stats.low) || !Number.isFinite(stats.high)) {
      priceReading.textContent = "";
      popup.position();
      return;
    }
    const price = priceFormatter(current);
    const recentSpread = data.details?.spreadBps;
    const spreadAge = now - data.details?.time;
    const spread =
      session.active &&
      recentSpread != null &&
      spreadAge < 120 &&
      spreadAge >= 0
        ? readingRow("Bid–ask spread", number(recentSpread) + " bps")
        : "";
    const ratio = stats.ratio;
    const level =
      ratio == null
        ? ""
        : ratio < 0.8
          ? "Quiet"
          : ratio > 1.25
            ? "Elevated"
            : "Typical";
    const volatility = level
      ? '<div title="Recent minute-bar ranges compared with the same number before the session">' +
        readingRow(
          "Volatility",
          level + " · " + number(ratio) + "×",
          level.toLowerCase(),
        ) +
        '<div class="volMeter" aria-hidden="true"><i style="left:' +
        Math.min(99, ratio * 45) +
        '%"></i></div></div>'
      : "";
    priceReading.innerHTML =
      "<h3>" +
      esc(current.ticker || current.id.split(/[@:]/)[0]) +
      "</h3>" +
      (!session.active
        ? '<small title="' +
          esc(preciseWindow(session.window)) +
          '">Last window · ' +
          esc(dubaiSessionWindow(session.window, now)) +
          "</small>"
        : "") +
      readingRow(
        stats.count < stats.expected ? "Observed price range" : "Price range",
        price(stats.low) + "–" + price(stats.high),
      ) +
      volatility +
      spread;
    popup.position();
  }

  async function refresh() {
    const token = ++seq;
    try {
      const response = await api(
        "/api/v1/sessions?symbol=" + encodeURIComponent(current.id),
      );
      if (token !== seq) return;
      data = response;
    } catch (error) {
      if (token !== seq) return;
      data = { error: error.message };
    }
    if (popup.active()) renderDetails();
  }

  function update() {
    now = Date.now() / 1000;
    current = instrument();
    const tick = Math.floor(now / 60);
    const scope = [
      current.id,
      current.ticker,
      current.type,
      current.exchange,
      current.mic,
      current.mic_code,
    ].join("|");
    if (tick === lastMinute && scope === lastInstrument) return;
    const symbolChanged = lastInstrument !== scope;
    lastMinute = tick;
    lastInstrument = scope;
    sessions = sessionClock(now);
    clock.dateTime = iso(now);
    clock.textContent = dubaiTimeLabel(now);
    clock.title = dubaiDateLabel(now) + " · Dubai time";

    const active = sessions.filter(entry => entry.active);
    const { overlap, next } = regionalSessionSummary(sessions);
    let label;
    if (overlap) label = overlap.names.join(" + ") + " overlap";
    else if (active.length) label = active[0].name + " session";
    else if (next) label = "Next session · " + next.name + " " + clockTime(next.next.start, now);
    else label = "Between sessions";
    summary.textContent = label;
    for (const item of regionLabels) {
      const city = sessions.find(entry => entry.name === item.dataset.region);
      const isNext = next === city && !active.length;
      item.dataset.state = city.active ? "active" : isNext ? "next" : "idle";
      item.title = city.name + " FX · " + (city.active ? "Active until " + clockTime(city.window.end, now)
        : "Opens " + clockTime(city.next.start, now)) + " Dubai · " + sessionProfiles[city.name];
    }
    button.setAttribute("aria-label", label + ". Session details");

    if (popup.active()) {
      if (symbolChanged) {
        data = null;
        refresh();
      }
      renderDetails();
    }
  }

  button.onclick = (event) => {
    if (popup.active()) {
      popup.close(true);
      return;
    }
    update();
    data = null;
    selected = event.target.closest("[data-region]")?.dataset.region || sessions.find(entry => entry.active)?.name ||
      regionalSessionSummary(sessions).next?.name || cities[0];
    popup.open(button);
    renderDetails();
    cityButtons.find((city) => city.dataset.city === selected).focus();
    refresh();
    poll = setInterval(refresh, 5000);
  };
  panel.onclick = (event) => {
    if (event.target.closest("[data-close]")) {
      popup.close(true);
      return;
    }
    const city = event.target.closest("[data-city]");
    if (city) {
      selected = city.dataset.city;
      renderDetails();
    }
  };
  function syncClock() {
    clearTimeout(clockTimer);
    if (document.hidden) return;
    update();
    clockTimer = setTimeout(syncClock, 60000 - Date.now() % 60000);
  }
  update();
  syncClock();
  document.addEventListener("visibilitychange", syncClock);
  return {
    close: () => popup.close(),
    update,
    destroy() {
      popup.close();
      clearTimeout(clockTimer);
      document.removeEventListener("visibilitychange", syncClock);
    },
  };
}
