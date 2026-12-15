import assert from "node:assert/strict";
import test from "node:test";
import { diagnostics } from "../extension/diagnostics.js";

const fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const health = { service: "kibitz", version: "0.9.2", engine: "lite", ready: true, searching: false, queued: 0 };
const tab = { build: "0.9.1", state: "fetch-failed", request: { status: 503, error: "http", viaRelay: true }, fen };
function report(input) {
  return diagnostics({
    manifest: { version: "0.9.2", manifest_version: 3 }, extensionId: "local-extension",
    userAgent: "Mozilla/5.0 (private device) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.2.4",
    selected: "lite", labels: { lite: "Stockfish Lite", "maia3-5m": "Maia 3 5M" }, siteAccess: true,
    inventory: { engines: [{ id: "lite", available: true }, { id: "maia3-5m", available: false }] },
    health, tab, ...input,
  });
}

test("the default report excludes game data and arbitrary server and browser fields", () => {
  const data = report({
    health: { ...health, label: fen, version: "private server", queued: "private queue", error: "private error", builtin: "private builtin flag" },
    inventory: { engines: [{ id: "lite", label: "private", available: true }, { id: fen, available: false }] },
    tab: { ...tab, moves: ["e4"], url: "private tab", request: { ...tab.request, body: fen } },
  });
  assert.doesNotMatch(JSON.stringify(data), /private|e4|rnbq|fen|moves|url/i);
  assert.deepEqual(data.engines, { lite: true });
  assert.equal(data.browser, "Edg/130.0.2.4");
  assert.equal(data.contentBuild, "0.9.1");
  assert.equal(data.manifestVersion, 3);
  assert.equal(data.server.builtin, null);
  assert.deepEqual(data.hint, { state: "fetch-failed", httpStatus: 503, error: "http", viaRelay: true });
  const unsafe = report({ tab: { state: fen, request: { error: "private message" } }, selected: "private engine" });
  assert.equal(unsafe.hint.error, null);
  assert.equal(unsafe.hint.state, null);
  assert.equal(unsafe.selectedEngine, null);
});

test("the built-in engine marker is preserved as a boolean only", () => {
  assert.equal(report({ health: { ...health, builtin: true } }).server.builtin, true);
  assert.equal(report({ health: { ...health, builtin: false } }).server.builtin, false);
  assert.equal(report({ health: { ...health, builtin: "true" } }).server.builtin, null);
  assert.equal(report({ health: { ...health, builtin: 1 } }).server.builtin, null);
  assert.equal(report({ health: null }).server, null);
});

test("only a single explicit opt-in includes the current FEN", () => {
  assert.equal(report({ includeFen: true }).fen, fen);
  assert.equal(report().fen, undefined);
  for (const current of [null, { fen: "" }, { fen: `${fen} private` }]) {
    assert.equal(report({ includeFen: true, tab: current }).fen, undefined);
  }
});

test("offline, missing, loading, active and timed-out engines remain distinguishable", () => {
  const offline = report({ health: null, inventory: null, tab: null, siteAccess: false });
  assert.equal(offline.state, "unreachable");
  assert.equal(offline.siteAccess, false);
  assert.equal(offline.engines, null);
  assert.equal(offline.hint, null);
  assert.equal(report({ selected: "maia3-5m" }).state, "engine-missing");
  assert.equal(report({ health: { ...health, ready: false } }).state, "loading");
  const busy = { ...health, searching: true, searchMs: 3400, queued: 2 };
  const data = report({ health: busy });
  assert.equal(data.state, "searching");
  assert.equal(data.server.queued, 2);
  assert.equal(data.server.searchMs, 3400);
  assert.equal(report({ health: { ...busy, searchTimedOut: true } }).state, "search-timeout");
  assert.equal(report({ health: { ...health, engine: "maia3-5m" } }).state, "switching");
  assert.equal(report().state, "ready");
});
