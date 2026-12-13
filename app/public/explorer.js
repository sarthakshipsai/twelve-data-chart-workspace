import { syncSelects } from "./select-menu.js";

export function wireProvider({
  api,
  modal,
  esc,
  icon,
  isActive,
  onCatalog,
  onPlan,
}) {
  const $ = (id) => document.getElementById(id);
  const hostedPage = document.querySelector('meta[name="td-hosted-workspace"]') !== null;
  const drawer = $("drawer");
  let plan = { plan: "loading", hosted: hostedPage },
    accountCheck,
    catalog,
    catalogRequest,
    requestId = 0;
  const name = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const levels = {
    basic: 0,
    grow: 1,
    pro: 2,
    venture: 2,
    ultra: 3,
    enterprise: 3,
    custom: 4,
  };
  function access(need) {
    const p = need.toLowerCase().split(",");
    return (
      levels[plan.plan] >=
      levels[["venture", "enterprise"].includes(plan.plan) ? p.at(-1) : p[0]]
    );
  }
  function refresh() {
    accountCheck ??= api("/api/account?cached=1", undefined, AbortSignal.timeout(10000))
      .then((account) => {
        plan = { ...account, plan: account?.plan || "unverified", hosted: hostedPage || plan.hosted || account?.hosted };
      }, () => {
        plan = { plan: "unverified", hosted: hostedPage || plan.hosted };
      })
      .then(() => onPlan(plan))
      .finally(() => { accountCheck = undefined; });
    return accountCheck;
  }
  const ready = refresh();

  function loadCatalog() {
    if (catalog) return Promise.resolve(catalog);
    catalogRequest ??= api("/api/catalog", undefined, AbortSignal.timeout(10000))
      .then((entries) => {
        onCatalog(entries);
        catalog = entries;
        return entries;
      })
      .finally(() => { catalogRequest = undefined; });
    return catalogRequest;
  }
  $("connection").innerHTML = icon("settings") + "<span>Data connection</span>";
  $("explorer").innerHTML = icon("code") + "<span>API explorer</span>";
  drawer.addEventListener("close", () => {
    requestId++;
    $("dialogBody").onclick = null;
    const password = $("newKey");
    if (password) password.value = "";
  });
  function awaitingDialog(title, message) {
    modal(title, '<p id="providerDialogStatus" role="status">' + esc(message) + "</p>");
    const loading = $("providerDialogStatus");
    return () => drawer.open && loading.isConnected && isActive();
  }
  function showConnection() {
    if (plan.hosted) {
      const retry = plan.plan === "unverified";
      modal("Data connection", "<p>This hosted workspace uses a server-managed Twelve Data connection.</p>" +
        (retry ? '<p role="status">Connection status is unavailable.</p><button type="button" id="retryAccount" class="raised">Retry connection check</button>' : ""));
      if (retry) $("retryAccount").onclick = () => void openConnection(true);
      return;
    }
    modal(
      "Data connection",
      '<div class="connectionBox"><div class="kv"><span>Twelve Data plan</span><b>' +
        esc(name(plan.plan)) +
        '</b></div><div class="kv"><span>Provider minute limit</span><b>' +
        esc(plan.minuteLimit ?? "—") +
        ' credits</b></div><div class="kv"><span>Daily limit</span><b>' +
        esc(plan.dailyLimit ?? "Not reported") +
        '</b></div></div>' +
        (plan.plan === "unverified" ? '<button type="button" class="raised" id="verifyCurrentKey">Verify current key · 1 credit</button>' : "") +
        '<h3>API key</h3><form id="keyForm"><label for="newKey">Replace the server-side key</label><input id="newKey" type="password" autocomplete="off" required><button class="raised">Verify and save · 1 credit</button></form><p id="keyStatus" role="status"></p>',
    );
    const form = $("keyForm");
    const newKey = $("newKey");
    const status = $("keyStatus");
    const verify = $("verifyCurrentKey");
    const save = form.querySelector("button");
    async function updatePlan(request, failureMessage) {
      save.disabled = true;
      if (verify) verify.disabled = true;
      status.textContent = "Verifying the data connection…";
      try {
        plan = await request();
        newKey.value = "";
        onPlan(plan);
        if (form.isConnected && drawer.open && isActive()) {
          showConnection();
          $("dismiss").focus();
        }
      } catch (error) {
        if (!form.isConnected) return;
        status.textContent = error.status === 409 ? "Update the key in the server environment." : failureMessage;
        save.disabled = false;
        if (verify) verify.disabled = false;
      }
    }
    form.onsubmit = (e) => {
      e.preventDefault();
      if (!save.disabled) void updatePlan(() => api("/api/key", { key: newKey.value.trim() }, AbortSignal.timeout(15000)), "The key could not be verified. Check the key and data allowance.");
    };
    if (verify) verify.onclick = () => void updatePlan(() => api("/api/account", undefined, AbortSignal.timeout(15000)), "The current key could not be verified.");
  }
  async function openConnection(recheck = false) {
    if (!isActive()) return;
    const isCurrent = awaitingDialog("Data connection", "Checking the data connection…");
    await (recheck ? refresh() : (accountCheck ?? ready));
    if (isCurrent()) showConnection();
  }
  $("connection").onclick = () => void openConnection();

  async function openExplorer() {
    if (!isActive()) return;
    const isCurrent = awaitingDialog("API explorer", "Loading the endpoint catalog…");
    try {
      await Promise.all([loadCatalog(), accountCheck ?? ready]);
    } catch {
      if (!isCurrent()) return;
      modal("API explorer", '<p role="status">The endpoint catalog could not be loaded.</p><button type="button" id="retryCatalog" class="raised">Retry loading endpoints</button>');
      $("retryCatalog").onclick = () => void openExplorer();
      return;
    }
    if (!isCurrent()) return;
    const availability = plan.plan === "unverified" ? "Plan unavailable" : esc(name(plan.plan)) + " plan";
    modal(
      "API explorer",
      '<div class="sourceBar"><span class="subtle">' +
        catalog.length +
        " REST operations · " +
        availability +
        '</span><button id="streamTab" class="raised">WebSocket</button></div><label for="routeSearch">Find an endpoint</label><input id="routeSearch" type="search" placeholder="Search by route, title or section"><select id="routes" aria-label="Endpoint"></select><div id="spec"></div>',
    );
    const context = new URLSearchParams(location.search);
    const target = context.get("route") || "/quote";
    const [ticker, separator, venue] = (context.get("symbol") || "").split(/([@:])/);
    $("streamTab").onclick = streamDialog;
    function choices() {
      const term = $("routeSearch").value.trim().toLowerCase();
      const rows = catalog.filter((c) =>
        (c.route + " " + c.title + " " + c.section)
          .toLowerCase()
          .includes(term),
      );
      $("routes").innerHTML = rows
        .map(
          (c) =>
            '<option value="' +
            esc(c.route) +
            '">' +
            esc((access(c.plan) ? "" : "🔒 ") + c.method + " " + c.route) +
            "</option>",
        )
        .join("");
      if (!term) $("routes").value = ticker && catalog.some(c=>c.route===target) ? target : "/price";
      syncSelects($("routes"));
      draw();
    }
    function draw() {
      requestId++;
      const c = catalog.find((x) => x.route === $("routes").value);
      if (!c) {
        $("spec").innerHTML = "<p>No matching endpoints.</p>";
        return;
      }
      const isBatch = c.method === "POST";
      const can = access(c.plan);
      const example = {};
      for (const p of c.params) {
        if (
          p.required ||
          (c.requiredAny.includes(p.name) && p.name === "symbol")
        )
          example[p.name] = p.example ?? (p.name === "symbol" ? "AAPL" : "");
      }
      if (ticker && c.params.some(p=>p.name==="symbol")) {
        example.symbol=ticker;
        const field=separator==="@"?"mic_code":"exchange";
        if (venue && c.params.some(p=>p.name===field)) example[field]=venue;
      }
      const template = isBatch
        ? [{ route: "/price", params: { symbol: "AAPL" } }]
        : example;
      $("spec").innerHTML =
        "<h3>" +
        esc(c.title) +
        "</h3><p>" +
        esc(c.description) +
        '</p><div class="kv"><span>Starting plan</span><b>' +
        esc(c.plan.split(",").map(name).join(" / ")) +
        '</b></div><div class="kv"><span>Credit cost</span><b>' +
        esc(
          c.cost
            ? c.cost + " per " + c.unit
            : isBatch
              ? "Sum of batch items"
              : "Unspecified",
        ) +
        '</b></div><p><a target="_blank" rel="noreferrer" href="' +
        esc(c.source) +
        '">Official reference ↗</a></p><details><summary>' +
        c.params.length +
        " parameter definitions</summary>" +
        c.params
          .map(
            (p) =>
              "<p><strong>" +
              esc(p.name) +
              "</strong> " +
              (p.required ? "· Required" : "") +
              "<br>" +
              esc(p.description) +
              "</p>",
          )
          .join("") +
        '</details><label for="values">' +
        (isBatch ? "Batch of GET operations" : "Request parameters") +
        ' · JSON</label><textarea id="values" spellcheck="false">' +
        esc(JSON.stringify(template, null, 2)) +
        '</textarea><div class="actions"><button id="run" class="primary" ' +
        (can ? "" : "disabled") +
        ">" +
        icon(can ? "play" : "lock") +
        (can
          ? "Run request"
          : "Locked · " + esc(c.plan.split(",").map(name).join(" / "))) +
        '</button><span class="subtle" id="cost"></span></div><pre id="result" aria-live="polite" hidden></pre>';
      function estimate() {
        try {
          const values = JSON.parse($("values").value);
          const items = isBatch ? values : [{ route: c.route, params: values }];
          if (!Array.isArray(items)) throw Error();
          let n = 0;
          for (const item of items) {
            const s = catalog.find(
              (x) => x.route === item.route && x.method === "GET",
            );
            if (!s?.cost) throw Error();
            n +=
              s.cost *
              (s.unit === "symbol"
                ? Math.max(
                    1,
                    ...["symbol", "isin", "figi", "cusip"].map(
                      (k) => String(item.params?.[k] || "").split(",").length,
                    ),
                  )
                : 1);
          }
          $("cost").textContent =
            "Up to " + n + " credit" + (n === 1 ? "" : "s");
        } catch {
          $("cost").textContent = "Cost unavailable";
        }
      }
      $("values").oninput = estimate;
      estimate();
      $("run").onclick = async () => {
        const ticket = ++requestId,
          btn = $("run"),
          out = $("result");
        btn.disabled = true;
        out.hidden = false;
        out.textContent = "Requesting data…";
        try {
          const v = JSON.parse($("values").value);
          const d = await api(
            "/api/run",
            isBatch
              ? { route: c.route, items: v }
              : { route: c.route, params: v },
          );
          if (ticket === requestId)
            out.textContent =
              typeof d.result === "string"
                ? d.result
                : JSON.stringify(d.result, null, 2);
        } catch (e) {
          if (ticket === requestId) out.textContent = e.message;
        } finally {
          if (ticket === requestId) btn.disabled = !can;
        }
      };
    }
    $("routes").onchange = draw;
    $("routeSearch").oninput = choices;
    choices();
  }
  $("explorer").onclick = () => void openExplorer();
  function streamDialog() {
    modal(
      "Price stream",
      '<p>Market Charts shares one upstream subscription across chart viewers and agents. Open Feed settings on the chart to connect a symbol and inspect the streaming candles.</p><a class="raised" href="/">Open market charts</a>',
    );
  }
  return { loadCatalog, canAccess: access, accountChecked: () => plan.plan !== "loading" };
}
