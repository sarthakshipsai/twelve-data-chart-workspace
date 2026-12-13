import { flyout } from "./flyout.js";
import { icon } from "./shared.js";

// Keep form controls as the source of truth. The shared popup and its
// combobox triggers are the only controls the user can see or focus.
const controls = new WeakMap();
const list = document.createElement("div");
list.id = "fieldChoiceList";
list.className = "workspaceFlyout choiceList fieldChoiceList";
list.setAttribute("popover", "manual");
list.setAttribute("role", "listbox");
let active;
let optionRows = [];
let highlight = -1;
let typed = "";
let lastTyped = 0;

const popup = flyout(list, () => {
  active?.button.removeAttribute("aria-activedescendant");
  active = undefined;
  optionRows = [];
  highlight = -1;
  typed = "";
  lastTyped = 0;
  list.replaceChildren();
  document.body.append(list);
});
document.body.append(list);

function isDisabled(option) {
  return option.disabled || Boolean(option.closest("optgroup")?.disabled);
}

function activeOption(index) {
  const option = optionRows[index];
  if (!option || option.getAttribute("aria-disabled") === "true") return;
  optionRows[highlight]?.removeAttribute("data-active");
  highlight = index;
  option.dataset.active = "";
  active.button.setAttribute("aria-activedescendant", option.id);
  const bounds = list.getBoundingClientRect();
  const row = option.getBoundingClientRect();
  const top = bounds.top + list.clientTop;
  const bottom = top + list.clientHeight;
  if (row.top < top) list.scrollTop += row.top - top;
  else if (row.bottom > bottom) list.scrollTop += row.bottom - bottom;
}

function drawOptions() {
  const { source } = active;
  const content = document.createDocumentFragment();
  const groups = new Map();
  optionRows = Array.from(source.options, (option, index) => {
    const row = document.createElement("div");
    row.id = list.id + "-" + index;
    row.dataset.option = String(index);
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(option.selected));
    if (isDisabled(option)) row.setAttribute("aria-disabled", "true");
    const text = document.createElement("span");
    text.textContent = option.label;
    row.append(text);
    if (option.selected) row.insertAdjacentHTML("beforeend", icon("check"));
    const optgroup = option.closest("optgroup");
    if (optgroup && !groups.has(optgroup)) {
      const group = document.createElement("div");
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", optgroup.label);
      const heading = document.createElement("div");
      heading.className = "fieldChoiceGroupTitle";
      heading.setAttribute("aria-hidden", "true");
      heading.textContent = optgroup.label;
      group.append(heading);
      content.append(group);
      groups.set(optgroup, group);
    }
    (groups.get(optgroup) || content).append(row);
    return row;
  });
  list.replaceChildren(content);
}

function open(control) {
  if (control.button.disabled || control.button.hidden) return;
  popup.close();
  active = control;
  const { source, button } = control;
  const host = button.closest("dialog,[popover]") || document.body;
  host.append(list);
  list.setAttribute("aria-label", control.label);
  list.style.width = Math.max(button.offsetWidth, 172) + "px";
  drawOptions();
  button.focus({ preventScroll: true });
  popup.open(button);
  const selected = source.selectedOptions[0];
  activeOption(selected && !isDisabled(selected)
    ? source.selectedIndex
    : Array.from(source.options).findIndex((option) => !isDisabled(option)));
}

function commit(index) {
  const { source } = active;
  const option = source.options[index];
  if (!option || isDisabled(option)) return;
  popup.close(true);
  if (index === source.selectedIndex) return;
  source.selectedIndex = index;
  source.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  source.dispatchEvent(new Event("change", { bubbles: true }));
}

function typeahead(event, choices) {
  const letter = event.key.toLocaleLowerCase();
  typed = event.timeStamp - lastTyped < 600 ? typed + letter : letter;
  lastTyped = event.timeStamp;
  const repeating = Array.from(typed).every((character) => character === letter);
  const term = repeating ? letter : typed;
  const start = Math.max(0, choices.indexOf(highlight) + Number(repeating));
  const ordered = choices.slice(start).concat(choices.slice(0, start));
  const next = ordered.find((index) =>
    active.source.options[index].label.toLocaleLowerCase().startsWith(term)
  );
  if (next !== undefined) activeOption(next);
}

function keyboard(event, control) {
  const { key } = event;
  const navigation = ["ArrowDown", "ArrowUp", "Home", "End"].includes(key);
  const printable = key.length === 1 && key !== " " &&
    !event.altKey && !event.ctrlKey && !event.metaKey && !event.isComposing;
  const wasOpen = active === control;
  if (!wasOpen && (navigation || printable)) open(control);
  if (active !== control) return;
  if (key === "Tab") return popup.close();
  if (!navigation && !printable && key !== "Enter" && key !== " ") return;
  event.preventDefault();
  if (key === "Enter" || key === " ") return commit(highlight);
  const choices = Array.from(control.source.options).flatMap(
    (option, index) => isDisabled(option) ? [] : [index],
  );
  if (printable) return typeahead(event, choices);
  const current = choices.indexOf(highlight);
  const next = {
    Home: choices[0],
    End: choices.at(-1),
    ArrowDown: choices[Math.min(current + 1, choices.length - 1)],
    ArrowUp: choices[Math.max(current - 1, 0)],
  }[key];
  if (wasOpen || key === "Home" || key === "End") activeOption(next);
}

list.addEventListener("mousedown", (event) => event.preventDefault());
list.addEventListener("click", (event) => {
  const option = event.target.closest("[data-option]");
  if (option && active) commit(Number(option.dataset.option));
});
document.addEventListener("focusin", (event) => {
  if (active && !popup.contains(event.target)) popup.close();
});

function controlFor(source) {
  if (controls.has(source)) return controls.get(source);
  const labelElement = source.labels[0];
  const labelCopy = labelElement?.cloneNode(true);
  labelCopy?.querySelectorAll("select,.fieldChoice").forEach((node) => node.remove());
  const referencedLabel = source.getAttribute("aria-labelledby")?.split(/\s+/)
    .map((id) => document.getElementById(id)?.textContent.trim())
    .filter(Boolean).join(" ");
  const label = referencedLabel || source.getAttribute("aria-label") ||
    labelCopy?.textContent.trim() || source.name;

  const button = document.createElement("button");
  button.className = "fieldChoice";
  button.type = "button";
  button.tabIndex = 0;
  if (source.id) button.id = source.id + "-choice";
  if (source.title) button.title = source.title;
  button.setAttribute("role", "combobox");
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-haspopup", "listbox");
  button.setAttribute("aria-controls", list.id);
  button.setAttribute("aria-expanded", "false");
  button.innerHTML = "<span></span>" + icon("down");
  const control = { source, button, label, text: button.firstElementChild };
  controls.set(source, control);

  button.addEventListener("click", () => {
    if (active === control) popup.close(true);
    else open(control);
  });
  button.addEventListener("keydown", (event) => keyboard(event, control));
  source.addEventListener("input", () => syncSelect(source));
  source.addEventListener("change", () => syncSelect(source));
  source.addEventListener("click", (event) => {
    event.preventDefault();
    button.click();
  });
  source.tabIndex = -1;
  source.setAttribute("aria-hidden", "true");
  source.dataset.choiceSource = "";
  source.after(button);
  return control;
}

function syncSelect(source) {
  const control = controlFor(source);
  const { button, text } = control;
  text.textContent = source.selectedOptions[0]?.label ||
    source.dataset.placeholder ||
    (source.options.length ? "Choose an option" : "No options");
  button.hidden = source.hidden;
  button.disabled = source.matches(":disabled") || !Array.from(source.options)
    .some((option) => !isDisabled(option));
  button.toggleAttribute("data-picked", source.value !== "");
  if (active === control) {
    if (button.disabled || button.hidden) popup.close();
    else {
      const index = highlight;
      drawOptions();
      button.removeAttribute("aria-activedescendant");
      highlight = -1;
      activeOption(index);
      if (!button.hasAttribute("aria-activedescendant"))
        activeOption(Array.from(source.options).findIndex(
          (option) => option.selected && !isDisabled(option),
        ));
      popup.position();
    }
  }
  return button;
}

export function syncSelects(scope) {
  if (scope instanceof HTMLSelectElement) return syncSelect(scope);
  scope.querySelectorAll("select").forEach(syncSelect);
}

export function selectTrigger(source) {
  return source && (controls.get(source)?.button ?? syncSelect(source));
}

document.addEventListener("reset", (event) => {
  queueMicrotask(() => {
    if (!event.defaultPrevented)
      for (const field of event.target.elements)
        if (controls.has(field)) syncSelect(field);
  });
});
