import { browserPrefs, icon } from "./shared.js";

export function mountChartDock({ onChange }) {
  const byId = (id) => document.getElementById(id);
  const dock = byId("chartDock");
  const content = byId("dockContent");
  const sheet = byId("toolSheet");
  const switcher = byId("dockSwitch");
  const closer = byId("closeAnalyst");
  const wide = matchMedia("(min-width: 560px)");
  const tabs = { analyst: byId("askQuick"), details: byId("inspectToggle") };
  const panes = { analyst: byId("chartAnalyst"), details: byId("inspector") };
  let current = null;
  let returnFocus = null;

  tabs.analyst.innerHTML =
    '<img class="analystMark" src="/mark.svg" alt="" width="16" height="16" /><span>Twelve Analyst</span>';
  tabs.details.innerHTML = icon("table") + "<span>Details</span>";
  closer.setAttribute("aria-label", "Close chart panel");
  closer.title = "Close panel";
  switcher.append(closer);

  function mount(parent, child) {
    if (child.parentElement !== parent) parent.append(child);
  }
  function render() {
    const modal = Boolean(current) && !wide.matches;
    if (sheet.open && !modal) sheet.close();
    mount(modal ? sheet : dock, content);
    mount(byId(current ? "toolDockSlot" : "toolLaunchSlot"), switcher);
    for (const name of Object.keys(tabs)) {
      panes[name].hidden = name !== current;
      tabs[name].setAttribute("aria-expanded", String(name === current));
    }
    closer.hidden = !current;
    dock.hidden = !current || modal;
    if (modal && !sheet.open) sheet.showModal();
    document
      .querySelector(".deskGrid")
      .classList.toggle("hasChartDock", Boolean(current) && !modal);
    onChange(current);
  }
  function open(name, { focus = true, persist = true } = {}) {
    const previous = current;
    returnFocus = !name && focus && sheet.open ? tabs[previous] : null;
    current = name;
    if (persist) browserPrefs.setItem("td-chart-pane", current || "closed");
    render();
    if (!focus) return;
    const target =
      current === "analyst"
        ? byId("question")
        : current === "details"
          ? tabs.details
          : tabs[previous];
    target?.focus({ preventScroll: true });
  }
  for (const [name, button] of Object.entries(tabs)) {
    button.onclick = () => open(name);
    button.onkeydown = (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      const next = name === "analyst" ? "details" : "analyst";
      open(next, { focus: false });
      tabs[next].focus({ preventScroll: true });
    };
  }
  sheet.addEventListener("close", () => {
    const target = returnFocus;
    returnFocus = null;
    if (current || !target) return;
    const focused = document.activeElement;
    if (
      focused === document.body ||
      sheet.contains(focused) ||
      focused === target ||
      !focused?.getClientRects().length
    )
      target.focus({ preventScroll: true });
  });
  sheet.addEventListener("cancel", (event) => {
    event.preventDefault();
    closer.click();
  });
  sheet.addEventListener("click", (event) => {
    if (event.target !== sheet) return;
    const box = sheet.getBoundingClientRect();
    if (
      event.clientX < box.left ||
      event.clientX > box.right ||
      event.clientY < box.top ||
      event.clientY > box.bottom
    )
      closer.click();
  });
  dock.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.defaultPrevented) {
      e.preventDefault();
      closer.click();
    }
  });
  wide.addEventListener("change", render);
  const saved =
    browserPrefs.getItem("td-chart-pane") ||
    (browserPrefs.getItem("td-show-analyst") === "closed"
      ? "closed"
      : "analyst");
  open(wide.matches && Object.hasOwn(tabs, saved) ? saved : null, {
    focus: false,
    persist: false,
  });
  return { open, currentPane: () => current, inSheet: () => sheet.open };
}
