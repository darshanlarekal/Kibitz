// Local server relay with a built-in Stockfish fallback. Content scripts
// cannot reach localhost in Firefox, because requests from a content script
// use the page's principal and are subject to local network restrictions.
// The background page has the host permission, so every hint goes through
// here on both browsers. When the server is unreachable, Stockfish Lite can
// run from the bundled WASM worker instead (offscreen document in Chromium,
// direct worker in the Firefox background page).
const ORIGIN = "http://127.0.0.1:4173";
const PATHS = new Set(["/api/hint", "/api/engine", "/api/engines", "/api/health"]);
const MAX_TIMEOUT = 90000;
const SERVER_DOWN_COOLDOWN_MS = 2000;
const OFFLINE_ENGINE = "lite";
const OFFLINE_LABEL = "Stockfish Lite (built-in)";
const OFFLINE_WORKER = "engine/stockfish-19-lite-single.js";
const MAIA_RATINGS = [1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 1900];
const ENGINE_CATALOG = [
  { id: "lite", label: "Stockfish Lite", family: "stockfish" },
  { id: "full", label: "Stockfish Full", family: "stockfish" },
  ...MAIA_RATINGS.map((rating) => ({
    id: `maia-${rating}`,
    label: `Maia ${rating}`,
    family: "maia",
  })),
  ...["maia3-5m", "maia3-23m", "maia3-79m"].map((id, index) => ({
    id,
    label: `Maia 3 ${["5M", "23M", "79M"][index]}`,
    family: "maia3",
  })),
];
const KNOWN_ENGINES = new Set(ENGINE_CATALOG.map((engine) => engine.id));

const inFlight = new Map();
const clientEngines = new Map();
let serverOfflineUntil = 0;
let openingBookPromise = null;

// Offline engine host: either a direct host in the Firefox background page
// or a remote offscreen document in Chromium MV3.
let directHost = null;
let offscreenCreate = null;
let offscreenStarted = false;
const pendingCancels = new Map();

function manifestVersion() {
  try {
    return globalThis.chrome?.runtime?.getManifest?.()?.version ?? null;
  } catch {
    return null;
  }
}

function directAvailable() {
  return Boolean(globalThis.__kibitzEngineHost?.create && typeof globalThis.Worker === "function");
}

function offscreenAvailable() {
  return Boolean(globalThis.chrome?.offscreen?.createDocument);
}

function offlineAvailable() {
  return offscreenAvailable() || directAvailable();
}

function rememberEngine(client, name) {
  if (!client || !KNOWN_ENGINES.has(name)) return;
  if (clientEngines.has(client)) clientEngines.delete(client);
  clientEngines.set(client, { engine: name });
  if (clientEngines.size > 200) {
    clientEngines.delete(clientEngines.keys().next().value);
  }
}

function selectedEngine(client) {
  return (client && clientEngines.get(client)?.engine) || OFFLINE_ENGINE;
}

function requestName(path) {
  try {
    return new URL(path, "http://localhost").searchParams.get("name") || "";
  } catch {
    return "";
  }
}

function getOpeningBookText() {
  if (!openingBookPromise) {
    const url = globalThis.chrome?.runtime?.getURL?.("openings-book.tsv");
    if (!url || typeof fetch !== "function") {
      return Promise.reject(new Error("opening book unavailable"));
    }
    openingBookPromise = fetch(url).then((response) => {
      if (!response.ok) throw new Error(`opening book ${response.status}`);
      return response.text();
    }).catch((error) => {
      openingBookPromise = null;
      throw error;
    });
  }
  return openingBookPromise;
}

function sendRuntimeMessage(message, timeoutMs) {
  return new Promise((resolve) => {
    const runtime = globalThis.chrome?.runtime;
    if (!runtime?.sendMessage) {
      resolve(null);
      return;
    }
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), Math.max(1000, timeoutMs || 5000));
    try {
      runtime.sendMessage(message, (response) => {
        if (runtime.lastError) {
          finish(null);
          return;
        }
        finish(response ?? null);
      });
    } catch {
      finish(null);
    }
  });
}

async function ensureOffscreenDocument() {
  const offscreen = globalThis.chrome?.offscreen;
  if (!offscreen?.createDocument) return false;
  if (!offscreenCreate) {
    offscreenCreate = (async () => {
      try {
        await offscreen.createDocument({
          url: "offscreen.html",
          reasons: ["WORKERS"],
          justification: "Run the bundled Stockfish engine for local move hints.",
        });
      } catch (error) {
        // "Only a single offscreen document may be created" means one already
        // exists (for example after the service worker restarted).
        const message = String(error?.message || error);
        if (!/single offscreen|already exists|only one/i.test(message)) {
          return false;
        }
      }
      return true;
    })().catch(() => false);
  }
  return offscreenCreate;
}

async function offscreenCall(type, payload, timeoutMs) {
  if (!(await ensureOffscreenDocument())) return null;
  offscreenStarted = true;
  const response = await sendRuntimeMessage(
    { target: "kibitz-offscreen", type, ...payload },
    timeoutMs
  );
  if (!response?.offscreen) return null;
  return response;
}

function getDirectHost() {
  if (!directHost && directAvailable()) {
    directHost = globalThis.__kibitzEngineHost.create({
      workerUrl: globalThis.chrome.runtime.getURL(OFFLINE_WORKER),
    });
  }
  if (directHost) directHost.start?.();
  return directHost;
}

async function offlineStatus() {
  try {
    if (offscreenAvailable()) {
      const response = await offscreenCall("status", {}, 5000);
      if (!response?.status) return null;
      return response.status;
    }
    if (directAvailable()) {
      const host = getDirectHost();
      const status = host?.status?.();
      return status && typeof status === "object" ? status : null;
    }
  } catch {
    // A failed local engine must fall back to the server error shape.
  }
  return null;
}

async function offlineHintResponse(path, { client, seq, timeout }, failure = "offline") {
  if (selectedEngine(client) !== OFFLINE_ENGINE) {
    if (!offlineAvailable()) return null;
    return {
      ok: false,
      status: 0,
      error: failure === "permission" ? "permission" : "offline",
    };
  }
  if (!offlineAvailable()) return null;
  try {
    if (offscreenAvailable()) {
      const pending = client && pendingCancels.get(client);
      if (pending) await pending;
      const wait = Math.min(Math.max(Number.isFinite(timeout) ? timeout : 30000, 1000), MAX_TIMEOUT) + 5000;
      const response = await offscreenCall("hint", { path, client, seq }, wait);
      return response?.response || null;
    }
    const host = getDirectHost();
    if (!host?.handleHint) return null;
    return await host.handleHint(path, { client, seq });
  } catch {
    return null;
  }
}

async function offlineHealth() {
  const status = await offlineStatus();
  if (!status) return null;
  return {
    ok: true,
    status: 200,
    body: JSON.stringify({
      service: "kibitz",
      version: manifestVersion(),
      ok: true,
      engine: OFFLINE_ENGINE,
      label: OFFLINE_LABEL,
      family: "stockfish",
      ready: Boolean(status.ready),
      searching: Boolean(status.searching),
      searchMs: null,
      searchTimedOut: false,
      queued: Number.isSafeInteger(status.queued) && status.queued >= 0 ? status.queued : 0,
      builtin: true,
    }),
  };
}

async function offlineEngines() {
  if (!offlineAvailable()) return null;
  return {
    ok: true,
    status: 200,
    body: JSON.stringify({
      current: OFFLINE_ENGINE,
      builtin: true,
      engines: ENGINE_CATALOG.map((engine) =>
        engine.id === OFFLINE_ENGINE
          ? { ...engine, available: true, builtin: true }
          : { ...engine, available: false }
      ),
    }),
  };
}

async function offlineEngine(path) {
  if (!offlineAvailable()) return null;
  const name = requestName(path);
  if (name !== OFFLINE_ENGINE) {
    return {
      ok: true,
      status: 200,
      body: JSON.stringify({
        engine: OFFLINE_ENGINE,
        label: OFFLINE_LABEL,
        ready: false,
        requested: name,
        available: false,
        switched: false,
        builtin: true,
      }),
    };
  }
  const status = await offlineStatus();
  if (!status) return null;
  return {
    ok: true,
    status: 200,
    body: JSON.stringify({
      engine: OFFLINE_ENGINE,
      label: OFFLINE_LABEL,
      ready: Boolean(status.ready),
      requested: name,
      available: true,
      switched: true,
      builtin: true,
    }),
  };
}

function localPermissionGranted() {
  return new Promise((resolve) => {
    const permissions = globalThis.chrome?.permissions;
    if (!permissions?.contains) {
      resolve(true);
      return;
    }
    try {
      permissions.contains(
        { origins: ["http://127.0.0.1:4173/*", "http://localhost:4173/*"] },
        (granted) => {
          const error = globalThis.chrome?.runtime?.lastError;
          resolve(error ? true : Boolean(granted));
        }
      );
    } catch {
      resolve(true);
    }
  });
}

function abortServerFetch(client) {
  const entry = client ? inFlight.get(client) : null;
  if (!entry) return;
  entry.abortedReason = "superseded";
  entry.controller.abort();
  inFlight.delete(client);
}

function abortClient(client) {
  abortServerFetch(client);
  const key = String(client || "");
  if (!key) return;
  if (directHost) directHost.cancel?.(key);
  if (offscreenStarted) {
    const pending = offscreenCall("cancel", { client: key }, 3000);
    pendingCancels.set(key, pending);
    pending.finally(() => {
      if (pendingCancels.get(key) === pending) pendingCancels.delete(key);
    }).catch(() => {});
  }
}

async function fetchServer(path, { client, seq, timeout }) {
  const controller = new AbortController();
  const entry = { controller, abortedReason: null };
  if (client) {
    const previous = inFlight.get(client);
    if (previous) {
      previous.abortedReason = "superseded";
      previous.controller.abort();
    }
    inFlight.set(client, entry);
  }
  const timer = setTimeout(() => {
    entry.abortedReason = "timeout";
    controller.abort();
  }, timeout);
  const headers = {};
  if (client) headers["x-kibitz-client"] = client;
  if (Number.isFinite(seq) && seq > 0) headers["x-kibitz-seq"] = String(Math.trunc(seq));

  try {
    const response = await fetch(`${ORIGIN}${path}`, {
      cache: "no-store",
      headers,
      signal: controller.signal,
    });
    const body = await response.text();
    if (body.length > 1_000_000) {
      return {
        result: { ok: false, status: response.status, error: "response too large" },
        failure: null,
      };
    }
    serverOfflineUntil = 0;
    return { result: { ok: response.ok, status: response.status, body }, failure: null };
  } catch (error) {
    const reason = entry.abortedReason;
    if (reason === "superseded") {
      return { result: { ok: false, status: 0, error: "timeout" }, failure: "superseded" };
    }
    if (reason === "timeout") {
      return { result: { ok: false, status: 0, error: "timeout" }, failure: "timeout" };
    }
    const permitted = await localPermissionGranted();
    if (permitted) serverOfflineUntil = Date.now() + SERVER_DOWN_COOLDOWN_MS;
    return {
      result: {
        ok: false,
        status: 0,
        error: permitted ? "offline" : "permission",
      },
      failure: permitted ? "offline" : "permission",
    };
  } finally {
    clearTimeout(timer);
    if (client && inFlight.get(client) === entry) inFlight.delete(client);
  }
}

async function routeRequest(path, options) {
  const pathname = path.split("?")[0];
  const { client } = options;
  let result = null;

  if (pathname === "/api/hint" && Date.now() < serverOfflineUntil) {
    const fallback = await offlineHintResponse(path, options, "offline");
    if (fallback) return fallback;
  }

  const { result: serverResult, failure } = await fetchServer(path, options);
  result = serverResult;

  if (failure === "offline" || failure === "permission") {
    if (pathname === "/api/health") {
      result = (await offlineHealth()) || result;
    } else if (pathname === "/api/engines") {
      result = (await offlineEngines()) || result;
    } else if (pathname === "/api/engine") {
      result = (await offlineEngine(path)) || result;
    } else if (pathname === "/api/hint") {
      result = (await offlineHintResponse(path, options, failure)) || result;
    }
  }

  if (pathname === "/api/engine" && result.ok && client) {
    rememberEngine(client, requestName(path));
  }
  return result;
}

if (globalThis.chrome?.runtime?.onMessage?.addListener) {
  globalThis.chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== "object" || message.target === "kibitz-offscreen") {
      return undefined;
    }
    if (message.type === "kibitz:abort") {
      abortClient(message.client);
      return undefined;
    }
    if (message.type === "kibitz:opening-book") {
      getOpeningBookText().then(
        (text) => sendResponse({ ok: true, text }),
        () => sendResponse({ ok: false })
      );
      return true;
    }
    if (message.type !== "kibitz:fetch") return undefined;

    const path = typeof message.path === "string" ? message.path : "";
    const pathname = path.split("?")[0];
    if (!path.startsWith("/api/") || !PATHS.has(pathname)) {
      sendResponse({ ok: false, status: 0, error: "request not allowed" });
      return false;
    }

    const requested = Number(message.timeout);
    const timeout = Math.min(
      Math.max(Number.isFinite(requested) ? requested : 30000, 1000),
      MAX_TIMEOUT
    );
    const client = String(message.client || "").slice(0, 64);
    const seq = Number(message.seq);
    const options = {
      client,
      seq: Number.isFinite(seq) && seq > 0 ? Math.trunc(seq) : 0,
      timeout,
    };

    routeRequest(path, options).then(
      (response) => sendResponse(response),
      () => sendResponse({ ok: false, status: 0, error: "background error" })
    );
    return true;
  });
}

// Expose the pure helpers for unit tests without affecting extension behavior.
globalThis.__kibitzBackground = {
  routeRequest,
  offlineAvailable,
  offlineHealth,
  offlineEngines,
  offlineEngine,
  rememberEngine,
  selectedEngine,
  reset() {
    serverOfflineUntil = 0;
    clientEngines.clear();
    inFlight.clear();
    pendingCancels.clear();
    directHost = null;
    offscreenCreate = null;
    offscreenStarted = false;
  },
};
