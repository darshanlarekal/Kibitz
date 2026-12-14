import { diagnostics } from "./diagnostics.js";

(() => {
  const DEFAULTS = { engine: "lite", multiPv: 3, palette: "classic", showOpponent: false, showEvalBar: false, myColor: "auto", depth: 12, maia3Elo: 1500, maia3Temp: 0, maia3TopP: 1, paused: false };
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
  let activeFen = null;
  let activeColor = null;
  let copyTimer = null;
  let notInstalledNote = "";
  let lastEnsureAt = 0;

  const isMaia = (kind) => String(kind).startsWith("maia-");
  const isMaia3 = (kind) => String(kind).startsWith("maia3-");
  const engineLabel = (kind) => ENGINE_LABEL[kind] || kind;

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
      : `https://lichess.org/analysis${query}`;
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
  }

  function setStatus(state, text) {
    dot.className = `dot ${state}`;
    statusText.textContent = text;
  }

  async function readApi(endpoint) {
    try {
      const response = await fetch(`${API}/api/${endpoint}`, {
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(2500),
      });
      if (!response.ok) return null;
      return await response.json();
    } catch {
      return null;
    }
  }

  async function loadEngines() {
    const data = await readApi("engines");
    if (!Array.isArray(data?.engines)) return;
    for (const item of data.engines) {
      if (!Object.hasOwn(ENGINE_LABEL, item?.id)) continue;
      const option = engineSelect.querySelector(`option[value="${item.id}"]`);
      if (!option) continue;
      option.disabled = !item.available;
      option.textContent = item.available ? item.label : `${item.label} (not installed)`;
    }
    if (engineSelect.selectedOptions[0]?.disabled) {
      notInstalledNote = setupHint(config.engine);
      engineNoteEl.textContent = notInstalledNote;
    }
  }

  async function refreshHealth() {
    const data = await readApi("health");
    if (!data) {
      setStatus("offline", "Server offline. Run npm start.");
      return null;
    }
    const label = data.label || engineLabel(data.engine);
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
    try {
      const response = await fetch(`${API}/api/engine?name=${encodeURIComponent(config.engine)}`, {
        cache: "no-store",
        headers: { "x-kibitz-client": CLIENT },
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        ensuring = null;
        return;
      }
      const data = await response.json();
      if (data && data.available === false) {
        ensuring = null;
        notInstalledNote = setupHint(config.engine);
        setStatus("offline", notInstalledNote);
        engineNoteEl.textContent = notInstalledNote;
        return;
      }
    } catch {
      ensuring = null;
      // server offline, health polling will report it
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
        readActiveFen((res) => {
          const fen = res?.fen || activeFen;
          if (!fen) {
            copyFenBtn.textContent = "No FEN";
            clearTimeout(copyTimer);
            copyTimer = setTimeout(() => { copyFenBtn.textContent = "Copy FEN"; }, 1500);
            return;
          }
          navigator.clipboard?.writeText(fen).then(() => {
            copyFenBtn.textContent = "Copied";
            clearTimeout(copyTimer);
            copyTimer = setTimeout(() => { copyFenBtn.textContent = "Copy FEN"; }, 1500);
          }).catch(() => {});
        });
      });
    }
    if (openAnalysisLink) {
      openAnalysisLink.addEventListener("click", (event) => {
        if (!globalThis.chrome?.tabs?.create) return;
        event.preventDefault();
        readActiveFen((res) => {
          const fen = res?.fen || activeFen;
          const color = res?.color || activeColor;
          globalThis.chrome.tabs.create({ url: analysisHref(fen, color) });
        });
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

  function applyActiveFen(res) {
    if (!res?.fen) return;
    activeFen = res.fen;
    activeColor = res.color || null;
    if (copyFenBtn) copyFenBtn.disabled = false;
    if (openAnalysisLink) openAnalysisLink.href = analysisHref(activeFen, activeColor);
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
    messageActiveTab({ type: "kibitz:getFen" }, (res) => {
      applyActiveFen(res);
      callback(res);
    });
  }

  function loadActiveFen() {
    readActiveFen(() => {});
  }

  async function init() {
    config = await loadConfig();
    render();
    bind();
    refreshSiteAccess();
    if (copyFenBtn) copyFenBtn.disabled = false;
    loadActiveFen();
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
