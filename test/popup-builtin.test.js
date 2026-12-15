import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

class Control {
  options = [];
  attributes = new Map();
  textContent = "";
  className = "";
  value = "";
  disabled = false;
  hidden = false;
  checked = false;
  title = "";
  href = "";
  setAttribute(key, value) { this.attributes.set(key, value); }
  hasAttribute(key) { return this.attributes.has(key); }
  removeAttribute(key) { this.attributes.delete(key); }
  addEventListener() {}
  append(option) { this.options.push(option); }
  add(option) { this.append(option); }
  querySelector(selector) {
    const match = /^option\[value="(.*)"\]$/.exec(selector);
    if (!match) return null;
    return this.options.find((option) => option?.value === match[1]) ?? null;
  }
  get selectedOptions() {
    const selected = this.options.find((option) => option?.value === this.value);
    return selected ? [selected] : [];
  }
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
};

const enginesPayload = (builtin = true) => ({
  current: "lite",
  ...(builtin ? { builtin: true } : {}),
  engines: [
    { id: "lite", label: "Stockfish Lite", family: "stockfish", available: true },
    { id: "full", label: "Stockfish Full", family: "stockfish", available: false },
    { id: "maia3-5m", label: "Maia 3 5M", family: "maia3", available: false },
  ],
});

const healthPayload = (overrides = {}) => ({
  service: "kibitz",
  version: "0.10.1",
  ok: true,
  engine: "lite",
  label: "Stockfish Lite (built-in)",
  family: "stockfish",
  ready: true,
  searching: false,
  searchMs: null,
  searchTimedOut: false,
  queued: 0,
  builtin: true,
  ...overrides,
});

let importCounter = 0;

async function mountPopup(t, { storedConfig = {}, runtime = {}, fetchImpl } = {}) {
  const controls = new Map();
  const intervals = [];
  const timeouts = [];
  const fetches = [];
  const document = {
    getElementById(id) {
      if (!controls.has(id)) controls.set(id, new Control());
      return controls.get(id);
    },
    querySelectorAll: () => [],
    createElement: () => new Control(),
  };
  const engineSelect = controls.get("engine") ?? (controls.set("engine", new Control()), controls.get("engine"));
  for (const [value, text] of [["lite", "Stockfish Lite (fast)"], ["full", "Stockfish Full (strong)"], ["maia3-5m", "Maia 3 5M (fast)"]]) {
    const option = new Control();
    option.value = value;
    option.textContent = text;
    engineSelect.append(option);
  }
  const storage = {
    local: {
      get(_key, done) { done({ "kibitz.config": storedConfig }); },
      set(_value, done) { done?.(); },
    },
  };
  const chrome = {
    runtime: {
      getManifest: () => ({ version: "0.10.1" }),
      ...runtime,
    },
    tabs: undefined,
    storage,
  };
  const fetchMock = async (url, options) => {
    fetches.push({ url, options });
    if (fetchImpl) return fetchImpl(url, options);
    return { ok: false, status: 0 };
  };
  const globals = {
    chrome,
    document,
    crypto: { randomUUID },
    navigator: { userAgent: "test", clipboard: { async writeText() {} } },
    Option: class { constructor(text, value) { this.textContent = text; this.value = value; } },
    fetch: fetchMock,
    setInterval(fn, delay) {
      intervals.push({ fn, delay });
      return intervals.length;
    },
    clearInterval() {},
    setTimeout(fn, delay) {
      timeouts.push({ fn, delay });
      return timeouts.length;
    },
    clearTimeout() {},
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  await import(`../extension/popup.js?popup-builtin=${++importCounter}`);
  await flush();
  return {
    control: (id) => controls.get(id),
    controls,
    fetches,
    intervals,
    timeouts,
  };
}

test("popup uses background built-in health and marks server-only engines as requiring the server", async (t) => {
  const sent = [];
  let health = healthPayload();
  const mounted = await mountPopup(t, {
    runtime: {
      sendMessage(message, done) {
        sent.push(message);
        if (message.path === "/api/engines") {
          done({ ok: true, status: 200, body: JSON.stringify(enginesPayload()) });
        } else if (message.path === "/api/health") {
          done({ ok: true, status: 200, body: JSON.stringify(health) });
        } else {
          done({ ok: false, status: 404 });
        }
      },
    },
  });
  assert.equal(mounted.fetches.length, 0);
  assert.equal(mounted.control("status-text").textContent, "Stockfish Lite (built-in) ready");
  assert.equal(mounted.control("status-dot").className, "dot online");
  assert.equal(mounted.control("engine-note").textContent, "Fast start, small network. Good for quick hints.");
  const engine = mounted.control("engine");
  assert.equal(engine.querySelector('option[value="lite"]').textContent, "Stockfish Lite (built-in)");
  assert.equal(engine.querySelector('option[value="lite"]').disabled, false);
  assert.equal(engine.querySelector('option[value="full"]').textContent, "Stockfish Full (requires server)");
  assert.equal(engine.querySelector('option[value="full"]').disabled, true);
  assert.equal(engine.querySelector('option[value="maia3-5m"]').textContent, "Maia 3 5M (requires server)");
  assert.equal(engine.querySelector('option[value="maia3-5m"]').disabled, true);
  assert.ok(sent.length >= 2);
  assert.ok(sent.every((message) => message.type === "kibitz:fetch"));
  assert.ok(sent.every((message) => typeof message.client === "string" && message.client.length > 0));
  assert.ok(sent.every((message) => Number.isFinite(message.seq) && Number.isFinite(message.timeout)));
  assert.equal(new Set(sent.map((message) => message.client)).size, sent.length);
  assert.ok(!sent.some((message) => message.path.startsWith("/api/engine?")));

  health = healthPayload({ ready: false });
  await mounted.intervals.at(-1).fn();
  assert.equal(mounted.control("status-text").textContent, "Loading Stockfish Lite (built-in)…");
  assert.equal(mounted.control("status-dot").className, "dot pending");
});

test("popup reports a server-only selected engine as needing the local server while built-in", async (t) => {
  const sent = [];
  const mounted = await mountPopup(t, {
    storedConfig: { engine: "full" },
    runtime: {
      sendMessage(message, done) {
        sent.push(message);
        if (message.path === "/api/engines") {
          done({ ok: true, status: 200, body: JSON.stringify(enginesPayload()) });
        } else if (message.path === "/api/health") {
          done({ ok: true, status: 200, body: JSON.stringify(healthPayload()) });
        } else if (message.path.startsWith("/api/engine?")) {
          done({
            ok: true,
            status: 200,
            body: JSON.stringify({
              engine: "lite", label: "Stockfish Lite (built-in)", ready: true, requested: "full",
              available: false, switched: false, builtin: true,
            }),
          });
        } else {
          done({ ok: false, status: 404 });
        }
      },
    },
  });
  const note = "Stockfish Full needs the local server; Stockfish Lite works built in.";
  assert.equal(mounted.control("status-text").textContent, note);
  assert.equal(mounted.control("status-dot").className, "dot offline");
  assert.equal(mounted.control("engine-note").textContent, note);
  const engine = mounted.control("engine");
  assert.equal(engine.querySelector('option[value="full"]').textContent, "Stockfish Full (requires server)");
  assert.equal(engine.querySelector('option[value="full"]').disabled, true);
  assert.equal(mounted.timeouts.length, 0);
  const healthMessage = sent.find((message) => message.path === "/api/health");
  const engineMessage = sent.find((message) => message.path.startsWith("/api/engine?"));
  assert.ok(healthMessage);
  assert.ok(engineMessage);
  assert.notEqual(engineMessage.client, healthMessage.client);
});

test("popup keeps online labels and setup notes unchanged", async (t) => {
  const mounted = await mountPopup(t, {
    storedConfig: { engine: "full" },
    runtime: {
      sendMessage(message, done) {
        if (message.path === "/api/engines") {
          done({ ok: true, status: 200, body: JSON.stringify(enginesPayload(false)) });
        } else if (message.path === "/api/health") {
          done({
            ok: true,
            status: 200,
            body: JSON.stringify({ ...healthPayload(), label: "Stockfish Lite", builtin: undefined }),
          });
        } else if (message.path.startsWith("/api/engine?")) {
          done({
            ok: true,
            status: 200,
            body: JSON.stringify({
              engine: "lite", label: "Stockfish Lite", ready: true, requested: "full",
              available: false, switched: false,
            }),
          });
        } else {
          done({ ok: false, status: 404 });
        }
      },
    },
  });
  const note = "That engine is not installed. Run npm install and restart the server.";
  assert.equal(mounted.control("engine").querySelector('option[value="full"]').textContent, "Stockfish Full (not installed)");
  assert.equal(mounted.control("status-text").textContent, note);
  assert.equal(mounted.control("engine-note").textContent, note);
  assert.equal(mounted.control("status-dot").className, "dot offline");
});

test("popup falls back to direct fetch with distinct client headers when background messaging is absent", async (t) => {
  const jsonResponse = (data) => ({ ok: true, status: 200, text: async () => JSON.stringify(data) });
  const mounted = await mountPopup(t, {
    storedConfig: { engine: "full" },
    runtime: {},
    fetchImpl: async (url) => {
      const path = new URL(url).pathname;
      if (path === "/api/engines") return jsonResponse(enginesPayload());
      if (path === "/api/health") return jsonResponse(healthPayload());
      if (path === "/api/engine") {
        return jsonResponse({
          engine: "lite", label: "Stockfish Lite (built-in)", ready: true, requested: "full",
          available: false, switched: false, builtin: true,
        });
      }
      return { ok: false, status: 404 };
    },
  });
  const note = "Stockfish Full needs the local server; Stockfish Lite works built in.";
  assert.equal(mounted.control("status-text").textContent, note);
  assert.ok(mounted.fetches.length >= 3);
  const paths = mounted.fetches.map(({ url }) => new URL(url).pathname);
  assert.deepEqual(paths, ["/api/engines", "/api/health", "/api/engine"]);
  for (const { url, options } of mounted.fetches) {
    assert.match(url, /^http:\/\/localhost:4173\/api\//);
    assert.equal(options.cache, "no-store");
    assert.equal(options.redirect, "error");
    assert.ok(options.headers["x-kibitz-client"]);
  }
  assert.equal(new Set(mounted.fetches.map(({ options }) => options.headers["x-kibitz-client"])).size, mounted.fetches.length);
});
