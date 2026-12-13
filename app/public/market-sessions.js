const minute = 60;
const hour = 60 * minute;
const day = 24 * hour;
export const marketTimeZone = "Asia/Dubai";
const newYork = "America/New_York";

// Weekday FX reference windows (local wall-clock hours).
// https://www.forex.com/en-uk/trading-guides/forex-market-hours/
const centres = [
  ["Sydney", "Australia/Sydney", 7, 16],
  ["Tokyo", "Asia/Tokyo", 9, 18],
  ["London", "Europe/London", 8, 16],
  ["New York", newYork, 8, 17],
];
const wallFormatters = new Map(
  [...centres.map(([, zone]) => zone), marketTimeZone].map((timeZone) => [
    timeZone,
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }),
  ]),
);
function wallTime(seconds, zone) {
  const parts = Object.fromEntries(
    wallFormatters
      .get(zone)
      .formatToParts(seconds * 1000)
      .map((p) => [p.type, p.value]),
  );
  return (
    Date.UTC(
      +parts.year,
      +parts.month - 1,
      +parts.day,
      +parts.hour,
      +parts.minute,
    ) / 1000
  );
}
function localDay(time, zone) {
  return Math.floor(wallTime(time, zone) / day) * day;
}
function weekday(date) {
  return new Date(date * 1000).getUTCDay();
}
function localWindow(date, zone, open, close) {
  // These windows occur outside the hours that can repeat or disappear on a DST change.
  const probe = date + 12 * hour;
  const offset = wallTime(probe, zone) - probe;
  return {
    start: date + open * hour - offset,
    end: date + close * hour - offset,
  };
}
export function sessionClock(now) {
  return centres.map(([name, zone, open, close]) => {
    const today = localDay(now, zone);
    const windows = [];
    for (let offset = -3; offset <= 4; offset++) {
      const date = today + offset * day;
      if (weekday(date) === 0 || weekday(date) === 6) continue;
      windows.push(localWindow(date, zone, open, close));
    }
    const current = windows.find((w) => w.start <= now && now < w.end);
    return {
      name,
      zone,
      active: Boolean(current),
      window: current || windows.findLast((w) => w.end <= now),
      next: windows.find((w) => w.start > now),
    };
  });
}

export function regionalSessionSummary(sessions) {
  const active = sessions.filter((session) => session.active);
  const next = sessions
    .filter((session) => !session.active && session.next)
    .reduce(
      (earliest, session) =>
        !earliest || session.next.start < earliest.next.start
          ? session
          : earliest,
      null,
    );
  return {
    overlap:
      active.length > 1
        ? {
            names: active.map((session) => session.name),
            end: Math.min(...active.map((session) => session.window.end)),
          }
        : null,
    next,
  };
}

// Nasdaq and NYSE share this published cash-equity calendar for these years.
// https://www.nasdaq.com/market-activity/stock-market-holiday-schedule
// https://www.nyse.com/trade/hours-calendars
const equityCalendars = {
  2026: {
    holidays: new Set([
      "01-01",
      "01-19",
      "02-16",
      "04-03",
      "05-25",
      "06-19",
      "07-03",
      "09-07",
      "11-26",
      "12-25",
    ]),
    early: new Set(["11-27", "12-24"]),
  },
  2027: {
    holidays: new Set([
      "01-01",
      "01-18",
      "02-15",
      "03-26",
      "05-31",
      "06-18",
      "07-05",
      "09-06",
      "11-25",
      "12-24",
    ]),
    early: new Set(["11-26"]),
  },
};
const equityVenues = {
  XNAS: "Nasdaq",
  XNGS: "Nasdaq",
  XNCM: "Nasdaq",
  XNMS: "Nasdaq",
  XNYS: "NYSE",
  ARCX: "NYSE Arca",
  XASE: "NYSE American",
  NASDAQ: "Nasdaq",
  "NASDAQ STOCK MARKET": "Nasdaq",
  "NASDAQ GLOBAL SELECT MARKET": "Nasdaq",
  "NASDAQ GLOBAL MARKET": "Nasdaq",
  "NASDAQ CAPITAL MARKET": "Nasdaq",
  NYSE: "NYSE",
  "NEW YORK STOCK EXCHANGE": "NYSE",
  "NYSE ARCA": "NYSE Arca",
  "NYSE AMERICAN": "NYSE American",
};

function calendarDate(date) {
  const [year, ...monthAndDay] = new Date(date * 1000)
    .toISOString()
    .slice(0, 10)
    .split("-");
  const calendar = equityCalendars[year];
  const key = monthAndDay.join("-");
  return (
    calendar && {
      holiday: calendar.holidays.has(key),
      early: calendar.early.has(key),
    }
  );
}

function equitySchedule(now, venue) {
  const label = venue + " regular session";
  const today = localDay(now, newYork);
  const calendar = calendarDate(today);
  if (!calendar) return { label, state: "unavailable" };
  for (let offset = 0; offset < 8; offset++) {
    const date = today + offset * day;
    if (weekday(date) === 0 || weekday(date) === 6) continue;
    const trading = calendarDate(date);
    if (!trading) break;
    if (trading.holiday) continue;
    const window = localWindow(date, newYork, 9.5, trading.early ? 13 : 16);
    if (now < window.end)
      return {
        label,
        state: now >= window.start ? "open" : "closed",
        holiday: calendar.holiday,
        window,
      };
  }
  return { label, state: "closed", holiday: calendar.holiday };
}

function forexSchedule(now) {
  const today = localDay(now, newYork);
  const sunday = today - weekday(today) * day;
  // Spot FX is decentralized. These are the usual Sunday–Friday reference hours.
  // https://www.forex.com/en-us/help-and-support/market-trading-hours/
  const evening = (date) => localWindow(date, newYork, 17, 17).start;
  const start = evening(sunday);
  const end = evening(sunday + 5 * day);
  return {
    label: "Typical spot FX",
    state: start <= now && now < end ? "open" : "closed",
    window:
      now < end
        ? { start, end }
        : { start: evening(sunday + 7 * day), end: evening(sunday + 12 * day) },
  };
}

const derivative = /\b(?:future|futures|option|options|perpetual|perpetuals|cfd|cfds)\b/i;
const spotCrypto = (type) => /(?:crypto|digital currency)/i.test(type) && !/\b(?:fund|etf|trust)\b/i.test(type);

export function cashWeekdayMarket(instrument) {
  const { exchange = "", type = "", id: listing, symbol, ticker: instrumentTicker, mic, mic_code: micCode } = instrument ?? {};
  if (derivative.test(type) || spotCrypto(type)) return null;
  const id = String(listing || symbol || "");
  const ticker = String(instrumentTicker || id).split(/[@:]/)[0];
  const qualified = id.match(/[@:](.+)$/)?.[1];
  const venueCode = String(
    qualified ||
    mic ||
    micCode ||
    exchange
  )
    .trim()
    .toUpperCase();
  if (
    /forex|physical currency/i.test(type) &&
    /^[a-z]{3}\/[a-z]{3}$/i.test(ticker) &&
    !/(?:^|\/)X(?:AU|AG|PD|PT|TI|BR|NG)(?:\/|$)/i.test(ticker)
  )
    return "forex";
  if (
    Object.hasOwn(equityVenues, venueCode) &&
    /stock|share|equity|etf|exchange[- ]traded|reit|receipt|closed[- ]end/i.test(
      type,
    )
  )
    return equityVenues[venueCode];
  return null;
}

export function instrumentSession(now, instrument) {
  const { type = "", exchange = "" } = instrument ?? {};
  if (!derivative.test(type) && spotCrypto(type)) return { label: "Crypto spot", state: "continuous" };
  const market = cashWeekdayMarket(instrument);
  if (market === "forex") return forexSchedule(now);
  if (market) return equitySchedule(now, market);
  return { label: exchange || "Trading hours", state: "unavailable" };
}

const dubaiFormat = (options) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: marketTimeZone, ...options });
const dubaiDate = dubaiFormat({
  weekday: "short",
  day: "numeric",
  month: "short",
});
const dubaiWeekday = dubaiFormat({ weekday: "short" });
const dubaiTime = dubaiFormat({
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
export const dubaiDateLabel = (time) => dubaiDate.format(time * 1000);
export const dubaiTimeLabel = (time) => dubaiTime.format(time * 1000);

export function dubaiScheduleTime(time, now) {
  return localDay(time, marketTimeZone) === localDay(now, marketTimeZone)
    ? dubaiTimeLabel(time)
    : dubaiWeekday.format(time * 1000) + " " + dubaiTimeLabel(time);
}

export function dubaiSessionWindow(window, now) {
  const { start, end } = window;
  const overnight =
    localDay(start, marketTimeZone) !== localDay(end, marketTimeZone);
  const endLabel = overnight ? dubaiWeekday.format(end * 1000) + " " : "";
  return dubaiScheduleTime(start, now) + "–" + endLabel + dubaiTimeLabel(end);
}
export function sessionStats(rows, window, now) {
  if (!window) return null;
  const until = Math.min(window.end, now);
  const bars = rows.filter(
    (b) => b.time >= window.start && b.time + 60 <= until,
  );
  if (!bars.length) return null;
  const recent = bars.slice(-30);
  const previous = rows
    .filter((b) => b.time < window.start)
    .slice(-recent.length);
  const meanRange = (a) =>
    a.reduce((n, b) => n + (b.high - b.low) / b.open, 0) / a.length;
  const baseline = meanRange(previous);
  const low = Math.min(...bars.map((b) => b.low)),
    high = Math.max(...bars.map((b) => b.high));
  return {
    low,
    high,
    rangePct: (100 * (high - low)) / bars[0].open,
    changePct: 100 * (bars.at(-1).close / bars[0].open - 1),
    count: bars.length,
    expected: Math.floor((until - window.start) / 60),
    from: bars[0].time,
    to: bars.at(-1).time,
    comparisonCount: recent.length,
    ratio:
      recent.length >= 5 && previous.length === recent.length && baseline > 0
        ? meanRange(recent) / baseline
        : null,
  };
}
export function quoteDetails(tick) {
  const number = (x) =>
    x == null || String(x).trim() === "" || !Number.isFinite(Number(x))
      ? null
      : Number(x);
  const bid = number(tick.bid),
    ask = number(tick.ask),
    volume = number(tick.day_volume);
  const valid = bid > 0 && ask >= bid;
  return {
    time: Number(tick.timestamp),
    bid: valid ? bid : null,
    ask: valid ? ask : null,
    spreadBps: valid ? (20000 * (ask - bid)) / (ask + bid) : null,
    dayVolume: volume >= 0 ? volume : null,
  };
}

const shadingCache = new Map();
export function insideSession(time, name) {
  const i = centres.findIndex((c) => c[0] === name);
  if (i < 0) return false;
  const utcHour = Math.floor(time / hour),
    key = i + "|" + utcHour;
  if (shadingCache.has(key)) return shadingCache.get(key);
  const [, zone, open, close] = centres[i];
  const local = new Date(wallTime(utcHour * hour, zone) * 1000);
  const inside =
    local.getUTCDay() > 0 &&
    local.getUTCDay() < 6 &&
    local.getUTCHours() >= open &&
    local.getUTCHours() < close;
  if (shadingCache.size > 4096) shadingCache.clear();
  shadingCache.set(key, inside);
  return inside;
}
