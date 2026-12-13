// Keep child popovers inside their dialog or parent popover so they can appear
// above clips and remain interactive when the rest of the document is inert.
const openFlyouts = [];

function closeOutside(target) {
  for (const popup of [...openFlyouts].reverse()) {
    if (popup.contains(target)) break;
    popup.close();
  }
}

function positionAll() {
  for (const popup of [...openFlyouts]) popup.position();
}

document.addEventListener("pointerdown", (event) => closeOutside(event.target));
document.addEventListener("keydown", (event) => {
  const popup = openFlyouts.at(-1);
  if (event.key !== "Escape" || !popup) return;
  event.preventDefault();
  event.stopPropagation();
  popup.close(true);
}, true);
document.addEventListener("close", (event) => {
  if (!(event.target instanceof HTMLDialogElement) || event.target.open) return;
  for (const popup of [...openFlyouts].reverse())
    if (event.target.contains(popup.active())) popup.close();
}, true);
window.addEventListener("resize", positionAll);
document.addEventListener("scroll", positionAll, true);
window.visualViewport?.addEventListener("resize", positionAll);
window.visualViewport?.addEventListener("scroll", positionAll);

export function flyout(element, afterClose = () => {}) {
  let anchor;
  const nativePopover = typeof element.showPopover === "function";
  const isOpen = () => nativePopover
    ? element.matches(":popover-open")
    : element.classList.contains("flyoutOpen");
  if (!nativePopover) element.hidden = true;

  function position() {
    if (!anchor) return;
    if (!isOpen() || !anchor.getClientRects().length) return close();

    const rect = anchor.getBoundingClientRect();
    const viewport = window.visualViewport;
    const margin = 8;
    const left = (viewport?.offsetLeft ?? 0) + margin;
    const right = left + (viewport?.width ?? document.documentElement.clientWidth) - 2 * margin;
    const top = (viewport?.offsetTop ?? 0) + margin;
    const bottom = top + (viewport?.height ?? innerHeight) - 2 * margin;
    const below = bottom - rect.bottom - margin;
    const above = rect.top - margin - top;
    const flip = below < 230 && above > below;
    element.style.maxWidth = Math.max(0, right - left) + "px";
    element.style.maxHeight = Math.max(0, Math.min(bottom - top, flip ? above : below)) + "px";
    element.style.top = Math.min(
      bottom,
      Math.max(top, flip ? rect.top - element.offsetHeight - margin : rect.bottom + margin),
    ) + "px";
    element.style.left = Math.max(left, Math.min(rect.left, right - element.offsetWidth)) + "px";
  }

  function close(restore = false) {
    if (!anchor) return;
    const index = openFlyouts.indexOf(popup);
    if (index !== -1) {
      for (const child of openFlyouts.slice(index + 1).reverse()) child.close();
      openFlyouts.splice(index, 1);
    }
    const previous = anchor;
    anchor = null;
    if (isOpen()) {
      if (nativePopover) element.hidePopover();
      else {
        element.classList.remove("flyoutOpen");
        element.hidden = true;
      }
    }
    previous.setAttribute("aria-expanded", "false");
    if (restore) previous.focus({ preventScroll: true });
    afterClose();
  }

  function open(button) {
    if (anchor !== button) {
      close();
      closeOutside(button);
      anchor = button;
      openFlyouts.push(popup);
    }
    if (!isOpen()) {
      if (nativePopover) element.showPopover();
      else {
        element.hidden = false;
        element.classList.add("flyoutOpen");
      }
    }
    button.setAttribute("aria-expanded", "true");
    position();
  }

  const popup = {
    open,
    close,
    position,
    active: () => anchor,
    contains: (target) => element.contains(target) || anchor?.contains(target),
  };
  element.addEventListener("toggle", () => { if (!isOpen()) close(); });
  return popup;
}
