import { diagnostics } from "./diagnostics.js";
import "./opening-guide.js";

(() => {
  const DEFAULTS = { engine: "lite", multiPv: 3, palette: "classic", showOpponent: false, showEvalBar: false, myColor: "auto", depth: 12, maia3Elo: 1500, maia3Temp: 0, maia3TopP: 1, paused: false, openingFocus: null };
  const MAIA_RATINGS = [1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 1900];
  const ENGINE_LABEL = {
    lite: "Stockfish Lite",
    full: "Stockfish Full",
    ...Object.fromEntries(MAIA_RATINGS.map((rating) => [`maia-${rating}`, `Maia ${rating}`])),
    "maia3-5m": "Maia 3 5M",
    "maia3-23m": "Maia 3 23M",
    "maia3-79m": "Maia 3 79M",
  };
  const KEY = "kibitz.config";
  const PREVIEW_KEY = "kibitz.popup.preview";
  const API = "http://localhost:4173";
  const CLIENT = `popup-${crypto.randomUUID()}`;
  const ORIGINS = [
    "https://lichess.org/*",
    "https://www.chess.com/*",
    "https://chess.com/*",
    "http://localhost:4173/*",
    "http://127.0.0.1:4173/*",
  ];
  const IS_FIREFOX = (() => {
    try {
      return globalThis.chrome?.runtime?.getURL?.("")?.startsWith("moz-extension://") === true;
    } catch {
      return false;
    }
  })();

  const storage = (() => {
    try {
      return globalThis.chrome?.storage?.local ?? null;
    } catch {
      return null;
    }
  })();

  const $ = (id) => document.getElementById(id);
  const dot = $("status-dot");
  const statusText = $("status-text");
  const engineSelect = $("engine");
  const engineNoteEl = $("engine-note");
  const maia3EloRow = $("maia3-elo-row");
  const maia3EloSelect = $("maia3-elo");
  const maia3TempRow = $("maia3-temp-row");
  const maia3TempSelect = $("maia3-temp");
  const maia3TopPRow = $("maia3-topp-row");
  const maia3TopPSelect = $("maia3-topp");
  const depthSelect = $("depth");
  const colorSelect = $("color");
  const opponentInput = $("opponent");
  const evalInput = $("eval-bar");
  const openingSearch = $("opening-search");
  const openingResults = $("opening-results");
  const openingSelected = $("opening-selected");
  const openingSelectedText = $("opening-selected-text");
  const openingClear = $("opening-clear");
  const openingNote = $("opening-note");
  const versionLabel = $("version");
  const resetSettingsBtn = $("reset-settings");
  const resetDialog = $("reset-dialog");
  const resetCancelBtn = $("reset-cancel");
  const resetConfirmBtn = $("reset-confirm");
  const copyFenBtn = $("copy-fen");
  const openAnalysisLink = $("open-analysis");
  const siteAccess = $("site-access");
  const grantAccessBtn = $("grant-access");

  let config = { ...DEFAULTS };
  let healthTimer = null;
  let ensuring = null;
  let positionRead = 0;
  let copyTimer = null;
  let notInstalledNote = "";
  let lastEnsureAt = 0;
  let requestSeq = 0;
  let usingBuiltin = false;
  let openingBookPromise = null;

  const isMaia = (kind) => String(kind).startsWith("maia-");
  const isMaia3 = (kind) => String(kind).startsWith("maia3-");
  const engineLabel = (kind) => ENGINE_LABEL[kind] || kind;

  function serverOfflineNote(kind = config.engine) {
    return `${engineLabel(kind)} needs the local server; Stockfish Lite works built in.`;
  }

  function engineNote(kind) {
    if (kind === "lite") return "Fast start, small network. Good for quick hints.";
    if (kind === "full") return "Stronger network. Adds a short load and more memory.";
    if (isMaia3(kind)) {
      return `Human-like transformer (${String(kind).slice(6).toUpperCase()}) at ${config.maia3Elo || 1500}. CPU. Temperature 0 is best; above 0 samples, and Top P cuts the unlikely tail.`;
    }
    if (isMaia(kind)) {
      return `Human-like moves at ${String(kind).slice(5)} strength. Uses one node, so depth does not apply.`;
    }
    return "";
  }

  function setupHint(kind) {
    if (isMaia3(kind)) return "That engine is not installed. Run npm run setup:maia3.";
    if (isMaia(kind)) return "That engine is not installed. Run npm run setup:maia.";
    return "That engine is not installed. Run npm install and restart the server.";
  }

  function analysisHref(fen, color) {
    const side = color === "b" ? "black" : color === "w" ? "white" : "";
    const query = side ? `?color=${side}` : "";
    return fen
      ? `https://lichess.org/analysis/${fen.replace(/ /g, "_")}${query}`
      : "https://lichess.org/analysis";
  }

  // chrome.storage is callback-based in Firefox and promise-based in newer
  // Chromium. Wrapping the callback form keeps both paths on one code path.
  function loadConfig() {
    if (storage) {
      return new Promise((resolve) => {
        try {
          storage.get(KEY, (data) => {
            void chrome.runtime?.lastError;
            resolve(data?.[KEY] && typeof data[KEY] === "object" ? { ...DEFAULTS, ...data[KEY] } : { ...DEFAULTS });
          });
        } catch {
          resolve({ ...DEFAULTS });
        }
      });
    }
    try {
      return Promise.resolve({ ...DEFAULTS, ...JSON.parse(localStorage.getItem(PREVIEW_KEY) || "{}") });
    } catch {
      return Promise.resolve({ ...DEFAULTS });
    }
  }

  function saveConfig() {
    const snapshot = { ...config };
    if (storage) {
      return new Promise((resolve) => {
        try {
          storage.set({ [KEY]: snapshot }, () => {
            void chrome.runtime?.lastError;
            resolve();
          });
        } catch {
          resolve();
        }
      });
    }
    try {
      localStorage.setItem(PREVIEW_KEY, JSON.stringify(snapshot));
    } catch {
      // preview storage denied
    }
    return Promise.resolve();
  }

  function render() {
    for (const button of document.querySelectorAll("[data-n]")) {
      button.classList.toggle("on", Number(button.dataset.n) === config.multiPv);
    }
    if (engineSelect.value !== config.engine) engineSelect.value = config.engine;
    if (![...depthSelect.options].some((option) => option.value === String(config.depth))) {
      const option = document.createElement("option");
      option.value = String(config.depth);
      option.textContent = String(config.depth);
      depthSelect.append(option);
    }
    depthSelect.value = String(config.depth);
    const maia = isMaia(config.engine);
    const maia3 = isMaia3(config.engine);
    depthSelect.disabled = maia || maia3;
    depthSelect.title = maia || maia3 ? "Maia uses a fixed policy; depth does not apply." : "";
    if (!maia3EloSelect.options.length) {
      for (let rating = 600; rating <= 2600; rating += 100) {
        maia3EloSelect.add(new Option(String(rating), String(rating)));
      }
    }
    maia3EloRow.hidden = !maia3;
    maia3EloSelect.value = String(config.maia3Elo || 1500);
    const temp = Number(config.maia3Temp) || 0;
    maia3TempRow.hidden = !maia3;
    maia3TempSelect.value = String(temp);
    maia3TopPRow.hidden = !maia3;
    maia3TopPSelect.value = String(config.maia3TopP || 1);
    maia3TopPSelect.disabled = temp <= 0;
    maia3TopPSelect.title = temp <= 0 ? "Top P only applies when temperature is above 0." : "";
    colorSelect.value = config.myColor;
    opponentInput.checked = Boolean(config.showOpponent);
    evalInput.checked = Boolean(config.showEvalBar);
    const selectedOption = engineSelect.querySelector(`option[value="${config.engine}"]`);
    if (!selectedOption?.disabled) notInstalledNote = "";
    engineNoteEl.textContent = notInstalledNote || engineNote(config.engine);
    const manifest = globalThis.chrome?.runtime?.getManifest?.();
    versionLabel.textContent = manifest ? `v${manifest.version}` : "Preview";
    renderOpeningFocus();
  }

  function setStatus(state, text) {
    dot.className = `dot ${state}`;
    statusText.textContent = text;
  }

  function openingGuide() {
    return globalThis.__kibitzOpening ?? null;
  }

  function clearOpeningResults() {
    if (!openingResults) return;
    if (typeof openingResults.replaceChildren === "function") openingResults.replaceChildren();
    else if (Array.isArray(openingResults.options)) openingResults.options = [];
    openingResults.hidden = true;
  }

  function renderOpeningFocus() {
    const guide = openingGuide();
    const focus = guide?.focusFromOpening?.(config.openingFocus) ?? null;
    if (openingSelected) openingSelected.hidden = !focus;
    if (openingSelectedText) {
      openingSelectedText.textContent = focus
        ? `${focus.eco} · ${focus.name} — ${focus.moves.join(" ")}`
        : "";
    }
    if (openingClear) openingClear.hidden = !focus;
  }

  function ensureOpeningBook() {
    const guide = openingGuide();
    if (!guide || typeof guide.getBook !== "function") {
      return Promise.reject(new Error("Opening book unavailable."));
    }
    if (!openingBookPromise) {
      openingBookPromise = guide.getBook().catch((error) => {
        openingBookPromise = null;
        throw error;
      });
    }
    return openingBookPromise;
  }

  async function searchOpening() {
    const guide = openingGuide();
    const query = openingSearch?.value?.trim?.() ?? "";
    clearOpeningResults();
    if (openingNote) openingNote.textContent = "";
    if (!query || !guide) return;
    if (openingNote) openingNote.textContent = "Loading opening book…";
    let book;
    try {
      book = await ensureOpeningBook();
    } catch {
      if (openingNote) openingNote.textContent = "Opening book unavailable. Reload the extension and retry.";
      return;
    }
    if ((openingSearch?.value?.trim?.() ?? "") !== query) return;
    const matches = guide.searchOpenings(book, query, 6);
    if (!matches.length) {
      if (openingNote) openingNote.textContent = "No matching openings. Try a shorter name or an ECO code.";
      return;
    }
    if (openingNote) openingNote.textContent = "Unrated games only. Choose an opening to guide your next moves.";
    openingResults.hidden = false;
    for (const match of matches) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "opening-result";
      button.textContent = `${match.eco} · ${match.name} — ${match.moves.join(" ")}`;
      button.addEventListener("click", () => {
        const focus = guide.focusFromOpening(match);
        if (!focus) return;
        config.openingFocus = focus;
        if (openingSearch) openingSearch.value = "";
        clearOpeningResults();
        if (openingNote) openingNote.textContent = "Opening focus set. Unrated games and study only.";
        render();
        void saveConfig();
      });
      openingResults.append(button);
    }
  }

  function backgroundRequest(path, client, seq, timeout) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(
          { type: "kibitz:fetch", path, client, seq, timeout },
          (response) => {
            if (chrome.runtime.lastError) {
              resolve({ ok: false, status: 0, error: "connection" });
              return;
            }
            resolve(response || { ok: false, status: 0, error: "connection" });
          }
        );
      } catch {
        resolve({ ok: false, status: 0, error: "connection" });
      }
    });
  }

  function directRequest(path, client, seq, timeout) {
    const headers = { "x-kibitz-client": String(client) };
    if (seq) headers["x-kibitz-seq"] = String(seq);
    return fetch(`${API}${path}`, {
      cache: "no-store",
      redirect: "error",
      headers,
      signal: AbortSignal.timeout(timeout),
    }).then(async (response) => {
      if (!response.ok) return { ok: false, status: Number(response.status) || 0 };
      return { ok: true, status: Number(response.status) || 0, body: await response.text() };
    }).catch(() => ({ ok: false, status: 0, error: "connection" }));
  }

  function requestApi(path, { role, timeout }) {
    const seq = ++requestSeq;
    const client = `${CLIENT}-${role}-${seq}`;
    if (globalThis.chrome?.runtime?.sendMessage) {
      return backgroundRequest(path, client, seq, timeout);
    }
    return directRequest(path, client, seq, timeout);
  }

  async function readApi(endpoint) {
    const response = await requestApi(`/api/${endpoint}`, { role: endpoint, timeout: 2500 });
    if (!response?.ok) return null;
    try {
      return JSON.parse(response.body);
    } catch {
      return null;
    }
  }

  async function loadEngines() {
    const data = await readApi("engines");
    if (!Array.isArray(data?.engines)) return;
    const builtin = data.builtin === true;
    usingBuiltin = builtin;
    for (const item of data.engines) {
      if (!Object.hasOwn(ENGINE_LABEL, item?.id)) continue;
      const option = engineSelect.querySelector(`option[value="${item.id}"]`);
      if (!option) continue;
      const available = Boolean(item.available);
      option.disabled = !available;
      if (builtin) {
        if (!available) option.textContent = `${item.label} (requires server)`;
        else option.textContent = item.id === "lite" ? "Stockfish Lite (built-in)" : item.label;
      } else {
        option.textContent = available ? item.label : `${item.label} (not installed)`;
      }
    }
    if (engineSelect.selectedOptions[0]?.disabled) {
      notInstalledNote = builtin ? serverOfflineNote(config.engine) : setupHint(config.engine);
      engineNoteEl.textContent = notInstalledNote;
    } else if (notInstalledNote) {
      notInstalledNote = "";
      engineNoteEl.textContent = engineNote(config.engine);
    }
  }

  async function refreshHealth() {
    const data = await readApi("health");
    if (!data) {
      setStatus("offline", "Server offline. Run npm start.");
      return null;
    }
    const label = data.label || engineLabel(data.engine);
    if (data.builtin === true) {
      if (!usingBuiltin) {
        usingBuiltin = true;
        void loadEngines();
      }
      if (data.engine !== config.engine) {
        setStatus("offline", serverOfflineNote(config.engine));
        return data;
      }
      if (!data.ready) {
        setStatus("pending", `Loading ${label}…`);
        return data;
      }
      setStatus("online", `${label} ready`);
      return data;
    }
    if (usingBuiltin) {
      usingBuiltin = false;
      notInstalledNote = "";
      void loadEngines();
    }
    if (!data.ready) {
      setStatus("pending", `Loading ${label}…`);
      return data;
    }
    if (data.engine !== config.engine) {
      if (notInstalledNote) {
        setStatus("offline", notInstalledNote);
        return data;
      }
      setStatus("pending", `Starting ${engineLabel(config.engine)}…`);
      if (data.ready && Date.now() - lastEnsureAt > 5000) {
        ensuring = null;
        ensureEngine();
      }
      return data;
    }
    setStatus("online", `${label} ready`);
    return data;
  }

  function pollUntilReady(kind, tries = 40) {
    clearTimeout(healthTimer);
    healthTimer = setTimeout(async () => {
      const data = await refreshHealth();
      if (tries <= 0) return;
      if (data && (data.engine !== kind || !data.ready)) pollUntilReady(kind, tries - 1);
    }, 500);
  }

  async function ensureEngine() {
    if (ensuring === config.engine) return;
    ensuring = config.engine;
    lastEnsureAt = Date.now();
    setStatus("pending", `Starting ${engineLabel(config.engine)}…`);
    let data;
    try {
      const response = await requestApi(`/api/engine?name=${encodeURIComponent(config.engine)}`, {
        role: "engine",
        timeout: 5000,
      });
      if (!response?.ok) {
        ensuring = null;
        return;
      }
      data = JSON.parse(response.body);
    } catch {
      ensuring = null;
      // server offline, health polling will report it
      return;
    }
    if (data && data.available === false) {
      ensuring = null;
      notInstalledNote = data.builtin === true ? serverOfflineNote(config.engine) : setupHint(config.engine);
      setStatus("offline", notInstalledNote);
      engineNoteEl.textContent = notInstalledNote;
      return;
    }
    pollUntilReady(config.engine);
  }

  async function selectEngine(kind) {
    if (config.engine === kind) return;
    config.engine = kind;
    render();
    await saveConfig();
    ensuring = null;
    ensureEngine();
  }

  async function resetSettings() {
    const previousEngine = config.engine;
    config = { ...DEFAULTS, uiPos: null };
    notInstalledNote = "";
    render();
    await saveConfig();
    if (config.engine !== previousEngine) {
      ensuring = null;
      ensureEngine();
    }
  }

  function permissionsApi() {
    try {
      return globalThis.chrome?.permissions ?? null;
    } catch {
      return null;
    }
  }

  function hasSiteAccess() {
    const permissions = permissionsApi();
    if (!permissions?.contains) return null;
    return new Promise((resolve) => {
      try {
        permissions.contains({ origins: ORIGINS }, (granted) => {
          resolve(chrome.runtime?.lastError ? null : granted);
        });
      } catch {
        resolve(null);
      }
    });
  }

  async function refreshSiteAccess() {
    if (IS_FIREFOX && siteAccess) siteAccess.hidden = (await hasSiteAccess()) !== false;
  }

  async function copyDiagnostics(includeFen) {
    const note = $("diagnostics-note");
    const buttons = [$("copy-diagnostics"), $("copy-diagnostics-fen")];
    if (buttons[0].hasAttribute("aria-disabled")) return;
    for (const button of buttons) button.setAttribute("aria-disabled", "true");
    note.textContent = "Checking the local server…";
    try {
      const [health, inventory, granted, tab] = await Promise.all([
        readApi("health"), readApi("engines"), hasSiteAccess(),
        new Promise((resolve) => messageActiveTab({ type: "kibitz:diagnostics", includeFen }, resolve)),
      ]);
      const runtime = globalThis.chrome?.runtime;
      const report = diagnostics({
        manifest: runtime?.getManifest?.(), extensionId: runtime?.id, userAgent: navigator.userAgent,
        siteAccess: granted, selected: config.engine, labels: ENGINE_LABEL, health, inventory, tab, includeFen,
      });
      if (includeFen && !report.fen) {
        note.textContent = "No position available. Open a board and retry.";
        return;
      }
      try {
        await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
        note.textContent = includeFen ? "Copied with the current FEN." : "Copied without game data.";
      } catch {
        note.textContent = "Copy failed. Check clipboard access and retry.";
      }
    } finally {
      for (const button of buttons) button.removeAttribute("aria-disabled");
    }
  }

  function bind() {
    $("copy-diagnostics").addEventListener("click", () => copyDiagnostics(false));
    $("copy-diagnostics-fen").addEventListener("click", () => copyDiagnostics(true));
    if (grantAccessBtn) {
      grantAccessBtn.addEventListener("click", () => {
        const permissions = permissionsApi();
        if (!permissions?.request) return;
        grantAccessBtn.disabled = true;
        permissions.request({ origins: ORIGINS }, (granted) => {
          void chrome.runtime?.lastError;
          grantAccessBtn.disabled = false;
          if (!granted) {
            setStatus("offline", "Site access was not enabled.");
            return;
          }
          siteAccess.hidden = true;
          setStatus("pending", "Site access enabled. Reload the game tab.");
          loadEngines();
          refreshHealth();
        });
      });
    }
    engineSelect.addEventListener("change", () => selectEngine(engineSelect.value));
    for (const button of document.querySelectorAll("[data-n]")) {
      button.addEventListener("click", () => {
        config.multiPv = Number(button.dataset.n);
        render();
        saveConfig();
      });
    }
    depthSelect.addEventListener("change", () => {
      config.depth = Number(depthSelect.value);
      saveConfig();
    });
    maia3EloSelect.addEventListener("change", () => {
      const elo = Number(maia3EloSelect.value);
      if (!Number.isFinite(elo)) return;
      config.maia3Elo = elo;
      render();
      saveConfig();
    });
    maia3TempSelect.addEventListener("change", () => {
      config.maia3Temp = Number(maia3TempSelect.value);
      render();
      saveConfig();
    });
    maia3TopPSelect.addEventListener("change", () => {
      config.maia3TopP = Number(maia3TopPSelect.value);
      render();
      saveConfig();
    });
    colorSelect.addEventListener("change", () => {
      config.myColor = colorSelect.value;
      saveConfig();
    });
    opponentInput.addEventListener("change", () => {
      config.showOpponent = opponentInput.checked;
      saveConfig();
    });
    evalInput.addEventListener("change", () => {
      config.showEvalBar = evalInput.checked;
      saveConfig();
    });
    if (openingSearch) {
      openingSearch.addEventListener("input", () => { void searchOpening(); });
      openingSearch.addEventListener("focus", () => {
        ensureOpeningBook().catch(() => {});
      });
    }
    if (openingClear) {
      openingClear.addEventListener("click", () => {
        config.openingFocus = null;
        if (openingSearch) openingSearch.value = "";
        clearOpeningResults();
        if (openingNote) openingNote.textContent = "Opening focus cleared.";
        render();
        void saveConfig();
      });
    }
    if (resetSettingsBtn && resetDialog) {
      resetSettingsBtn.addEventListener("click", () => {
        if (typeof resetDialog.showModal === "function") {
          if (!resetDialog.open) resetDialog.showModal();
        } else {
          resetDialog.setAttribute("open", "");
        }
      });
    }
    if (resetCancelBtn && resetDialog) {
      resetCancelBtn.addEventListener("click", () => {
        if (typeof resetDialog.close === "function") {
          resetDialog.close();
        } else {
          resetDialog.removeAttribute("open");
        }
      });
    }
    if (resetConfirmBtn && resetDialog) {
      resetConfirmBtn.addEventListener("click", async () => {
        if (typeof resetDialog.close === "function") {
          resetDialog.close();
        } else {
          resetDialog.removeAttribute("open");
        }
        await resetSettings();
      });
    }
    if (copyFenBtn) {
      copyFenBtn.addEventListener("click", () => {
        if (copyFenBtn.hasAttribute("aria-disabled")) return;
        copyFenBtn.setAttribute("aria-disabled", "true");
        readActiveFen(async (fen) => {
          let label = "No FEN";
          if (fen) {
            try {
              await navigator.clipboard.writeText(fen);
              label = "Copied";
            } catch {
              label = "Copy failed";
            }
          }
          copyFenBtn.removeAttribute("aria-disabled");
          copyFenBtn.textContent = label;
          clearTimeout(copyTimer);
          copyTimer = setTimeout(() => { copyFenBtn.textContent = "Copy FEN"; }, 1500);
        });
      });
    }
    if (openAnalysisLink) {
      openAnalysisLink.addEventListener("click", (event) => {
        if (!globalThis.chrome?.tabs?.create) return;
        event.preventDefault();
        readActiveFen((_fen, url) => chrome.tabs.create({ url }));
      });
    }
    if (storage && globalThis.chrome?.storage?.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== "local" || !changes[KEY]?.newValue) return;
        const previousEngine = config.engine;
        config = { ...DEFAULTS, ...changes[KEY].newValue };
        render();
        if (config.engine !== previousEngine) {
          ensuring = null;
          ensureEngine();
        }
      });
    }
  }

  function messageActiveTab(message, callback) {
    if (!globalThis.chrome?.tabs?.query || !globalThis.chrome?.tabs?.sendMessage) {
      callback(null);
      return;
    }
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tabId = tabs?.[0]?.id;
      if (chrome.runtime.lastError || !tabId) {
        callback(null);
        return;
      }
      chrome.tabs.sendMessage(tabId, message, (res) => {
        callback(chrome.runtime.lastError ? null : res);
      });
    });
  }

  function readActiveFen(callback) {
    const read = ++positionRead;
    messageActiveTab({ type: "kibitz:getFen" }, (res) => {
      const url = analysisHref(res?.fen, res?.color);
      // An initial read can finish after the user's click. Never put its older URL back.
      if (openAnalysisLink && read === positionRead) openAnalysisLink.href = url;
      callback?.(res?.fen, url);
    });
  }

  async function init() {
    config = await loadConfig();
    render();
    bind();
    refreshSiteAccess();
    if (copyFenBtn) copyFenBtn.disabled = false;
    readActiveFen();
    await loadEngines();
    const data = await refreshHealth();
    if (data && (data.engine !== config.engine || !data.ready)) {
      ensuring = null;
      ensureEngine();
    } else if (data) {
      ensuring = config.engine;
    }
    setInterval(refreshHealth, 2000);
  }

  init();
})();
