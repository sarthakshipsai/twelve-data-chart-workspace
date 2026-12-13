import { referenceSections } from "./developer-reference.js";
import { browserPrefs, esc, icon } from "./shared.js";

const navigation = document.querySelector("#developerLinks");
const content = document.querySelector("#developerSections");
const contents = document.querySelector("#developerContents");
const contentsSummary = contents.querySelector("summary");
const search = document.querySelector("#developerSearch");
const noMatches = document.querySelector("#developerNoMatches");
const copyStatus = document.querySelector("#developerCopyStatus");
const header = document.querySelector(".developerHeader");
const sidebar = document.querySelector(".developerSidebar");
const themeButton = document.querySelector("#developerTheme");
const compactLayout = matchMedia("(max-width: 730px)");
const copyIcon = '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>';

function inlineCode(value) {
  return esc(value).replace(/`([^`\n]+)`/g, "<code>$1</code>");
}

function routeId(section, method, path) {
  return `${section}-${method.toLowerCase()}-${path.replace(/^\/api\/v1\//, "").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "")}`;
}

function methodBadge(method) {
  return `<span class="developerMethod" data-method="${esc(method)}">${esc(method)}</span>`;
}

function tintJson(value) {
  const tokens = /"(?:[^"\\]|\\.)*"(?:\s*:)?|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\b(?:true|false|null)\b/g;
  let result = "";
  let end = 0;
  for (const match of value.matchAll(tokens)) {
    const token = match[0];
    const isKey = token.endsWith(":");
    const tint = isKey ? "Key" : token.startsWith('"') ? "String" : "Value";
    const text = isKey ? token.trimEnd().slice(0, -1).trimEnd() : token;
    result += esc(value.slice(end, match.index));
    result += `<span class="developerToken${tint}">${esc(text)}</span>${esc(token.slice(text.length))}`;
    end = match.index + token.length;
  }
  return result + esc(value.slice(end));
}

function codePane(label, format, value) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  const code = text.startsWith("event: ")
    ? text.split("\n").map((line) => line.startsWith("data: ") ? "data: " + tintJson(line.slice(6)) : esc(line)).join("\n")
    : /^\s*(?:\{|\[)/.test(text) ? tintJson(text) : esc(text);
  return `<figure class="developerCodePane">
    <figcaption><span class="developerCodeLabel">${esc(label)} <small>${esc(format)}</small></span>
      <button type="button" class="developerCopy" aria-label="Copy ${esc(label.toLowerCase())}">${copyIcon}<span>Copy</span></button>
    </figcaption>
    <p class="developerCopyHint" hidden></p>
    <pre tabindex="-1" aria-label="${esc(label)} code"><code>${code}</code></pre>
  </figure>`;
}

function parameterTable(parameters) {
  if (!parameters?.length) return "";
  const rows = parameters.map(([name, type, meaning]) => `<tr>
    <th scope="row"><code>${esc(name)}</code></th><td>${inlineCode(type)}</td><td>${inlineCode(meaning)}</td>
  </tr>`).join("");
  return `<table class="developerFields">
    <caption>Parameters</caption>
    <thead><tr><th scope="col">Name</th><th scope="col">Type</th><th scope="col">Description</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function operationHtml({ id, method, path, title, description, parameters, request, response, responseLabel, status }) {
  const endpoint = `${methodBadge(method)}<code>${esc(path)}</code>`;
  const heading = title ? `<h3 id="${id}-title"><a class="developerHeadingLink" href="#${id}">${esc(title)}</a></h3>
    <div class="developerRoute">${endpoint}</div>` :
    `<h3 id="${id}-title" class="developerRoute"><a class="developerHeadingLink" href="#${id}">${endpoint}</a></h3>`;
  const responseType = [status, responseLabel ?? "Illustrative response excerpt"].filter(Boolean).join(" · ");
  const examples = [request == null ? "" : codePane("Request", "cURL", request),
    response == null ? "" : codePane("Response", responseType, response)].join("");

  return `<article id="${id}" class="developerOperation" aria-labelledby="${id}-title" tabindex="-1">
    <div>${heading}<p>${inlineCode(description)}</p>${parameterTable(parameters)}</div>
    ${examples ? `<div class="developerExamples">${examples}</div>` : ""}
  </article>`;
}

const documents = [{ id: "overview", title: "Overview", operations: [] }, ...referenceSections.map((section) => ({
  ...section,
  operations: (section.operations ?? []).map((operation) => ({
    ...operation,
    id: routeId(section.id, operation.method, operation.path) + (operation.variant ? "-" + operation.variant : ""),
  })),
}))];

content.innerHTML = documents.slice(1).map(({ id, title, summary, notes, operations, links }) => `<section id="${id}" class="developerSection" aria-labelledby="${id}-title" tabindex="-1">
  <header class="developerSectionHeader">
    <h2 id="${id}-title"><a class="developerHeadingLink" href="#${id}">${esc(title)}</a></h2>
    <p>${inlineCode(summary)}</p>
    ${notes?.length ? `<ul class="developerNotes">${notes.map((note) => `<li>${inlineCode(note)}</li>`).join("")}</ul>` : ""}
  </header>
  ${operations.map(operationHtml).join("")}
  ${links?.length ? `<div class="developerSourceLinks">${links.map(({ href, label }) => `<a href="${esc(href)}">${esc(label)} <span aria-hidden="true">↗</span></a>`).join("")}</div>` : ""}
</section>`).join("");

navigation.innerHTML = documents.map(({ id, title, operations }) => `<li id="nav-${id}">
  <div class="developerTopicRow">
    <a href="#${id}">${esc(title)}</a>
    ${operations.length ? `<button type="button" class="developerTopicToggle" aria-label="Endpoints for ${esc(title)}" aria-expanded="false" aria-controls="nav-${id}-endpoints">${icon("chev")}</button>` : ""}
  </div>
  ${operations.length ? `<ul id="nav-${id}-endpoints" class="developerOperationLinks" hidden>${operations.map(({ id, method, path, title }) => `<li id="nav-${id}">
    <a href="#${id}" title="${esc(`${method} ${path}`)}">${methodBadge(method)} <span>${esc(title ?? path.replace(/^\/api\/v1/, ""))}</span></a>
  </li>`).join("")}</ul>` : ""}
</li>`).join("");

function navigationItem({ id, title, method, path }) {
  const row = document.querySelector(`#nav-${id}`);
  return {
    id,
    target: document.getElementById(id),
    row,
    link: row.querySelector("a"),
    terms: [title, method, path].filter(Boolean).join(" ").toLowerCase(),
  };
}

const groups = documents.map((section) => ({
  ...navigationItem(section),
  toggle: document.querySelector(`[aria-controls="nav-${section.id}-endpoints"]`),
  endpointList: document.getElementById(`nav-${section.id}-endpoints`),
  operations: section.operations.map(navigationItem),
}));
const destinations = groups.flatMap((group) => [group, ...group.operations]);
const expandedTopics = new Map();
let activeItem;
let activeGroup;

function updateNavigation() {
  const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (terms) => words.every((word) => terms.includes(word));
  let found = false;
  for (const group of groups) {
    const groupMatches = matches(group.terms);
    let operationMatches = false;
    for (const item of group.operations) {
      const match = matches(`${group.terms} ${item.terms}`);
      item.row.hidden = !match;
      operationMatches ||= match;
    }
    if (group.endpointList) {
      const expanded = words.length ? operationMatches : (expandedTopics.get(group) ?? group === activeGroup);
      group.endpointList.hidden = !expanded;
      group.toggle.hidden = words.length > 0;
      group.toggle.setAttribute("aria-expanded", String(expanded));
    }
    group.row.hidden = !groupMatches && !operationMatches;
    found ||= !group.row.hidden;
  }
  noMatches.textContent = found ? "" : "No matching topics or endpoints.";
}

function selectDestination(item) {
  if (item === activeItem) return;
  activeItem?.link.removeAttribute("aria-current");
  activeGroup?.link.classList.remove("developerNavParent");
  activeItem = item;
  activeGroup = groups.find((group) => group === item || group.operations.includes(item));
  activeItem.link.setAttribute("aria-current", "location");
  activeGroup.link.classList.toggle("developerNavParent", activeGroup !== activeItem);
  updateNavigation();

  if (!compactLayout.matches && !activeItem.row.hidden && !search.value) {
    const linkBounds = activeItem.link.getBoundingClientRect();
    const railBounds = sidebar.getBoundingClientRect();
    if (linkBounds.top < railBounds.top) sidebar.scrollTop -= railBounds.top - linkBounds.top + 8;
    if (linkBounds.bottom > railBounds.bottom) sidebar.scrollTop += linkBounds.bottom - railBounds.bottom + 8;
  }
}

let scrollFrame;
function trackScroll() {
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = undefined;
    const threshold = header.offsetHeight + (compactLayout.matches ? contentsSummary.offsetHeight + 37 : 42);
    let current = destinations[0];
    for (const item of destinations) {
      if (item.target.getBoundingClientRect().top > threshold) break;
      current = item;
    }
    if (innerHeight + scrollY >= document.documentElement.scrollHeight - 2) {
      const linked = destinationFromHash();
      const top = linked?.target.getBoundingClientRect().top;
      current = top >= header.offsetHeight && top < innerHeight ? linked : destinations.at(-1);
    }
    selectDestination(current);
  });
}

function destinationFromHash() {
  return destinations.find(({ id }) => `#${id}` === location.hash);
}

function syncHash(scrollToHash = false) {
  const item = destinationFromHash();
  if (!item) return trackScroll();
  selectDestination(item);
  if (scrollToHash) requestAnimationFrame(() => item.target.scrollIntoView());
}

function onLayoutChange() {
  contents.open = !compactLayout.matches;
  trackScroll();
}

function paintTheme() {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  themeButton.innerHTML = icon(next === "light" ? "sun" : "moon");
  themeButton.setAttribute("aria-label", `Switch to ${next} theme`);
  themeButton.title = themeButton.getAttribute("aria-label");
}

themeButton.addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  browserPrefs.setItem("er-theme", next);
  paintTheme();
});

const feedback = new WeakMap();
let copyStatusTimer;

function selectCode(code) {
  const selected = getSelection();
  if (!selected) return false;
  code.parentElement.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNodeContents(code);
  selected.removeAllRanges();
  selected.addRange(range);
  return selected.toString() === code.textContent;
}

content.addEventListener("click", async (event) => {
  const button = event.target.closest(".developerCopy");
  if (!button) return;
  const figure = button.closest("figure");
  const code = figure.querySelector("code");
  const hint = figure.querySelector(".developerCopyHint");
  let label = "Copied";
  let message = "Copied to clipboard.";
  try {
    await navigator.clipboard.writeText(code.textContent);
  } catch {
    const selected = selectCode(code);
    label = selected ? "Selected" : "Copy";
    message = selected ? "Code selected. Use your device’s copy command." : "Copy is unavailable. Select the code and copy it manually.";
  }
  clearTimeout(feedback.get(button));
  clearTimeout(copyStatusTimer);
  const copied = label === "Copied";
  hint.hidden = copied;
  hint.textContent = copied ? "" : message;
  button.dataset.copied = String(copied);
  button.lastElementChild.textContent = label;
  copyStatus.textContent = message;
  feedback.set(button, setTimeout(() => {
    delete button.dataset.copied;
    button.lastElementChild.textContent = "Copy";
    hint.hidden = true;
    hint.textContent = "";
  }, copied ? 2500 : 8000));
  copyStatusTimer = setTimeout(() => { copyStatus.textContent = ""; }, 2500);
});

navigation.addEventListener("click", (event) => {
  const toggle = event.target.closest(".developerTopicToggle");
  if (toggle) {
    const group = groups.find((group) => group.toggle === toggle);
    expandedTopics.set(group, toggle.getAttribute("aria-expanded") === "false");
    updateNavigation();
    return;
  }
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (event.target.closest("a") && compactLayout.matches) contents.open = false;
});
search.addEventListener("input", updateNavigation);
search.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || !search.value.trim()) return;
  const match = navigation.querySelector(".developerOperationLinks:not([hidden]) > li:not([hidden]) a")
    ?? navigation.querySelector(".developerLinks > li:not([hidden]) .developerTopicRow a");
  match?.click();
});
contents.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && compactLayout.matches && contents.open && !(event.target === search && search.value)) {
    contents.open = false;
    contentsSummary.focus();
  }
});
compactLayout.addEventListener("change", onLayoutChange);
window.addEventListener("scroll", trackScroll, { passive: true });
window.addEventListener("resize", trackScroll);
window.addEventListener("hashchange", () => syncHash());
document.querySelector("#developerFilterIcon").innerHTML = icon("search");
paintTheme();
themeButton.hidden = false;
onLayoutChange();
syncHash(true);
