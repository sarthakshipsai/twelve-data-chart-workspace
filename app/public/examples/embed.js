import { createChart } from "../chart-engine/index.js";

const el = (id) => document.getElementById(id);
const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Dubai",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const datetime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Dubai",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
let minute, five, source, cursor, revision, timer;

function fiveMinute(rows) {
  const buckets = [];
  for (const bar of rows) {
    const time = Math.floor(bar.time / 300) * 300,
      prev = buckets.at(-1);
    if (!prev || prev.time !== time) buckets.push({ ...bar, time });
    else {
      prev.high = Math.max(prev.high, bar.high);
      prev.low = Math.min(prev.low, bar.low);
      prev.close = bar.close;
    }
  }
  if (rows[0]?.time > buckets[0]?.time) buckets.shift();
  return buckets;
}
function status(message) {
  el("status").textContent = message;
  for (const id of ["play", "step", "delivery"])
    el(id).disabled = !minute || cursor >= source.length;
}
function stop() {
  clearInterval(timer);
  timer = null;
  el("play").textContent = "Play at 1 bar/s";
}
function mount() {
  const options = {
    visibleBars: 50,
    formatTime: (t) => clock.format(1000 * t),
    formatInspectTime: (t) => datetime.format(1000 * t) + " Dubai",
  };
  minute = createChart(el("minute"), {
    ...options,
    key: "DEMO",
    intervalSeconds: 60,
  });
  five = createChart(el("five"), {
    ...options,
    key: "DEMO",
    intervalSeconds: 300,
  });
  cursor = Math.min(180, Math.floor(source.length / 2));
  revision = 1;
  minute.setHistory(source.slice(0, cursor), { revision });
  five.setHistory(fiveMinute(source.slice(0, cursor)), { revision });
  el("mount").textContent = "Unmount charts";
  status(
    "Sample through " +
      datetime.format(1000 * source[cursor - 1].time) +
      " Dubai. Zoom either chart independently.",
  );
}
function destroy() {
  stop();
  minute?.destroy();
  five?.destroy();
  minute = five = null;
  el("mount").textContent = "Mount charts";
  status("Both charts unmounted. Playback stopped.");
}
function deliver(reorder = false) {
  if (!minute || cursor >= source.length) return;
  const next = source.slice(cursor, cursor + (reorder ? 2 : 1));
  cursor += next.length;
  // Revise each candle independently. Deliver the newer candle first and replay
  // the exact same packet once so a harness can inspect deduplication.
  if (reorder && next.length === 2) {
    minute.updateBars([next[1]], { revision: revision + 2 });
    minute.updateBars([next[0]], { revision: revision + 1 });
    minute.updateBars([next[1]], { revision: revision + 2 });
    revision += 2;
  } else minute.updateBars(next, { revision: ++revision });
  const buckets = fiveMinute(source.slice(0, cursor));
  five.updateBars(buckets.slice(-2), { revision });
  if (cursor === source.length) stop();
  status(
    (reorder ? "Reversed delivery and duplicate applied. " : "") +
      "Through " +
      datetime.format(1000 * next.at(-1).time) +
      " Dubai · " +
      minute.getViewport().total +
      " minute candles.",
  );
}
el("step").onclick = () => deliver();
el("delivery").onclick = () => deliver(true);
el("play").onclick = () => {
  if (timer) return stop();
  timer = setInterval(deliver, 1000);
  el("play").textContent = "Pause";
};
el("mount").onclick = () => (minute ? destroy() : mount());
window.addEventListener("pagehide", (e) => {
  if (!e.persisted) destroy();
});
try {
  const res = await fetch("./example-minute.json");
  if (!res.ok) throw Error("The sample observation file could not load.");
  source = (await res.json()).candles;
  el("mount").disabled = false;
  mount();
} catch (e) {
  el("status").textContent = e.message;
}
