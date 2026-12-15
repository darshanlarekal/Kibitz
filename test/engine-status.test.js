import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const driverScript = await readFile(new URL("../extension/hint-driver.js", import.meta.url), "utf8");
const fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b - - 0 1";
const noop = () => {};

const flush = () => new Promise((resolve) => setImmediate(resolve));
const health = (overrides = {}) => ({
  service: "kibitz", version: "0.9.2", engine: "lite", label: "Stockfish Lite",
  ready: true, searching: false, searchMs: null, searchTimedOut: false, queued: 0, ...overrides,
});
const body = (overrides) => ({ ok: true, status: 200, body: JSON.stringify(health(overrides)) });

function startStatus({ open = true, hidden = false, uiHidden = false, engine = "lite", paused = true, responder: firstResponder = () => body() } = {}) {
  const config = { engine, depth: 12, multiPv: 1, showOpponent: false, paused };
  const requests = [];
  const aborts = [];
  let responder = firstResponder;
  let documentHidden = hidden;
  let uiHiddenNow = uiHidden;
  let now = 0;
  let timerId = 0;
  let clientId = 0;
  const timers = new Map();
  const documentListeners = {};
  const windowListeners = {};

  function fakeSetTimeout(fn, delay) {
    const id = ++timerId;
    timers.set(id, { fn, at: now + (Number(delay) || 0) });
    return id;
  }
  function fakeClearTimeout(id) {
    timers.delete(id);
  }

  const row = {
    isConnected: true,
    textContent: "Checking server…",
    dataset: { kibitzEngineState: "checking" },
  };
  const panel = {
    hidden: !open,
    querySelector: (selector) => selector === "#kibitz-engine-status" && row.isConnected ? row : null,
    closest: (selector) => selector === ".kibitz-ui-hidden" && uiHiddenNow ? {} : null,
  };
  const region = {
    isConnected: true,
    textContent: "",
  };
  const svg = { setAttribute: noop };
  const document = {
    get hidden() { return documentHidden; },
    body: {},
    addEventListener(type, listener) { documentListeners[type] = listener; },
    removeEventListener(type) { delete documentListeners[type]; },
    querySelector(selector) {
      if (selector === ".kibitz-panel") return panel;
      if (selector === ".kibitz-announcement") return region;
      if (selector === "svg.kibitz-overlay") return svg;
      if (selector === ".kibitz-panel .kibitz-odds[hidden]") return {};
      if (selector === "board") return {};
      return null;
    },
  };
  const env = {
    chrome: { runtime: { sendMessage: noop, onMessage: { addListener: noop } } },
    URLSearchParams,
    crypto: { randomUUID: () => `client-${++clientId}` },
    document,
    window: {
      addEventListener(type, listener) { windowListeners[type] = listener; },
      removeEventListener(type) { delete windowListeners[type]; },
    },
    MutationObserver: class { observe() {} disconnect() {} },
    setInterval: noop,
    clearInterval: noop,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    __kibitzOverlay: {
      build: "0.9.2",
      config,
      position: () => ({ boardFen: fen }),
      draw: noop,
      clear: noop,
      isEmpty: () => true,
      myTurn: () => true,
      coachedColor: () => "w",
      orientation: () => false,
      refreshPanel: noop,
    },
    __kibitzFetch(path, options) {
      requests.push({ path, options });
      return responder(path, options);
    },
    __kibitzAbort(client) {
      aborts.push(client);
    },
  };
  runInNewContext(driverScript, env);
  env.__kibitzStartDriver({ boardSelector: "board", boardMutation: () => true, boardSignature: () => "board" });

  async function advance(ms) {
    now += ms;
    for (let guard = 0; guard < 100; guard++) {
      const due = [...timers].filter(([, timer]) => timer.at <= now).sort((a, b) => a[1].at - b[1].at);
      if (!due.length) break;
      for (const [id, timer] of due) {
        timers.delete(id);
        timer.fn();
      }
      await flush();
    }
  }

  return {
    driver: env.__kibitzDriver,
    row,
    config,
    requests,
    aborts,
    region,
    timers,
    advance,
    flush,
    setResponder(next) { responder = next; },
    setOpen(value) {
      panel.hidden = !value;
      env.__kibitzDriver.syncStatus();
    },
    setHidden(value) {
      documentHidden = value;
      documentListeners.visibilitychange?.();
    },
    setUiHidden(value) {
      uiHiddenNow = value;
      env.__kibitzDriver.syncStatus();
    },
    fireWindow(type) {
      windowListeners[type]?.();
    },
  };
}

test("the status row reports readiness, searching and the exact health queue", async () => {
  const page = startStatus({ responder: () => body({ searching: true, queued: 2 }) });
  await page.flush();
  assert.equal(page.row.textContent, "Stockfish Lite searching · queue 2");
  assert.equal(page.row.dataset.kibitzEngineState, "searching");

  page.setResponder(() => body({ searching: false, queued: 0 }));
  await page.advance(2000);
  assert.equal(page.row.textContent, "Stockfish Lite ready · queue 0");
  assert.equal(page.row.dataset.kibitzEngineState, "ready");

  page.setResponder(() => body({ ready: false, queued: 12 }));
  await page.advance(2000);
  assert.equal(page.row.textContent, "Loading Stockfish Lite… · queue 12");
  assert.equal(page.row.dataset.kibitzEngineState, "loading");
  assert.deepEqual(page.requests.map((request) => request.path), ["/api/health", "/api/health", "/api/health"]);
  assert.equal(page.region.textContent, "");
});

test("offline replaces a ready row and clears the stale queue", async () => {
  const page = startStatus({ responder: () => body({ searching: true, queued: 3 }) });
  await page.flush();
  assert.match(page.row.textContent, /queue 3/);

  let failure = "http";
  page.setResponder(() => failure === "http"
    ? { ok: false, status: 0, error: "TypeError" }
    : Promise.reject(new Error("connection refused")));
  await page.advance(2000);
  assert.equal(page.row.textContent, "Server offline");
  assert.equal(page.row.dataset.kibitzEngineState, "offline");
  assert.doesNotMatch(page.row.textContent, /ready|queue/);

  failure = "reject";
  await page.advance(2000);
  assert.equal(page.row.textContent, "Server offline");

  page.setResponder(() => body({ queued: 1 }));
  await page.advance(2000);
  assert.equal(page.row.textContent, "Stockfish Lite ready · queue 1");
  assert.equal(page.row.dataset.kibitzEngineState, "ready");
});

test("a selected engine never inherits the ready state of the engine still loaded", async () => {
  const page = startStatus();
  await page.flush();
  assert.equal(page.row.textContent, "Stockfish Lite ready · queue 0");

  page.config.engine = "maia3-5m";
  page.driver.syncStatus();
  await page.flush();
  assert.equal(page.row.textContent, "Selected engine inactive · queue 0");
  assert.equal(page.row.dataset.kibitzEngineState, "inactive");
  assert.doesNotMatch(page.row.textContent, /Stockfish Lite ready/);

  page.setResponder(() => body({ engine: "maia3-5m", label: "Maia 3 5M", ready: false, queued: 2 }));
  await page.advance(2000);
  assert.equal(page.row.textContent, "Loading Maia 3 5M… · queue 2");
  assert.equal(page.row.dataset.kibitzEngineState, "loading");

  page.setResponder(() => body({ engine: "maia3-5m", label: "Maia 3 5M", searching: true, queued: 4 }));
  await page.advance(2000);
  assert.equal(page.row.textContent, "Maia 3 5M searching · queue 4");
  assert.equal(page.row.dataset.kibitzEngineState, "searching");
  assert.deepEqual(page.requests.map((request) => request.path), Array(page.requests.length).fill("/api/health"));
});

test("an engine change discards a late queue snapshot and a malformed health reply", async () => {
  let finish;
  const page = startStatus({ responder: () => new Promise((resolve) => { finish = resolve; }) });
  page.config.engine = "full";
  page.setResponder(() => body({ engine: "full", label: "Stockfish Full", queued: 0 }));
  page.driver.syncStatus();
  finish(body({ engine: "lite", queued: 6 }));
  await page.flush();
  assert.equal(page.row.textContent, "Stockfish Full ready · queue 0");
  page.setResponder(() => body({ queued: -2 }));
  await page.advance(2000);
  assert.equal(page.row.textContent, "Server offline");
});

test("a stale in-flight response cannot overwrite a reopened panel and requests never overlap", async () => {
  const pending = [];
  const page = startStatus({ responder: () => new Promise((resolve) => pending.push(resolve)) });
  await page.flush();
  assert.equal(page.requests.length, 1);
  const statusClient = page.requests[0].options.client;

  page.setOpen(false);
  assert.deepEqual(page.aborts, [statusClient]);
  page.setOpen(true);
  page.driver.syncStatus();
  page.driver.syncStatus();
  assert.equal(page.row.textContent, "Checking server…");
  assert.equal(page.row.dataset.kibitzEngineState, "checking");
  assert.equal(page.requests.length, 1);

  pending[0](body({ queued: 9, searching: true }));
  await page.flush();
  assert.equal(page.requests.length, 2);
  assert.equal(page.row.textContent, "Checking server…");

  pending[1](body({ queued: 4 }));
  await page.flush();
  assert.equal(page.row.textContent, "Stockfish Lite ready · queue 4");
  assert.equal(page.row.dataset.kibitzEngineState, "ready");
  assert.equal(page.requests.length, 2);
});

test("a built-in health reply identifies the offline lite engine and its queue", async () => {
  const page = startStatus({
    responder: () => body({ builtin: true, label: "Stockfish Lite (built-in)", ready: false, queued: 2 }),
  });
  await page.flush();
  assert.equal(page.row.textContent, "Loading Stockfish Lite (built-in)… · queue 2");
  assert.equal(page.row.dataset.kibitzEngineState, "loading");

  page.setResponder(() => body({ builtin: true, label: "Stockfish Lite (built-in)", searching: true, queued: 1 }));
  await page.advance(2000);
  assert.equal(page.row.textContent, "Stockfish Lite (built-in) searching · queue 1");
  assert.equal(page.row.dataset.kibitzEngineState, "searching");

  page.setResponder(() => body({ builtin: true, label: "Stockfish Lite (built-in)", queued: 0 }));
  await page.advance(2000);
  assert.equal(page.row.textContent, "Stockfish Lite (built-in) ready · queue 0");
  assert.equal(page.row.dataset.kibitzEngineState, "ready");
});

test("a built-in reply never claims the selected server-only engine is active", async () => {
  const page = startStatus({
    engine: "maia3-5m",
    responder: () => body({ builtin: true, label: "Stockfish Lite (built-in)", queued: 2 }),
  });
  await page.flush();
  assert.equal(page.row.textContent, "Server offline · built-in Lite only");
  assert.equal(page.row.dataset.kibitzEngineState, "inactive");
  assert.doesNotMatch(page.row.textContent, /queue|ready/);

  page.config.engine = "lite";
  page.driver.syncStatus();
  await page.flush();
  assert.equal(page.row.textContent, "Stockfish Lite (built-in) ready · queue 2");
  assert.equal(page.row.dataset.kibitzEngineState, "ready");
});

test("offline and permission failures show actionable chips without disturbing online status", async () => {
  let hintReply = { ok: false, status: 0, error: "offline" };
  const page = startStatus({
    paused: false,
    responder: (path) => {
      if (path.startsWith("/api/health")) return body({ queued: 0 });
      if (path.startsWith("/api/engine")) return { ok: true, status: 200, body: JSON.stringify({ available: true }) };
      if (path.startsWith("/api/hint")) return hintReply;
      return { ok: false, status: 0 };
    },
  });
  await page.flush();
  assert.equal(page.row.textContent, "Stockfish Lite ready · queue 0");
  assert.equal(page.row.dataset.kibitzEngineState, "ready");

  await page.advance(150);
  assert.equal(page.region.textContent, "server offline");
  assert.equal(page.row.textContent, "Stockfish Lite ready · queue 0");

  hintReply = { ok: false, status: 0, error: "permission" };
  await page.driver.tick();
  assert.equal(page.region.textContent, "allow local server access");

  hintReply = { ok: false, status: 503 };
  await page.driver.tick();
  assert.equal(page.region.textContent, "coach error");

  hintReply = { ok: false, status: 0 };
  await page.driver.tick();
  assert.equal(page.region.textContent, "server offline");
  assert.equal(page.row.textContent, "Stockfish Lite ready · queue 0");
  assert.equal(page.row.dataset.kibitzEngineState, "ready");
});

test("closing, hiding or tearing down stops polling and reopening resumes it", async () => {
  const page = startStatus();
  await page.flush();
  assert.equal(page.requests.length, 1);

  page.setOpen(false);
  await page.advance(10000);
  assert.equal(page.requests.length, 1);
  assert.equal(page.timers.size, 0);

  page.setOpen(true);
  await page.flush();
  assert.equal(page.requests.length, 2);
  assert.equal(page.row.textContent, "Stockfish Lite ready · queue 0");

  page.setHidden(true);
  await page.advance(10000);
  assert.equal(page.requests.length, 2);
  assert.equal(page.timers.size, 0);

  page.setHidden(false);
  await page.flush();
  assert.equal(page.requests.length, 3);
  assert.equal(page.row.textContent, "Stockfish Lite ready · queue 0");

  page.setUiHidden(true);
  await page.advance(10000);
  assert.equal(page.requests.length, 3);

  page.setUiHidden(false);
  await page.flush();
  assert.equal(page.requests.length, 4);

  // A poll that cannot see the row leaves no timer; seeing it again resumes.
  page.row.isConnected = false;
  await page.advance(2000);
  assert.equal(page.requests.length, 4);
  page.row.isConnected = true;
  page.driver.syncStatus();
  await page.flush();
  assert.equal(page.requests.length, 5);

  page.fireWindow("pagehide");
  await page.advance(10000);
  assert.equal(page.requests.length, 5);
  page.fireWindow("pageshow");
  await page.flush();
  assert.equal(page.requests.length, 6);

  page.driver.destroy();
  const stopped = page.requests.length;
  await page.advance(10000);
  assert.equal(page.requests.length, stopped);
  assert.equal(page.timers.size, 0);
});
