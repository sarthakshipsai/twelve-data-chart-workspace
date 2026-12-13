import assert from "node:assert/strict";
import test from "node:test";
import { chartColors, renderChart } from "../public/chart-engine/renderer.js";
import { createChart, createChartCore } from "../public/chart-engine/index.js";

function environment() {
  const frames = new Map(),
    observers = new Set();
  const resolution = new EventTarget();
  const window = Object.assign(new EventTarget(), {
    AbortController,
    devicePixelRatio: 2,
    requestAnimationFrame(work) {
      const id = Symbol();
      frames.set(id, work);
      return id;
    },
    cancelAnimationFrame(id) {
      frames.delete(id);
    },
    matchMedia: () => resolution,
    ResizeObserver: class {
      observe() {
        observers.add(this);
      }
      disconnect() {
        observers.delete(this);
      }
    },
  });
  const document = {
    defaultView: window,
    createElement: (tag) => new Element(tag),
  };
  class Element extends EventTarget {
    ownerDocument = document;
    attributes = new Map();
    style = {};
    children = [];
    clientWidth = 400;
    clientHeight = 250;
    width = 300;
    height = 150;
    getContext() {
      return new Proxy(
        {},
        {
          get(_, key) {
            if (key === "measureText")
              return (text) => ({ width: 6 * String(text).length });
            return () => {};
          },
        },
      );
    }
    constructor(localName) {
      super();
      this.localName = localName;
    }
    setAttribute(name, value) {
      this.attributes.set(name, value);
    }
    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    }
    hasAttribute(name) {
      return this.attributes.has(name);
    }
    removeAttribute(name) {
      this.attributes.delete(name);
    }
    getClientRects() {
      return [{ width: this.clientWidth, height: this.clientHeight }];
    }
    getBoundingClientRect() {
      return { left: 0, top: 0, ...this.getClientRects()[0] };
    }
    append(...children) {
      for (const node of children) {
        this.children.push(node);
        node.parent = this;
      }
    }
    remove() {
      this.parent.children.splice(this.parent.children.indexOf(this), 1);
    }
    focus() {}
  }
  return {
    create: document.createElement,
    pending: () => frames.size,
    observed: () => observers.size,
    ratioChanged: () => resolution.dispatchEvent(new Event("change")),
    windowResized: () => window.dispatchEvent(new Event("resize")),
    draw() {
      for (const [id, fn] of [...frames]) {
        frames.delete(id);
        fn();
      }
    },
  };
}

const candles = Array.from({ length: 40 }, (_, i) => ({
  time: i * 60,
  open: 40 + i,
  close: 41 + i,
  high: 43 + i,
  low: 39 + i,
}));

function key(canvas, key, shiftKey = false) {
  canvas.dispatchEvent(
    Object.assign(new Event("keydown", { cancelable: true }), {
      key,
      shiftKey,
    }),
  );
}

test("Canvas instances keep independent state and coalesce paints until the next frame", () => {
  const platform = environment(),
    a = platform.create("div"),
    b = platform.create("div");
  let painted = 0;
  const left = createChart(a, { visibleBars: 15, onRender: () => painted++ });
  const right = createChart(b, { visibleBars: 10 });
  left.setHistory(candles);
  right.setHistory(candles.slice(3));
  left.pushTick({ time: 2401, price: 90, id: "latest" });
  assert.equal(left.pushTick({ time: 2401, price: 90, id: "latest" }), false);
  assert.equal(platform.pending(), 2);
  platform.draw();
  assert.equal(painted, 1);
  assert.equal(left.getFrame().bars.at(-1).close, 90);
  assert.equal(right.getFrame().bars.at(-1).close, 80);
  assert.equal(left.getViewport().bars, 15);
  assert.equal(right.getViewport().bars, 10);
  assert.equal(a.children[0].children[0].width, 800);
  left.destroy();
  right.destroy();
});

test("keyboard inspection pins an actual candle and can be intercepted by a drawing tool", () => {
  const platform = environment(),
    canvas = platform.create("canvas");
  let inspected, selected;
  let intercept = true;
  const chart = createChart(canvas, {
    onInspect: (hit) => {
      inspected = hit;
    },
    onSelect: (hit) => {
      selected = hit;
      return !intercept;
    },
  });
  chart.setHistory(candles);
  platform.draw();
  key(canvas, "ArrowLeft");
  platform.draw();
  assert.equal(inspected.bar.time, 38 * 60);
  key(canvas, "Enter");
  assert.equal(selected.bar.time, 38 * 60);
  assert.equal(inspected.pinned, false);
  intercept = false;
  key(canvas, "Enter");
  platform.draw();
  assert.equal(inspected.pinned, true);
  key(canvas, "Escape");
  platform.draw();
  assert.equal(inspected, null);
  chart.destroy();
});

test("destroy cancels drawing and disconnects the canvas, keyboard, resize and resolution listeners", () => {
  const platform = environment(),
    host = platform.create("div");
  let painted = 0;
  const chart = createChart(host, { onRender: () => painted++ });
  chart.setHistory(candles);
  const canvas = host.children[0].children[0];
  assert.throws(() => createChart(canvas), /already belongs/);
  assert.equal(platform.pending(), 1);
  assert.equal(platform.observed(), 1);
  chart.destroy();
  chart.destroy();
  platform.windowResized();
  platform.ratioChanged();
  key(canvas, "+");
  assert.equal(platform.pending(), 0);
  assert.equal(platform.observed(), 0);
  assert.equal(host.children.length, 0);
  assert.equal(chart.getViewport(), null);
  assert.deepEqual(chart.getBars(), []);
  assert.equal(chart.setHistory(candles), false);
  assert.equal(painted, 0);
});

test("elapsed line and area render market segments without bridging a missing interval", () => {
  const core = createChartCore({ timeMode: "elapsed" });
  core.setHistory(
    [0, 60, 300, 360].map((time, i) => ({ ...candles[i], time })),
  );
  const frame = core.getFrame({ left: 8, top: 10, width: 400, height: 200 });
  const colors = { ...chartColors, accent: "trace", grid: "grid" };
  const expected = [
    [frame.xAt(0), frame.xAt(1)],
    [frame.xAt(2), frame.xAt(3)],
  ];
  for (const style of ["line", "area"]) {
    let path;
    const strokes = [],
      fills = [];
    const drawing = {
      beginPath() {
        path = [];
      },
      moveTo(x) {
        path.push(x);
      },
      lineTo(x) {
        path.push(x);
      },
      stroke() {
        if (this.strokeStyle === colors.accent) strokes.push([...path]);
      },
      fill() {
        fills.push([...path]);
      },
      measureText: () => ({ width: 15 }),
      createLinearGradient: () => ({ addColorStop() {} }),
    };
    const ctx = new Proxy(drawing, {
      get: (self, field) => self[field] ?? (() => {}),
    });
    renderChart(
      ctx,
      frame,
      { width: 480, height: 230 },
      {
        theme: colors,
        formatPrice: String,
        formatTime: String,
        style,
        showLastPrice: false,
      },
    );
    assert.deepEqual(strokes, expected);
    assert.deepEqual(
      fills,
      style === "line" ? [] : expected.map(([a, b]) => [a, b, b, a]),
    );
  }
});
