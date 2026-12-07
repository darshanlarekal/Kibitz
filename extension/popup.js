(() => {
  const DEFAULTS = { engine: "lite", multiPv: 3, showOpponent: false, myColor: "auto", depth: 12, maia3Elo: 1500, maia3Temp: 0, maia3TopP: 1 };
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
  const versionLabel = $("version");
  const copyFenBtn = $("copy-fen");
  const openAnalysisLink = $("open-analysis");

  let config = { ...DEFAULTS };
  let healthTimer = null;
  let ensuring = null;
  let activeFen = null;
  let copyTimer = null;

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

  function loadConfig() {
    if (storage) {
      return storage
        .get(KEY)
        .then((data) => (data?.[KEY] && typeof data[KEY] === "object" ? { ...DEFAULTS, ...data[KEY] } : { ...DEFAULTS }))
        .catch(() => ({ ...DEFAULTS }));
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
      return storage.set({ [KEY]: snapshot }).catch(() => {});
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
      maia3EloSelect.innerHTML = Array.from({ length: 21 }, (_, index) => {
        const rating = 600 + index * 100;
        return `<option value="${rating}">${rating}</option>`;
      }).join("");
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
    engineNoteEl.textContent = engineNote(config.engine);
    const manifest = globalThis.chrome?.runtime?.getManifest?.();
    versionLabel.textContent = manifest ? `v${manifest.version}` : "Preview";
  }

  function setStatus(state, text) {
    dot.className = `dot ${state}`;
    statusText.textContent = text;
  }

  async function health() {
    try {
      const response = await fetch(`${API}/api/health`, {
        cache: "no-store",
        signal: AbortSignal.timeout(2500),
      });
      if (!response.ok) return null;
      return await response.json();
    } catch {
      return null;
    }
  }

  async function loadEngines() {
    try {
      const response = await fetch(`${API}/api/engines`, {
        cache: "no-store",
        signal: AbortSignal.timeout(2500),
      });
      if (!response.ok) return;
      const data = await response.json();
      for (const item of data.engines || []) {
        const option = engineSelect.querySelector(`option[value="${item.id}"]`);
        if (!option) continue;
        option.disabled = !item.available;
        option.textContent = item.available ? item.label : `${item.label} (not installed)`;
      }
      if (engineSelect.selectedOptions[0]?.disabled) {
        engineNoteEl.textContent = "That engine is not installed. Run npm run setup:maia.";
      }
    } catch {
      // server offline, nothing to disable
    }
  }

  async function refreshHealth() {
    const data = await health();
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
      setStatus("pending", `Starting ${engineLabel(config.engine)}…`);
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
    setStatus("pending", `Starting ${engineLabel(config.engine)}…`);
    try {
      await fetch(`${API}/api/engine?name=${encodeURIComponent(config.engine)}`, { cache: "no-store" });
    } catch {
      // server offline, health polling will report it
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

  function bind() {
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
    if (copyFenBtn) {
      copyFenBtn.addEventListener("click", () => {
        if (!activeFen) return;
        navigator.clipboard?.writeText(activeFen).then(() => {
          copyFenBtn.textContent = "Copied";
          clearTimeout(copyTimer);
          copyTimer = setTimeout(() => { copyFenBtn.textContent = "Copy FEN"; }, 1500);
        }).catch(() => {});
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

  function loadActiveFen() {
    if (!globalThis.chrome?.tabs?.query || !globalThis.chrome?.tabs?.sendMessage) return;
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tabId = tabs?.[0]?.id;
      if (!tabId) return;
      chrome.tabs.sendMessage(tabId, { type: "kibitz:getFen" }, (res) => {
        if (chrome.runtime.lastError || !res?.fen) return;
        activeFen = res.fen;
        if (copyFenBtn) copyFenBtn.disabled = false;
        if (openAnalysisLink) {
          openAnalysisLink.href = `https://lichess.org/analysis/${res.fen.replace(/ /g, "_")}`;
        }
      });
    });
  }

  async function init() {
    config = await loadConfig();
    render();
    bind();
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
