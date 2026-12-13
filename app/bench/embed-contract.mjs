// A customer site embeds a different-origin document that has only the public
// chart modules. Run against the installed browser with no provider or app server.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium, webkit } = require(process.env.PLAYWRIGHT_PATH || "playwright");
const bundle = new URL("../public/chart-engine/", import.meta.url);
const recording = new URL("../public/examples/example-minute.json", import.meta.url);
const prefix = "/vendor/market/v1/";
const unexpected = [];

async function serve(handler) {
  const server = createServer((req, res) => {
    handler(req, res).catch(() => { res.writeHead(500); res.end(); });
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, url: "http://127.0.0.1:" + server.address().port };
}

// This function executes in the embedded page as a normal ES module.
async function exercise(createChart) {
  const host = document.querySelector("section").attachShadow({ mode: "open" });
  const plot = document.createElement("div");
  plot.style.cssText = "width:320px;height:192px";
  host.append(plot);
  const { candles } = await (await fetch("./recording.json")).json();
  const paint = () => new Promise(requestAnimationFrame);
  let renders = 0;
  let inspected = null;
  const chart = createChart(plot, {
    key: "BTC/USD", intervalSeconds: 60, visibleBars: 12,
    onRender() { renders++; },
    onInspect(hit) { inspected = hit?.bar.time; },
  });
  const history = candles.slice(0, 36);
  chart.setHistory(history, { revision: 1 });
  await paint();
  const original = chart.getViewport();
  chart.pan(-6);
  await paint();
  const pinned = chart.getViewport().to;
  chart.updateBars([candles[36]], { revision: 2 });
  const held = chart.getViewport().to === pinned && pinned < original.to;
  chart.latest();
  chart.resize(280, 160, 2);
  await paint();
  const canvas = plot.querySelector("canvas");
  const pixels = [canvas.width, canvas.height];
  canvas.focus();
  canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  await paint();
  const keyboard = inspected === history.at(-1).time;
  const last = candles[36];
  const tick = { time: last.time + 61, price: last.close, id: "recorded-close" };
  const accepted = chart.pushTick(tick);
  const duplicateIgnored = !chart.pushTick(tick);
  const beforeDestroy = renders;
  chart.destroy();
  chart.destroy();
  await paint();
  await paint();
  return { held, pixels, keyboard, accepted, duplicateIgnored,
    cleaned: plot.childElementCount === 0, lateRender: renders !== beforeDestroy };
}

async function checkPriceGestures(page, embedded, safariEngine) {
  await embedded.evaluate(async (modulePath) => {
    const { createChart } = await import(modulePath);
    const root = document.querySelector("section").shadowRoot;
    const plot = root.firstElementChild;
    const { candles } = await (await fetch("./recording.json")).json();
    const chart = createChart(plot, { key: "BTC/USD", visibleBars: 12 });
    chart.setHistory(candles.slice(0, 36));
    window.priceFixture = { chart, plot };
    await new Promise(requestAnimationFrame);
  }, prefix + "index.js");
  const canvas = page.frameLocator("iframe").locator("canvas");
  const bounds = await canvas.boundingBox();
  assert.ok(bounds);
  async function state() {
    return embedded.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      const { chart } = window.priceFixture;
      const { left, top, width, height, domain } = chart.getFrame();
      const { from, to, bars } = chart.getViewport();
      return { left, top, width, height, domain,
        manual: chart.getPriceRange(), time: [from, to, bars] };
    });
  }
  const initial = await state();
  assert.equal(initial.manual, null);
  const span = ({ domain }) => domain.high - domain.low;
  const price = ({ domain, ...geometry }, y) =>
    domain.high - span({ domain }) * (y - geometry.top) / geometry.height;
  const center = {
    x: bounds.x + initial.left + initial.width / 2,
    y: bounds.y + initial.top + initial.height / 2,
  };
  const axis = { x: bounds.x + initial.left + initial.width + 10, y: center.y };
  const dy = Math.round(initial.height / 6);
  function stablePriceAnchor(before, after, y, label) {
    const drift = Math.abs(price(before, y) - price(after, y));
    assert.ok(drift < span(before) / before.height, label + " moved by more than a pixel");
  }
  function locked(before, next) {
    assert.deepEqual(next.domain, next.manual);
    assert.deepEqual(next.time, before.time);
  }
  async function drag(from, y) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x, y, { steps: 5 });
    await page.mouse.up();
  }

  await drag(axis, axis.y - dy);
  const stretched = await state();
  locked(initial, stretched);
  assert.ok(span(stretched) < span(initial), "drag the scale up to magnify");
  stablePriceAnchor(initial, stretched, center.y - bounds.y, "Axis drag anchor");

  const wheelY = bounds.y + initial.top + initial.height / 4;
  await page.mouse.move(axis.x, wheelY);
  await page.mouse.wheel(0, -120);
  await embedded.waitForFunction(({ low, high }) => {
    const range = window.priceFixture.chart.getPriceRange();
    return range && (range.low !== low || range.high !== high);
  }, stretched.manual, { timeout: 3000 });
  const wheeled = await state();
  locked(stretched, wheeled);
  assert.ok(span(wheeled) < span(stretched), "wheel up magnifies prices");
  stablePriceAnchor(stretched, wheeled, wheelY - bounds.y, "Axis wheel anchor");

  await drag(center, center.y + dy);
  const moved = await state();
  locked(wheeled, moved);
  assert.ok(moved.domain.low > wheeled.domain.low, "vertical drag moves plotted candles");
  assert.ok(Math.abs(span(moved) - span(wheeled)) < 1e-8, "vertical drag preserves magnification");
  await page.mouse.dblclick(axis.x, axis.y);
  const fitted = await state();
  assert.equal(fitted.manual, null);
  assert.deepEqual(fitted.domain, initial.domain);

  await canvas.focus();
  await page.keyboard.press("ArrowUp");
  const keyed = await state();
  locked(initial, keyed);
  assert.ok(keyed.domain.low < initial.domain.low);
  await page.keyboard.press("Shift+ArrowUp");
  const keyboardStretch = await state();
  locked(keyed, keyboardStretch);
  assert.ok(span(keyboardStretch) < span(keyed));
  await page.keyboard.press("0");
  assert.equal((await state()).manual, null);

  const cdp = safariEngine ? null : await page.context().newCDPSession(page);
  async function pinch(vertical) {
    const fingers = (distance) => [-1, 1].map(dir => ({
      x: Math.round(center.x + (vertical ? 0 : dir * distance)),
      y: Math.round(center.y + (vertical ? dir * distance : 0)),
    }));
    if (cdp) {
      const touch = (type, points) => cdp.send("Input.dispatchTouchEvent", {
        type, touchPoints: points.map((point, i) => ({ ...point, id: i + 1 })),
      });
      await touch("touchStart", fingers(24));
      await touch("touchMove", fingers(48));
      await touch("touchEnd", []);
      return;
    }
    // Playwright exposes only single-touch input on WebKit. Exercise its touch
    // pointer routing in the live canvas with the equivalent two contacts.
    await canvas.evaluate((element, { start, end, origin }) => {
      const rect = element.getBoundingClientRect();
      function dispatch(type, points) {
        points.forEach(({ x, y }, i) => element.dispatchEvent(new PointerEvent(type, {
          pointerId: i + 20, pointerType: "touch", button: 0, bubbles: true,
          clientX: x - origin.x + rect.left,
          clientY: y - origin.y + rect.top,
        })));
      }
      dispatch("pointerdown", start);
      dispatch("pointermove", end);
      dispatch("pointerup", end);
    }, { start: fingers(24), end: fingers(48), origin: bounds });
  }
  await pinch(true);
  const pinched = await state();
  locked(initial, pinched);
  assert.ok(span(pinched) < span(initial), "vertical pinch magnifies price");
  stablePriceAnchor(initial, pinched, center.y - bounds.y, "Vertical pinch center");
  await pinch(false);
  const horizontal = await state();
  assert.deepEqual(horizontal.manual, pinched.manual);
  assert.ok(horizontal.time[2] < pinched.time[2], "horizontal pinch magnifies time");
  await cdp?.detach();

  await embedded.evaluate(async () => {
    const { chart } = window.priceFixture;
    const before = chart.getPriceRange();
    chart.resize(282, 164, 2);
    await new Promise(requestAnimationFrame);
    if (chart.getFrame().domain.low !== before.low) throw Error("Resize lost manual price scale");
    chart.setSeries({ intervalSeconds: 300 });
    if (chart.getPriceRange() !== null) throw Error("Interval carried over manual price scale");
    chart.destroy();
    delete window.priceFixture;
  });
}

const guest = await serve(async (req, res) => {
  const path = req.url;
  if (path === "/desk/chart.html") {
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'");
    res.setHeader("Content-Type", "text/html");
    return res.end('<section></section><output></output><script type="module" src="./customer.js"></script>');
  }
  if (path === "/desk/customer.js") {
    res.setHeader("Content-Type", "text/javascript");
    return res.end('import { createChart } from "' + prefix + 'index.js";\n' +
      exercise.toString() + '\ndocument.querySelector("output").textContent = JSON.stringify(await exercise(createChart));');
  }
  if (path === "/desk/recording.json") {
    res.setHeader("Content-Type", "application/json");
    return res.end(await readFile(recording));
  }
  if (path.startsWith(prefix) && /^[a-z-]+\.js$/.test(path.slice(prefix.length))) {
    res.setHeader("Content-Type", "text/javascript");
    return res.end(await readFile(new URL(path.slice(prefix.length), bundle)));
  }
  unexpected.push(path);
  res.writeHead(404); res.end();
});
const customer = await serve(async (_req, res) => {
  res.setHeader("Content-Type", "text/html");
  res.end('<iframe width="600" height="360" sandbox="allow-scripts allow-same-origin" src="' +
    guest.url + '/desk/chart.html"></iframe>');
});
try {
  const safariEngine = process.env.QA_BROWSER === "webkit";
  const browser = safariEngine ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({ hasTouch: true });
    const errors = [];
    page.on("pageerror", err => errors.push(err.message));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if ([guest.url, customer.url].includes(url.origin)) return route.continue();
      unexpected.push(url.origin);
      return route.abort();
    });
    await page.goto(customer.url);
    const result = page.frameLocator("iframe").locator("output");
    await result.filter({ hasText: "lateRender" }).waitFor({ timeout: 10000 });
    assert.deepEqual(await result.evaluate(el => JSON.parse(el.textContent)), {
      held: true, pixels: [560, 320], keyboard: true, accepted: true, duplicateIgnored: true,
      cleaned: true, lateRender: false,
    });
    const embedded = page.frames().find(frame => frame.parentFrame() === page.mainFrame());
    assert.equal(new URL(embedded.url()).origin, guest.url);
    assert.notEqual(new URL(page.url()).origin, guest.url);
    await checkPriceGestures(page, embedded, safariEngine);
    assert.deepEqual(errors, []);
    assert.deepEqual(unexpected, []);
    console.log((safariEngine ? "WebKit" : "Chrome") + " passed the external embed contract. Two HTTP origins, nested module path, Shadow DOM, history, live update, price-axis drag and wheel, vertical pan, reset, keyboard, touch pinch, resize, duplicate and teardown. Zero upstream requests.");
  } finally {
    await browser.close();
  }
} finally {
  await Promise.all([guest, customer].map(({ server }) => new Promise(resolve => server.close(resolve))));
}
