"use strict";
(() => {
  const $ = (id) => document.getElementById(id);
  let csrf = "";
  let inspectorTimer;

  function say(text, isError) {
    const el = $("message");
    el.textContent = text;
    el.className = isError ? "error" : "";
  }

  async function api(method, path, body) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (csrf) headers["X-CSRF-Token"] = csrf;
    const res = await fetch(`/admin/api${path}`, {
      method,
      headers,
      credentials: "same-origin",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && path !== "/login") showLogin();
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  function showLogin() {
    csrf = "";
    $("app").hidden = true;
    $("login").hidden = false;
  }

  function el(tag, props, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  }

  function showAdminPage(id) {
    for (const tab of document.querySelectorAll(".admin-nav [role=tab]")) {
      const selected = tab.getAttribute("aria-controls") === id;
      tab.setAttribute("aria-selected", String(selected));
    }
    for (const panel of document.querySelectorAll("#app [role=tabpanel]")) panel.hidden = panel.id !== id;
  }

  async function loadSettings() {
    const { settings } = await api("GET", "/settings");
    const root = $("settings");
    root.replaceChildren();
    let group = "";
    for (const s of settings) {
      if (s.group !== group) {
        group = s.group;
        root.append(el("h3", { className: "group" }, group));
      }
      const input = el("input", {
        name: s.key,
        type: s.secret ? "password" : "text",
        value: s.value,
        autocomplete: "off",
        placeholder: s.secret ? (s.isSet ? "(set - leave blank to keep)" : "(not set)") : "",
      });
      input.dataset.original = s.value;
      root.append(el("label", { className: "setting" }, el("code", {}, s.key), input, el("small", {}, s.description)));
    }
  }

  async function loadCimd() {
    const { documents } = await api("GET", "/cimd");
    const root = $("cimd-list");
    root.replaceChildren();
    for (const d of documents) {
      const area = el("textarea", { rows: 10, spellcheck: false, value: JSON.stringify(d.document, null, 2) });
      const save = el("button", { type: "button" }, "Save");
      save.addEventListener("click", () => run(async () => {
        await api("PUT", `/cimd/${d.name}`, { document: JSON.parse(area.value) });
        say(`Saved ${d.url}`);
        await loadCimd();
      }));
      const copy = el("button", { type: "button", className: "secondary" }, "Copy to Clipboard");
      copy.addEventListener("click", () => run(async () => {
        await navigator.clipboard.writeText(area.value);
        say(`Copied ${d.name} CIMD JSON to clipboard.`);
      }));
      const del = el("button", { type: "button", className: "danger" }, d.builtin ? "Reset to default" : "Delete");
      del.disabled = d.builtin && !d.modified;
      del.addEventListener("click", () => run(async () => {
        if (!confirm(`${d.builtin ? "Reset" : "Delete"} ${d.name}?`)) return;
        await api("DELETE", `/cimd/${d.name}`);
        say(`${d.builtin ? "Reset" : "Deleted"} ${d.name}`);
        await loadCimd();
      }));
      const link = el("a", { href: `/cimd/${d.name}.json`, target: "_blank", rel: "noopener" }, d.url);
      const title = el("strong", {}, d.name);
      if (d.modified && d.builtin) title.append(el("span", { className: "badge" }, "edited"));
      if (!d.builtin) title.append(el("span", { className: "badge" }, "custom"));
      root.append(el("div", { className: "doc" }, title, " ", link, area, el("div", { className: "actions" }, save, copy, del)));
    }
  }

  async function loadInspector() {
    const { events } = await api("GET", "/inspector");
    const root = $("inspector-events");
    root.replaceChildren();
    if (!events.length) {
      root.append(el("p", { className: "inspector-empty" }, "Waiting for an authenticated MCP request."));
      return;
    }
    for (const event of events) {
      const details = Object.entries(event.details).map(([key, value]) => {
        const shown = Array.isArray(value) ? (value.length ? value.join(", ") : "none") : value === null || value === "" ? "none" : String(value);
        return el("div", { className: "inspector-detail" }, el("dt", {}, key), el("dd", {}, shown));
      });
      root.append(el("article", { className: `inspector-event ${event.kind}` },
        el("div", { className: "inspector-event-title" }, el("strong", {}, event.title), el("time", { dateTime: event.at }, new Date(event.at).toLocaleTimeString())),
        el("dl", {}, ...details)));
    }
  }

  async function loadTokenDiagnostics() {
    const diagnostics = await api("GET", "/token-diagnostics");
    const root = $("token-diagnostics-content");
    root.replaceChildren();
    const sections = [
      ["Latest MCP caller access token", diagnostics.mcpAccessToken, "No verified MCP access token has been seen since this process started."],
      ["MCP client ID token", diagnostics.mcpClientIdToken, "The MCP client keeps its ID token; it is not sent to this server."],
      ["Admin console ID token", diagnostics.adminIdToken, "No Ping ID token has been recorded for an admin login in this process."],
      ["FHIR agent access token", diagnostics.fhirAccessToken, "No FHIR service token has been acquired in this process. This appears when FHIR_AUTH=client_credentials and a FHIR request obtains a token."],
      ["Latest rejected admin ID token", diagnostics.rejectedAdminIdToken, "No admin Ping sign-in has been rejected since this process started."],
      ["Latest rejected MCP access token", diagnostics.rejectedMcpAccessToken, "No MCP access token has been rejected since this process started."],
    ];
    for (const [title, snapshot, emptyMessage] of sections) {
      const article = el("article", { className: "token-snapshot" });
      article.append(el("h3", {}, title));
      if (snapshot && snapshot.available === false) {
        article.append(el("p", { className: "note" }, snapshot.reason));
      } else if (snapshot) {
        article.append(el("p", { className: "token-meta" }, `${snapshot.format} | ${snapshot.verification} | observed ${new Date(snapshot.observedAt).toLocaleString()}`));
        if (snapshot.rejectionReason) article.append(el("p", { className: "token-rejection" }, `Rejected: ${snapshot.rejectionReason}`));
        const code = el("code", {}, JSON.stringify(snapshot.claims ?? {}, null, 2));
        article.append(el("pre", {}, code));
      } else {
        article.append(el("p", { className: "note" }, emptyMessage));
      }
      root.append(article);
    }
  }

  function openInspector() {
    $("inspector-panel").hidden = false;
    $("inspector-launcher").setAttribute("aria-expanded", "true");
    run(loadInspector);
    clearInterval(inspectorTimer);
    inspectorTimer = setInterval(() => run(loadInspector), 2000);
  }

  function closeInspector() {
    $("inspector-panel").hidden = true;
    $("inspector-launcher").setAttribute("aria-expanded", "false");
    clearInterval(inspectorTimer);
  }

  async function run(fn) {
    try {
      await fn();
    } catch (error) {
      say(error.message, true);
    }
  }

  function afterRestart(result) {
    if (!result.restarting) return say("No settings changed.");
    say("Saved. The server is restarting; this page reloads when it is back.");
    const timer = setInterval(async () => {
      try {
        const res = await fetch("/healthz", { cache: "no-store" });
        if (res.ok) {
          clearInterval(timer);
          location.reload();
        }
      } catch { /* still restarting */ }
    }, 2000);
  }

  async function enter() {
    $("login").hidden = true;
    $("app").hidden = false;
    showAdminPage("settings");
    await loadSettings();
    await loadCimd();
    await loadTokenDiagnostics();
  }

  async function showLoginMethods() {
    const methods = await api("GET", "/login-methods");
    $("login-form").hidden = !methods.password;
    $("login-oidc").hidden = !methods.oidc;
    $("login-divider").hidden = !(methods.password && methods.oidc);
  }

  $("login-form").addEventListener("submit", (event) => {
    event.preventDefault();
    run(async () => {
      ({ csrf } = await api("POST", "/login", { username: $("username").value, password: $("password").value }));
      $("password").value = "";
      say("");
      await enter();
    });
  });
  $("login-oidc").addEventListener("click", () => location.assign("/admin/oidc/start"));

  for (const tab of document.querySelectorAll(".admin-nav [role=tab]")) {
    tab.addEventListener("click", () => showAdminPage(tab.getAttribute("aria-controls")));
  }

  $("logout").addEventListener("click", () => run(async () => {
    await api("POST", "/logout", {});
    closeInspector();
    showLogin();
  }));

  $("inspector-launcher").addEventListener("click", () => {
    if ($("inspector-panel").hidden) openInspector();
    else closeInspector();
  });
  $("inspector-close").addEventListener("click", closeInspector);
  $("inspector-clear").addEventListener("click", () => run(async () => {
    await api("DELETE", "/inspector");
    await loadInspector();
  }));

  $("token-refresh").addEventListener("click", () => run(loadTokenDiagnostics));
  $("token-clear").addEventListener("click", () => run(async () => {
    await api("DELETE", "/token-diagnostics");
    say("In-memory token snapshots cleared.");
    await loadTokenDiagnostics();
  }));

  $("settings-form").addEventListener("submit", (event) => {
    event.preventDefault();
    run(async () => {
      const values = {};
      for (const input of $("settings").querySelectorAll("input")) {
        if (input.value !== input.dataset.original) values[input.name] = input.value;
      }
      if (Object.keys(values).length === 0) return say("No settings changed.");
      afterRestart(await api("PUT", "/settings", { values }));
    });
  });

  $("export").addEventListener("click", () => run(async () => {
    const data = await api("GET", "/export");
    const link = el("a", {
      href: URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" })),
      download: "bxhealth-fhir-mcp-settings.json",
    });
    link.click();
    URL.revokeObjectURL(link.href);
  }));

  $("import").addEventListener("click", () => $("import-file").click());
  $("import-file").addEventListener("change", (event) => run(async () => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    const data = JSON.parse(await file.text());
    if (!confirm("Import these settings and CIMD documents? Changed settings restart the server.")) return;
    const result = await api("POST", "/import", data);
    await loadCimd();
    afterRestart(result);
  }));

  $("cimd-new").addEventListener("submit", (event) => {
    event.preventDefault();
    run(async () => {
      const result = await api("PUT", `/cimd/${$("new-name").value}`, { document: JSON.parse($("new-doc").value) });
      say(`Added ${result.url}`);
      $("new-name").value = "";
      await loadCimd();
    });
  });

  run(async () => {
    try {
      ({ csrf } = await api("GET", "/session"));
      await enter();
    } catch {
      showLogin();
      await run(showLoginMethods);
      const params = new URLSearchParams(location.search);
      if (params.has("loginError")) say("Ping sign-in failed. Check your authorization server setup and admin allowlist.", true);
      history.replaceState(null, "", location.pathname);
    }
  });
})();
