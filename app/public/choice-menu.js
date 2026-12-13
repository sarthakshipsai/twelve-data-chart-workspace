import { flyout } from "./flyout.js";
import { esc, icon } from "./shared.js";

const list = document.createElement("div");
list.id = "choiceList";
list.className = "workspaceFlyout choiceList";
list.popover = "manual";
list.setAttribute("role", "menu");
document.body.append(list);
const popup = flyout(list);
let choose;
export function choiceMenu(button, label, choices, value, onChange) {
  const current = choices.find((x) => x.value === value);
  button.setAttribute("aria-label", label + ": " + current.name);
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-controls", list.id);
  button.innerHTML =
    "<small>" +
    esc(label) +
    "</small><span>" +
    (current.icon || "") +
    esc(current.short || current.name) +
    icon("down") +
    "</span>";
  function open() {
    if (popup.active() === button) return popup.close(true);
    list.setAttribute("aria-label", label);
    list.innerHTML = choices
      .map(
        (x) =>
          '<button type="button" role="menuitemradio" aria-checked="' +
          (x.value === value) +
          '" data-value="' +
          esc(x.value) +
          '">' +
          (x.icon || "") +
          "<span>" +
          esc(x.name) +
          (x.hint ? "<small>" + esc(x.hint) + "</small>" : "") +
          "</span>" +
          (x.value === value ? icon("check") : "") +
          "</button>",
      )
      .join("");
    choose = (next) => {
      popup.close(true);
      onChange(next);
    };
    popup.open(button);
    list.querySelector('[aria-checked="true"]').focus({ preventScroll: true });
  }
  button.onclick = open;
  button.onkeydown = (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      open();
    }
  };
}
list.onclick = (e) => {
  const item = e.target.closest("[data-value]");
  if (item) choose(item.dataset.value);
};
list.onkeydown = (e) => {
  if (e.key === "Tab") {
    popup.close(true);
    return;
  }
  const items = [...list.children],
    i = items.indexOf(document.activeElement);
  const next = {
    ArrowDown: (i + 1) % items.length,
    ArrowUp: (i - 1 + items.length) % items.length,
    Home: 0,
    End: items.length - 1,
  }[e.key];
  if (next !== undefined) {
    e.preventDefault();
    items[next].focus();
  }
};
