import { flyout } from "./flyout.js";
import { browserPrefs, esc, icon, logo } from "./shared.js";

const storageKey = "td-saved-symbols";

export function savedSymbols() {
  try {
    const rows = JSON.parse(browserPrefs.getItem(storageKey) || "[]");
    return Array.isArray(rows)
      ? rows.filter(
          (row) =>
            row && typeof row.id === "string" && typeof row.ticker === "string",
        )
      : [];
  } catch {
    return [];
  }
}

export function toggleSavedSymbol(row) {
  const saved = savedSymbols();
  const next = saved.some((item) => item.id === row.id)
    ? saved.filter((item) => item.id !== row.id)
    : [row, ...saved];
  browserPrefs.setItem(storageKey, JSON.stringify(next));
  return next;
}

export function watchlist(button, panel, current, select, search) {
  const popup = flyout(panel);
  const rows = panel.querySelector(".watchlistRows");
  const save = panel.querySelector("#saveCurrentSymbol");
  function render() {
    const selected = current();
    const saved = savedSymbols();
    const hasCurrent = saved.some((row) => row.id === selected.id);
    save.textContent = hasCurrent
      ? "Remove " + selected.ticker
      : "Save " + selected.ticker;
    rows.replaceChildren();
    for (const row of saved) {
      const option = document.createElement("button");
      option.type = "button";
      option.className = "watchlistItem";
      option.innerHTML =
        logo(row) +
        "<span><b>" +
        esc(row.ticker) +
        "</b><small>" +
        esc([row.name, row.exchange].filter(Boolean).join(" · ")) +
        "</small></span>" +
        (row.id === selected.id ? icon("check") : "");
      option.setAttribute("aria-current", String(row.id === selected.id));
      option.onclick = () => {
        popup.close(true);
        select(row);
      };
      rows.append(option);
    }
    if (!saved.length) {
      const empty = document.createElement("p");
      empty.textContent = "Save a symbol here for quick access.";
      rows.append(empty);
    }
    popup.position();
  }
  button.innerHTML = icon("star");
  button.onclick = () => {
    if (popup.active()) return popup.close(true);
    render();
    popup.open(button);
    (rows.querySelector("button") || save).focus({ preventScroll: true });
  };
  save.onclick = () => {
    toggleSavedSymbol(current());
    render();
  };
  panel.querySelector("#searchFromWatchlist").onclick = () => {
    popup.close(true);
    search();
  };
  window.addEventListener("storage", (e) => {
    if (e.key === storageKey && popup.active()) render();
  });
}
