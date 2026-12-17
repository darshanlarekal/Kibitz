import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const backgroundScript = await readFile(new URL("../extension/background.js", import.meta.url), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));

function response(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  };
}

function fakeHost(overrides = {}) {
  const calls = { start: 0, hint: [], cancel: [], status: 0 };
  const host = {
    start() { calls.start++; },
    status() { calls.status++; return { ready: true, searching: false, queued: 0, ...overrides.status }; },
    handleHint(path, options) {
      calls.hint.push({ path, options });
      return Promise.resolve(overrides.hint
        ? overrides.hint(path, options)
        : { ok: true, status: 200, body: JSON.stringify({ builtinHint: true, engine: "lite" }) });
    },
    cancel(client) { calls.cancel.push(client); },
  };
  return { host, calls };
}

function boot(t, options = {}) {
  const listeners = [];
  const serverCalls = [];
  const offscreenMessages = [];
  const offscreenCreated = [];
  const permissionChecks = [];
  const {
    fetchImpl = async (url, init) => {
      serverCalls.push({ url, init });
      return response({ from: "server", url });
    },
    direct = null,
    offscreenHost = null,
    permissions = null,
  } = options;

  const runtime = {
    lastError: null,
    getManifest: () => ({ version: "0.10.1" }),
    getURL: (file) => `chrome-extension://test/${file}`,
    onMessage: { addListener(fn) { listeners.push(fn); } },
    sendMessage(message, callback) {
      if (!offscreenHost || message?.target !== "kibitz-offscreen") {
        runtime.lastError = { message: "no receiver" };
        callback?.(undefined);
        runtime.lastError = null;
        return;
      }
      offscreenMessages.push(message);
      if (message.type === "status") {
        callback?.({ offscreen: true, status: fakeStatus });
      } else if (message.type === "cancel") {
        offscreenHost.cancel?.(message.client);
        callback?.({ offscreen: true, ok: true });
      } else if (message.type === "hint") {
        Promise.resolve(offscreenHost.handleHint(message.path, { client: message.client, seq: message.seq }))
          .then((reply) => callback?.({ offscreen: true, response: reply }));
      } else {
        callback?.({ offscreen: true });
      }
    },
  };
  let fakeStatus = { ready: true, searching: false, queued: 0 };
  const chrome = {
    runtime,
    permissions: permissions !== null && permissions !== undefined
      ? {
          contains(query, callback) {
            permissionChecks.push(query);
            callback(permissions);
          },
        }
      : undefined,
    offscreen: offscreenHost
      ? {
          createDocument(spec) {
            offscreenCreated.push(spec);
            if (offscreenCreated.length > 1) {
              return Promise.reject(new Error("Only a single offscreen document may be created."));
            }
            return Promise.resolve();
          },
        }
      : undefined,
  };
  const context = {
    chrome,
    fetch: fetchImpl,
    URL,
    URLSearchParams,
    AbortController,
    setTimeout,
    clearTimeout,
    console,
  };
  if (direct) {
    context.Worker = function FakeWorker() {};
    context.__kibitzEngineHost = {
      create(spec) {
        direct.spec = spec;
        return direct.host;
      },
    };
  }
  runInNewContext(backgroundScript, context);

  function request(message) {
    return new Promise((resolve) => {
      for (const listener of listeners) listener(message, {}, resolve);
    });
  }
  function send(message) {
    for (const listener of listeners) listener(message, {}, () => {});
  }
  function setOffscreenStatus(status) { fakeStatus = status; }
  return {
    context, request, send, setOffscreenStatus,
    serverCalls, offscreenMessages, offscreenCreated, permissionChecks,
  };
}

test("online requests proxy the local server without using the built-in engine", async (t) => {
  const fake = fakeHost();
  const env = boot(t, { direct: fake });
  const result = await env.request({ type: "kibitz:fetch", path: "/api/health" });
  assert.deepEqual(plain(result), { ok: true, status: 200, body: JSON.stringify({ from: "server", url: "http://127.0.0.1:4173/api/health" }) });
  assert.equal(env.serverCalls.length, 1);
  assert.equal(fake.calls.start, 0);
  assert.equal(fake.calls.hint.length, 0);

  const rejected = await env.request({ type: "kibitz:fetch", path: "/not-api" });
  assert.deepEqual(plain(rejected), { ok: false, status: 0, error: "request not allowed" });
});

test("an offline lite probe and hint use the direct built-in host without retrying the server", async (t) => {
  const fake = fakeHost();
  let calls = 0;
  const env = boot(t, {
    direct: fake,
    fetchImpl: async () => { calls++; throw new TypeError("Failed to fetch"); },
  });

  const probe = await env.request({
    type: "kibitz:fetch", path: "/api/engine?name=lite", client: "tab-1", timeout: 5000,
  });
  assert.equal(probe.ok, true);
  const probeBody = JSON.parse(probe.body);
  assert.equal(probeBody.available, true);
  assert.equal(probeBody.builtin, true);
  assert.equal(probeBody.engine, "lite");
  assert.equal(probeBody.label, "Stockfish Lite (built-in)");
  assert.match(fake.spec.workerUrl, /^chrome-extension:\/\/test\/engine\/stockfish-19-lite-single\.js$/);
  assert.equal(fake.calls.start, 1);
  assert.equal(calls, 1);

  // The first failure starts a short offline cooldown, so this hint skips the
  // dead server and goes straight to the built-in engine.
  const hint = await env.request({
    type: "kibitz:fetch", path: "/api/hint?fen=start&depth=10&multipv=2", client: "tab-1", seq: 3, timeout: 5000,
  });
  assert.equal(hint.ok, true);
  assert.deepEqual(JSON.parse(hint.body), { builtinHint: true, engine: "lite" });
  assert.equal(calls, 1, "hint should not retry the unreachable server during cooldown");
  assert.equal(fake.calls.hint.length, 1);
  assert.equal(fake.calls.hint[0].options.client, "tab-1");
  assert.equal(fake.calls.hint[0].options.seq, 3);
});

test("offline health, engines and engine probes describe only the built-in Lite engine", async (t) => {
  const fake = fakeHost();
  fake.host.status = () => ({ ready: true, searching: true, queued: 2 });
  const env = boot(t, {
    direct: fake,
    fetchImpl: async () => { throw new TypeError("offline"); },
  });

  const health = await env.request({ type: "kibitz:fetch", path: "/api/health", timeout: 5000 });
  const h = JSON.parse(health.body);
  assert.equal(health.status, 200);
  assert.equal(h.service, "kibitz");
  assert.equal(h.version, "0.10.1");
  assert.equal(h.engine, "lite");
  assert.equal(h.label, "Stockfish Lite (built-in)");
  assert.equal(h.ready, true);
  assert.equal(h.searching, true);
  assert.equal(h.queued, 2);
  assert.equal(h.builtin, true);
  assert.equal(h.family, "stockfish");
  assert.equal(h.searchTimedOut, false);

  const engines = await env.request({ type: "kibitz:fetch", path: "/api/engines", timeout: 5000 });
  const e = JSON.parse(engines.body);
  assert.equal(e.builtin, true);
  assert.equal(e.current, "lite");
  assert.equal(e.engines.find((item) => item.id === "lite").available, true);
  assert.equal(e.engines.find((item) => item.id === "full").available, false);
  assert.equal(e.engines.find((item) => item.id === "maia-1500").available, false);
  assert.equal(e.engines.find((item) => item.id === "maia3-5m").available, false);

  const full = await env.request({ type: "kibitz:fetch", path: "/api/engine?name=full", client: "tab-2", timeout: 5000 });
  const fullBody = JSON.parse(full.body);
  assert.equal(fullBody.available, false);
  assert.equal(fullBody.builtin, true);
  assert.equal(fullBody.requested, "full");

  const maia = await env.request({ type: "kibitz:fetch", path: "/api/engine?name=maia-1500", client: "tab-3", timeout: 5000 });
  assert.equal(JSON.parse(maia.body).available, false);
});

test("a server-only engine selected while offline does not run the built-in Lite engine", async (t) => {
  const fake = fakeHost();
  const env = boot(t, {
    direct: fake,
    fetchImpl: async () => { throw new TypeError("offline"); },
  });
  await env.request({ type: "kibitz:fetch", path: "/api/engine?name=full", client: "tab-full", timeout: 5000 });
  const hint = await env.request({
    type: "kibitz:fetch", path: "/api/hint?fen=start", client: "tab-full", seq: 1, timeout: 5000,
  });
  assert.deepEqual(plain(hint), { ok: false, status: 0, error: "offline" });
  assert.equal(fake.calls.hint.length, 0);
});

test("a denied localhost permission is distinguished and still allows the built-in lite engine", async (t) => {
  const fake = fakeHost();
  const env = boot(t, {
    direct: fake,
    permissions: false,
    fetchImpl: async () => { throw new TypeError("Failed to fetch"); },
  });

  const lite = await env.request({
    type: "kibitz:fetch", path: "/api/hint?fen=start", client: "tab-lite", seq: 1, timeout: 5000,
  });
  assert.equal(lite.ok, true);
  assert.equal(env.permissionChecks.length, 1);

  await env.request({ type: "kibitz:fetch", path: "/api/engine?name=maia-1500", client: "tab-maia", timeout: 5000 });
  const maiaHint = await env.request({
    type: "kibitz:fetch", path: "/api/hint?fen=start", client: "tab-maia", seq: 1, timeout: 5000,
  });
  assert.deepEqual(plain(maiaHint), { ok: false, status: 0, error: "permission" });
});

test("Chromium uses one offscreen document for status, hints and explicit aborts", async (t) => {
  const offscreenHost = fakeHost();
  const env = boot(t, {
    offscreenHost: offscreenHost.host,
    fetchImpl: async () => { throw new TypeError("offline"); },
  });
  env.setOffscreenStatus({ ready: false, searching: false, queued: 0 });

  const health = await env.request({ type: "kibitz:fetch", path: "/api/health", timeout: 5000 });
  assert.equal(JSON.parse(health.body).builtin, true);
  assert.equal(JSON.parse(health.body).ready, false);
  assert.equal(env.offscreenCreated.length, 1);
  assert.equal(env.offscreenCreated[0].url, "offscreen.html");
  assert.deepEqual(plain(env.offscreenCreated[0].reasons), ["WORKERS"]);

  const hint = await env.request({
    type: "kibitz:fetch", path: "/api/hint?fen=start", client: "tab-c", seq: 1, timeout: 5000,
  });
  assert.equal(hint.ok, true);
  assert.equal(offscreenHost.calls.hint.length, 1);
  assert.equal(env.offscreenCreated.length, 1, "the offscreen document is reused");

  env.send({ type: "kibitz:abort", client: "tab-c" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(offscreenHost.calls.cancel, ["tab-c"]);
});

test("a superseded server request settles without getting attributed to the newer request", async (t) => {
  const fake = fakeHost();
  const env = boot(t, {
    direct: fake,
    fetchImpl: (url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    }),
  });
  const first = env.context.__kibitzBackground.routeRequest("/api/hint?fen=first", {
    client: "tab-s", seq: 1, timeout: 5000,
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const second = env.context.__kibitzBackground.routeRequest("/api/hint?fen=second", {
    client: "tab-s", seq: 2, timeout: 10,
  });
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.deepEqual(plain(firstResult), { ok: false, status: 0, error: "timeout" });
  assert.deepEqual(plain(secondResult), { ok: false, status: 0, error: "timeout" });
});

test("background serves the packaged opening book once", async (t) => {
  let bookFetches = 0;
  const bookText = "C50\tItalian Game\te4 e5 Nf3 Nc6 Bc4\tpos b KQkq -\te2e4 e7e5 g1f3 b8c6 f1c4\n";
  const env = boot(t, {
    fetchImpl: async (url) => {
      bookFetches++;
      assert.equal(url, "chrome-extension://test/openings-book.tsv");
      return response(bookText);
    },
  });
  const first = await env.request({ type: "kibitz:opening-book" });
  assert.deepEqual(plain(first), { ok: true, text: bookText });
  const second = await env.request({ type: "kibitz:opening-book" });
  assert.deepEqual(plain(second), { ok: true, text: bookText });
  assert.equal(bookFetches, 1);
});

test("the direct host falls back cleanly when its status is unavailable", async (t) => {
  const env = boot(t, {
    direct: { host: { start() {}, status() { throw new Error("worker failed"); } } },
    fetchImpl: async () => { throw new TypeError("offline"); },
  });
  const health = await env.request({ type: "kibitz:fetch", path: "/api/health", timeout: 5000 });
  assert.deepEqual(plain(health), { ok: false, status: 0, error: "offline" });
});
