const clamp = (n, low, high) => Math.min(high, Math.max(low, n));

export function bindChartInput(
  canvas,
  { frame, move, exit, select, pan, panBetween, zoom, step, clear, latest,
    panPrice, zoomPrice, fitPrice, manualPrice },
) {
  const view = canvas.ownerDocument.defaultView;
  const controller = new view.AbortController();
  const pointers = new Map();
  let gesture = null,
    wheelZoom = 0,
    wheelPan = 0;

  function point(event) {
    const bounds = canvas.getBoundingClientRect();
    return {
      x:
        ((event.clientX - bounds.left) * canvas.clientWidth) /
        (bounds.width || 1),
      y:
        ((event.clientY - bounds.top) * canvas.clientHeight) /
        (bounds.height || 1),
    };
  }
  function contains(plot, { x, y }) {
    return (
      plot &&
      x >= plot.left &&
      x <= plot.left + plot.width &&
      y >= plot.top &&
      y <= plot.top + plot.height
    );
  }
  const fractionAt = (plot, x) => clamp((x - plot.left) / plot.width, 0, 1);
  const heightAt = (plot, y) => clamp((y - plot.top) / plot.height, 0, 1);
  function priceAxis(plot, {x, y}) {
    return plot && x > plot.left + plot.width && x <= canvas.clientWidth
      && y >= plot.top && y <= plot.top + plot.height;
  }
  function elapsedDrag(plot, x) {
    if (plot.timeMode !== "elapsed" || !panBetween) return false;
    const from = fractionAt(plot, gesture.x),
      to = fractionAt(plot, x);
    panBetween(from, to, gesture.anchorTime);
    gesture.x = x;
    return true;
  }
  function pinch() {
    const [a, b] = pointers.values();
    return {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      vertical: Math.abs(b.y - a.y) > 1.35 * Math.abs(b.x - a.x),
      distance: Math.max(12, Math.hypot(b.x - a.x, b.y - a.y)),
    };
  }
  function listen(type, fn, options) {
    canvas.addEventListener(type, fn, {
      signal: controller.signal,
      ...options,
    });
  }
  listen("pointerdown", (event) => {
    if (event.button !== 0 || pointers.size >= 2) return;
    const position = point(event),
      plot = frame();
    const onAxis = priceAxis(plot, position);
    if ((!contains(plot, position) && !onAxis) ||
        (pointers.size && (onAxis || gesture.axis))) return;
    pointers.set(event.pointerId, position);
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      /* A synthetic pointer can exist without native capture. */
    }
    if (pointers.size === 2) {
      gesture = { ...pinch(), dragged: true, remainder: 0 };
      gesture.anchorTime = plot.elapsedTimeAt(gesture.x);
      exit();
    } else {
      gesture = {
        ...position,
        axis: onAxis,
        priceAnchor: heightAt(plot, position.y),
        dragged: false,
        remainder: 0,
        anchorTime: plot.elapsedTimeAt(position.x),
      };
      if (event.pointerType === "mouse") canvas.focus({ preventScroll: true });
    }
  });

  listen("pointermove", (event) => {
    const plot = frame(),
      position = point(event);
    if (!plot) return;
    if (!pointers.has(event.pointerId)) {
      if (!pointers.size && event.pointerType !== "touch") {
        const onAxis = priceAxis(plot, position);
        canvas.style.cursor = onAxis ? "ns-resize" : "crosshair";
        if (onAxis) exit();
        else move(position);
      }
      return;
    }
    pointers.set(event.pointerId, position);
    if (pointers.size === 2) {
      const current = pinch();
      if (gesture.vertical) {
        zoomPrice(current.distance / gesture.distance, heightAt(plot, gesture.y));
        panPrice((current.y - gesture.y) / plot.height);
        gesture.distance = current.distance;
        gesture.y = current.y;
        return;
      }
      const anchor = fractionAt(plot, gesture.x);
      const factor = gesture.distance / current.distance;
      if (
        Math.abs(Math.log(factor)) >= 0.015 &&
        zoom(factor, anchor, gesture.anchorTime)
      )
        gesture.distance = current.distance;
      if (elapsedDrag(plot, current.x)) return;
      gesture.remainder += gesture.x - current.x;
      gesture.x = current.x;
    } else {
      if (
        !gesture.dragged &&
        Math.hypot(position.x - gesture.x, position.y - gesture.y) < 4
      )
        return;
      const dy = position.y - gesture.y;
      if (!gesture.dragged) {
        gesture.movePrice = manualPrice() || Math.abs(dy) > Math.abs(position.x - gesture.x);
      }
      gesture.dragged = true;
      exit();
      gesture.y = position.y;
      if (gesture.axis) {
        zoomPrice(Math.exp(clamp(-dy * 2.8 / plot.height, -3, 3)), gesture.priceAnchor);
        return;
      }
      if (gesture.movePrice && dy) panPrice(dy / plot.height);
      if (elapsedDrag(plot, position.x)) return;
      gesture.remainder += gesture.x - position.x;
      gesture.x = position.x;
    }
    const bars = Math.trunc(gesture.remainder / (plot.step || 1));
    if (bars) {
      pan(bars);
      gesture.remainder -= bars * plot.step;
    }
  });

  function release(event, cancelled) {
    if (!pointers.has(event.pointerId)) return;
    const position = point(event);
    const tap =
      !cancelled &&
      pointers.size === 1 &&
      !gesture.dragged && !gesture.axis &&
      Math.hypot(position.x - gesture.x, position.y - gesture.y) < 4;
    pointers.delete(event.pointerId);
    gesture = pointers.size
      ? { ...pointers.values().next().value, dragged: true, movePrice: manualPrice(), remainder: 0 }
      : null;
    if (gesture) gesture.anchorTime = frame()?.elapsedTimeAt(gesture.x);
    if (tap) select(position);
  }
  listen("pointerup", (event) => release(event, false));
  listen("pointercancel", (event) => release(event, true));
  listen("lostpointercapture", (event) => release(event, true));
  listen("pointerleave", () => {
    if (!pointers.size) {
      canvas.style.cursor = "crosshair";
      exit();
    }
  });
  listen("dblclick", (event) => {
    if (priceAxis(frame(), point(event))) {
      event.preventDefault();
      fitPrice();
    }
  });
  listen("blur", exit);
  listen(
    "wheel",
    (event) => {
      const plot = frame(),
        position = point(event);
      const onAxis = priceAxis(plot, position);
      if ((!contains(plot, position) && !onAxis) || (!event.deltaX && !event.deltaY)) return;
      event.preventDefault();
      const multiplier =
        event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? plot.height : 1;
      if (onAxis) {
        zoomPrice(Math.exp(-clamp(event.deltaY * multiplier, -360, 360) * 0.0025), heightAt(plot, position.y));
      } else if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        const pixels = (event.deltaX || event.deltaY) * multiplier;
        if (plot.timeMode === "elapsed" && panBetween) {
          if (Math.sign(pixels) !== Math.sign(wheelPan)) wheelPan = 0;
          wheelPan = clamp(wheelPan + pixels / plot.width, -0.5, 0.5);
          if (panBetween(0.5, 0.5 - wheelPan)) wheelPan = 0;
        } else {
          const bars = Math.max(
            1,
            Math.round(Math.abs(pixels) / Math.max(1, plot.step)),
          );
          pan(Math.sign(pixels) * bars);
        }
      } else {
        const amount = clamp(event.deltaY * multiplier, -360, 360);
        const anchor = fractionAt(plot, position.x);
        if (Math.sign(amount) !== Math.sign(wheelZoom)) wheelZoom = 0;
        wheelZoom = clamp(wheelZoom + amount, -360, 360);
        if (zoom(Math.exp(wheelZoom * 0.0025), anchor)) wheelZoom = 0;
      }
      exit();
    },
    { passive: false },
  );
  listen("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    switch (event.key) {
      case "ArrowLeft":
        event.shiftKey ? pan(-5) : step(-1);
        break;
      case "ArrowRight":
        event.shiftKey ? pan(5) : step(1);
        break;
      case "+":
      case "=":
        zoom(0.8);
        break;
      case "-":
      case "_":
        zoom(1.25);
        break;
      case "Home":
        latest();
        break;
      case "ArrowUp":
        event.shiftKey ? zoomPrice(1.25, 0.5) : panPrice(-0.1);
        break;
      case "ArrowDown":
        event.shiftKey ? zoomPrice(0.8, 0.5) : panPrice(0.1);
        break;
      case "0":
        fitPrice();
        break;
      case "Enter":
      case " ":
        select();
        break;
      case "Escape":
        clear();
        break;
      default:
        return;
    }
    event.preventDefault();
  });

  return () => {
    controller.abort();
    for (const id of pointers.keys())
      if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    pointers.clear();
    gesture = null;
  };
}
