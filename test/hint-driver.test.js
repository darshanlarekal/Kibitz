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
  const state = { position: { boardFen: fen }, clears: 0, aborts: 0, arrows: false, odds: false, color: "w" };
  const svg = { setAttribute: noop };
  let onMessage;
  const env = {
    chrome: { runtime: { sendMessage: noop, onMessage: { addListener(fn) { onMessage = fn; } } } },
    URLSearchParams,
    crypto: { randomUUID: () => "test-tab" },
    document: {
      body: {}, addEventListener: noop, removeEventListener: noop,
      querySelector: (selector) => selector === "svg.kibitz-overlay" ? svg : state.odds ? null : {},
    },
    window: { addEventListener: noop, removeEventListener: noop },
    MutationObserver: class { observe() {} disconnect() {} },
    setInterval: noop, clearInterval: noop, setTimeout: noop, clearTimeout: noop,
    __kibitzOverlay: {
      build: "0.9.2", config,
      position: () => state.position,
      isEmpty: () => !state.arrows,
      clear: () => state.clears++,
      draw(data) {
        draws.push(data);
        state.arrows = Boolean(data.lines?.length && this.myTurn(data.turn));
        state.odds = Boolean(data.eval);
      },
      myTurn: (turn) => config.showOpponent || turn === state.color,
      coachedColor: () => state.color,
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
  function diagnostics(includeFen = false) {
    let result;
    onMessage({ type: "kibitz:diagnostics", includeFen }, {}, (data) => { result = structuredClone(data); });
    return result;
  }
  return { driver: env.__kibitzDriver, state, config, requests, draws, diagnostics };
}

test("diagnostics report the current hint without exposing moves, FEN or raw errors", async () => {
  const { driver, state, diagnostics } = startDriver((_query, count) => count === 1
    ? { ...response(hint(80)), status: 200 }
    : { ok: false, status: 503, body: JSON.stringify({ error: `private ${fen}` }) });
  state.position.moves = ["e4"];
  await driver.tick();
  assert.deepEqual(diagnostics(), {
    build: "0.9.2", state: "drawn-quick", request: { viaRelay: true, status: 200, error: null },
  });
  assert.equal(diagnostics(true).fen, fen);
  state.position = { transient: true };
  assert.equal(diagnostics(true).fen, null);
  state.position = { moves: ["d4"] };
  await driver.tick();
  assert.deepEqual(diagnostics(), {
    build: "0.9.2", state: "fetch-failed", request: { viaRelay: true, status: 503, error: "http" },
  });
});

test("returning a lifted piece re-requests an unfinished hint without accepting its stale result", async () => {
  let resolveFirst;
  let reportStart;
  const started = new Promise((resolve) => { reportStart = resolve; });
  const first = new Promise((resolve) => { resolveFirst = resolve; });
  const { driver, state, requests, draws, diagnostics } = startDriver((_query, count) => {
    if (count !== 1) return { ...response(hint(80)), status: 200 };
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
  resolveFirst({ ...response(hint(-80)), status: 202 });
  await run;
  assert.equal(diagnostics().request.status, 200);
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

test("idle odds-only polls do not repaint, but missing odds or arrows recover without a search", async () => {
  const { driver, requests, draws, state } = startDriver();
  await driver.tick();
  for (let i = 0; i < 50; i++) await driver.tick();
  assert.equal(draws.length, 1);
  assert.equal(state.odds, true);
  assert.equal(state.arrows, false);
  state.odds = false;
  await driver.tick();
  assert.equal(state.odds, true);
  state.color = "b";
  await driver.tick();
  assert.equal(state.arrows, true);
  state.arrows = false;
  await driver.tick();
  assert.equal(state.arrows, true);
  assert.equal(requests.length, 1);
});

test("a finished game can have an empty SVG even on the coached turn", async () => {
  const { driver, config, draws } = startDriver(() => response({ turn: "b", terminal: "draw", lines: [] }));
  config.showOpponent = true;
  await driver.tick();
  await driver.tick();
  assert.equal(draws.length, 1);
});

test("an unsupported variant never reaches the engine", async () => {
  const { driver, state, requests, draws } = startDriver();
  state.position = { unsupported: true };
  await driver.tick();
  assert.equal(requests.length, 0);
  assert.equal(draws[0].message, "position unsupported");
});
