import { esc, icon } from "./shared.js";
import { studies, parseStudy } from "./studies.js";
import { syncSelects } from "./select-menu.js";
import {
  editableStudyFields, localKinds, matchesProviderStudy, preloadLibrary,
  requestProviderStudy, studyFieldDefault, studyRequestParams,
} from "./study-provider.js";
const label = (key) => key.replaceAll("_", " ");
const popular = [
  ["/ema", "EMA", "Follow the recent trend"],
  ["/sma", "SMA", "See the average price"],
  ["/rsi", "RSI", "Measure momentum"],
  ["/macd", "MACD", "Compare trend and momentum"],
  ["/bbands", "Bollinger Bands", "See the price envelope"],
  ["/atr", "ATR", "Measure typical price movement"],
];
const aliases = new Map(
  popular.map(([route, name, hint]) => [route, { name, hint }]),
);
const categories = {
  Trend: "Overlap studies",
  Momentum: "Momentum indicators",
  Volatility: "Volatility indicators",
  Volume: "Volume indicators",
};
const libraryContent = '<input id="studySearch" type="search" placeholder="Search indicators" aria-label="Search indicators"><div id="studyTabs" class="seg libraryTabs"></div><div id="studyCategories" class="studyCategories" role="group" aria-label="Indicator categories"></div><div id="studyList"></div><p id="quickStatus" role="status"></p>';

export async function studyLibrary(context) {
  const {
    symbol,
    interval,
    overlays,
    applyLocal,
    applyRemote,
    removeRemote,
    isCurrent,
    show,
    close,
  } = context;
  const $ = (id) => document.getElementById(id);
  show("Indicators", libraryContent);

  const shell = $("studyList");
  let catalog;
  try {
    catalog = await preloadLibrary();
  } catch (e) {
    shell.textContent = e.message;
    return;
  }
  if (!shell.isConnected || !isCurrent()) return;
  const all = "All " + catalog.length;
  let search = "", tab = "Popular", category = "";
  const activeLocal = (spec) =>
    [...overlays].find((id) => parseStudy(id).kind === localKinds[spec.route]);
  const installed = (spec) =>
    context.getRemote().find((s) => s.route === spec.route);
  const enabled = (spec) => Boolean(activeLocal(spec) || installed(spec));
  const busy = new Set();
  async function quick(spec) {
    if (busy.has(spec.route)) return;
    const kind = localKinds[spec.route];
    if (enabled(spec)) {
      if (kind) applyLocal(kind, null);
      if (installed(spec)) removeRemote(spec.route);
      filter();
      return;
    }
    if (kind) {
      applyLocal(kind, studies[kind].defaultId || kind + studies[kind].period);
      filter();
      return;
    }
    busy.add(spec.route);
    filter();
    try {
      const result = await requestProviderStudy(spec, studyRequestParams(spec, { symbol, interval }));
      if (isCurrent()) applyRemote(result);
    } catch (e) {
      if ($("quickStatus")) $("quickStatus").textContent = e.message;
    } finally {
      busy.delete(spec.route);
      if (isCurrent() && $("studyList")) filter();
    }
  }
  function filter() {
    const query = search.trim().toLowerCase();
    for (const button of $("studyTabs").children) {
      const selected = tab === button.dataset.tab && !query;
      button.classList.toggle("on", selected);
      button.setAttribute("aria-pressed", String(selected));
    }
    for (const button of $("studyCategories").children)
      button.setAttribute("aria-pressed", String(category === button.dataset.category));
    let list = catalog;
    if (tab === "On chart") list = list.filter(enabled);
    if (query)
      list = list.filter((s) =>
        (
          s.title +
          " " +
          s.route +
          " " +
          s.group +
          " " +
          (aliases.get(s.route)?.hint || "")
        )
          .toLowerCase()
          .includes(query),
      );
    else if (tab === "Popular")
      list = popular
        .map(([route]) => catalog.find((s) => s.route === route))
        .filter(Boolean);
    if (category) list = list.filter((s) => s.group === categories[category]);
    $("studyList").innerHTML =
      list
        .map((s) => {
          const kind = localKinds[s.route],
            picked = enabled(s),
            locked = !kind && (!s.available || s.managed);
          const title = aliases.get(s.route)?.name || s.title,
            hint = aliases.get(s.route)?.hint || s.group;
          return (
            '<div class="libraryRow"><div><strong>' +
            esc(title) +
            "</strong><small>" +
            esc(hint) +
            (kind
              ? " · Tick updates"
              : locked
                ? " · " + esc(s.plan)
                : " · " + Number(s.cost) + " credit per refresh") +
            '</small></div><button class="pickStudy" data-route="' +
            esc(s.route) +
            '" aria-label="' +
            esc((picked ? "Remove " : "Add ") + title) +
            '" ' +
            (locked || busy.has(s.route) ? "disabled" : "") +
            ">" +
            (busy.has(s.route)
              ? "Loading…"
              : locked
                ? "Locked"
                : picked
                  ? "Remove"
                  : "Add") +
            '</button><button class="studyGear" data-config="' +
            esc(s.route) +
            '" aria-label="' +
            esc(title + " settings") +
            '">' +
            icon("settings") +
            "</button></div>"
          );
        })
        .join("") ||
      "<p>" +
        (tab === "On chart" && !query
          ? "No indicators on this chart."
          : "No matching indicators.") +
        "</p>";
  }
  function browse() {
    if (!$("studyList")) show("Indicators", libraryContent);
    $("studyTabs").innerHTML = ["Popular", all, "On chart"].map((name) =>
      `<button type="button" data-tab="${esc(name)}">${esc(name)}</button>`).join("");
    $("studyCategories").innerHTML = Object.entries(categories)
      .filter(([, group]) => catalog.some((spec) => spec.group === group))
      .map(([name]) => `<button type="button" class="smallBtn" data-category="${name}">${name}</button>`).join("");
    $("studySearch").value = search;
    $("studySearch").oninput = (e) => {
      search = e.target.value;
      filter();
    };
    $("studyTabs").onclick = (e) => {
      const btn = e.target.closest("[data-tab]");
      if (btn) {
        tab = btn.dataset.tab;
        category = "";
        search = "";
        $("studySearch").value = "";
        filter();
      }
    };
    $("studyCategories").onclick = (event) => {
      const next = event.target.closest("[data-category]")?.dataset.category;
      if (!next) return;
      category = next === category ? "" : next;
      tab = all;
      filter();
    };
    $("studyList").onclick = (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      const spec = catalog.find(
        (s) => s.route === (btn.dataset.route || btn.dataset.config),
      );
      if (btn.dataset.config) configure(spec, Boolean(installed(spec)));
      else quick(spec);
    };
    filter();
  }
  function configure(spec, providerMode = false) {
    const local = localKinds[spec.route],
      kind = providerMode ? undefined : local;
    const active =
      kind && [...overlays].find((id) => parseStudy(id).kind === kind);
    const installed = context.getRemote().find((s) => s.route === spec.route);
    const fields = editableStudyFields(spec);
    const input = (p) => {
      const schema = p.schema || {},
        val = installed?.params[p.name] ?? studyFieldDefault(p) ?? "";
      const name = esc(p.name);
      const options =
        schema.enum || (schema.type === "boolean" ? ["true", "false"] : null);
      const control = options
        ? '<select name="' +
          name +
          '">' +
          options
            .map(
              (v) =>
                "<option " +
                (String(v) === String(val) ? "selected" : "") +
                ">" +
                esc(v) +
                "</option>",
            )
            .join("") +
          "</select>"
        : '<input name="' +
          name +
          '" value="' +
          esc(val) +
          '" ' +
          (["integer", "number"].includes(schema.type)
            ? 'type="number" step="' +
              (schema.type === "integer" ? "1" : "any") +
              '"'
            : 'type="text"') +
          (p.required ? " required" : "") +
          ">";
      return "<label>" + esc(label(p.name)) + control + "</label>";
    };
    const disabled = !kind && (!spec.available || spec.managed);
    show(
      spec.title,
      '<button id="backStudies" class="smallBtn">‹ All indicators</button><p>' +
        esc(spec.description?.split("\n")[0] || spec.title) +
        '</p><form id="editStudy"><div class="studyFields">' +
        (kind
          ? kind === "macd"
            ? [
                ["period", "Fast", 12],
                ["slow", "Slow", 26],
                ["signal", "Signal", 9],
              ]
                .map(
                  ([key, title, initial]) =>
                    "<label>" +
                    title +
                    ' period<input type="number" name="' +
                    key +
                    '" min="2" max="200" required value="' +
                    (active ? parseStudy(active)[key] : initial) +
                    '"></label>',
                )
                .join("")
            : '<label>Lookback in bars<input type="number" min="2" max="200" required name="period" value="' +
              (active ? parseStudy(active).period : studies[kind].period) +
              '"></label>'
          : fields.map(input).join("")) +
        '</div><p class="subtle">' +
        (kind
          ? "Updates with every tick using chart closes."
          : disabled
            ? spec.managed
              ? "Provider study loads are managed locally."
              : "Requires " + esc(spec.plan) + " access."
            : "Twelve Data calculates this series on request. An uncached load uses " +
              Number(spec.cost) +
              " credit(s). Refreshes on a new chart bar while visible, within the local allowance.") +
        '</p><button class="primary" ' +
        (disabled ? "disabled" : "") +
        ">" +
        (kind
          ? active
            ? "Update study"
            : "Add to chart"
          : installed
            ? "Refresh study"
            : "Load on chart") +
        "</button> " +
        ((kind ? active : installed)
          ? '<button type="button" class="raised" id="removeStudy">Remove</button>'
          : "") +
        '</form><p role="status" id="studyStatus"></p>' +
        (local && !providerMode
          ? '<button id="advancedStudy" class="smallBtn">Provider parameters</button>'
          : ""),
    );
    syncSelects($("editStudy"));
    $("backStudies").onclick = browse;
    if ($("advancedStudy"))
      $("advancedStudy").onclick = () => configure(spec, true);
    if ($("removeStudy"))
      $("removeStudy").onclick = () => {
        if (kind) applyLocal(kind, null);
        else removeRemote(spec.route);
        close();
      };
    $("editStudy").onsubmit = async (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(e.target));
      if (kind) {
        const id =
          kind +
          Number(data.period) +
          (kind === "macd"
            ? "x" + Number(data.slow) + "x" + Number(data.signal)
            : "");
        try {
          parseStudy(id);
          applyLocal(kind, id);
        } catch (err) {
          $("studyStatus").textContent = err.message;
          return;
        }
        close();
        return;
      }
      const button = e.submitter;
      button.disabled = true;
      const status = $("studyStatus");
      status.textContent = "Loading provider observations…";
      try {
        const params = studyRequestParams(spec, { symbol, interval }, data);
        const current = context.getRemote().find((study) => study.route === spec.route);
        if (!matchesProviderStudy(spec, current, params)) {
          const study = await requestProviderStudy(spec, params);
          if (isCurrent()) applyRemote(study);
        }
        if (status.isConnected) close();
      } catch (err) {
        status.textContent = err.message;
        button.disabled = false;
      }
    };
  }
  browse();
}
