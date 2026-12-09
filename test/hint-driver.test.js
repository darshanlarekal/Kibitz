import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const driverScript = await readFile(new URL("../extension/hint-driver.js", import.meta.url), "utf8");
const fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b - - 0 1";
const hint = (cp) => ({ fen, turn: "b", engine: "maia3-5m", lines: [{ uci: "e7e5", whitePovCp: null }], eval: { whitePovCp: cp } });
const response = (body) => ({ ok: true, body: JSON.stringify(body) });
const noop = () => {};

function startDriver(fetchHint = () => response(hint(80))) {
  const config = { engine: "maia3-5m", depth: 12, multiPv: 1, showOpponent: false };
  const requests = [];
  const draws = [];
  const state = { position: { boardFen: fen }, clears: 0, aborts: 0 };
  const svg = { setAttribute: noop };
  const env = {
    URLSearchParams,
    crypto: { randomUUID: () => "test-tab" },
    document: { body: {}, querySelector: () => svg, addEventListener: noop, removeEventListener: noop },
    window: { addEventListener: noop, removeEventListener: noop },
    MutationObserver: class { observe() {} disconnect() {} },
    setInterval: noop, clearInterval: noop, setTimeout: noop, clearTimeout: noop,
    __kibitzOverlay: {
      config,
      position: () => state.position,
      isEmpty: () => false,
      clear: () => state.clears++,
      draw: (data) => draws.push(data),
      coachedColor: () => "w",
    },
    __kibitzFetch(path) {
      if (path.startsWith("/api/engine?")) return response({ available: true });
      const request = new URL(path, "http://localhost");
      requests.push(request.searchParams);
      return fetchHint(request.searchParams, requests.length);
    },
    __kibitzAbort() { state.aborts++; },
  };
  runInNewContext(driverScript, env);
  env.__kibitzStartDriver({ boardSelector: "board", boardMutation: () => true, boardSignature: () => "board" });
  return { driver: env.__kibitzDriver, state, config, requests, draws };
}

test("returning a lifted piece re-requests an unfinished hint without accepting its stale result", async () => {
  let resolveFirst;
  let reportStart;
  const started = new Promise((resolve) => { reportStart = resolve; });
  const first = new Promise((resolve) => { resolveFirst = resolve; });
  const { driver, state, requests, draws } = startDriver((_query, count) => {
    if (count !== 1) return response(hint(80));
    reportStart();
    return first;
  });
  const run = driver.tick();
  await started;
  state.position = { transient: true };
  await driver.tick();
  assert.equal(state.aborts, 1);
  assert.equal(state.clears, 0);
  state.position = { boardFen: fen };
  await driver.tick();
  resolveFirst(response(hint(-80)));
  await run;
  assert.equal(requests.length, 2);
  assert.equal(requests[1].get("boardFen"), fen);
  assert.deepEqual(draws.map((draw) => draw.eval.whitePovCp), [80]);
});

test("a completed hint stays visible during a drag and toggling opponent arrows keeps the same score", async () => {
  const { driver, state, config, requests, draws } = startDriver();
  await driver.tick();
  state.position = { transient: true };
  await driver.tick();
  state.position = { boardFen: fen };
  await driver.tick();
  assert.equal(state.clears, 0);
  assert.equal(state.aborts, 0);
  assert.equal(requests.length, 1);
  config.showOpponent = true;
  driver.refresh();
  await driver.tick();
  assert.equal(requests.length, 1);
  assert.deepEqual(draws.map((draw) => draw.eval.whitePovCp), [80, 80]);
  driver.refresh({ resample: true });
  await driver.tick();
  assert.equal(requests.length, 2);
});

test("an unsupported variant never reaches the engine", async () => {
  const { driver, state, requests, draws } = startDriver();
  state.position = { unsupported: true };
  await driver.tick();
  assert.equal(requests.length, 0);
  assert.equal(draws[0].message, "position unsupported");
});
