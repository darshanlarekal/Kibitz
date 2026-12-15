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
  const engineProbes = [];
  const draws = [];
  const state = {
    position: { boardFen: fen }, clears: 0, aborts: 0, arrows: false, odds: false, color: "w",
    now: 0, available: true, builtin: false, hidden: false,
  };
  const svg = { setAttribute: noop };
  let onMessage;
  state.speech = [];
  const region = {
    isConnected: true,
    get textContent() { return state.speech.at(-1) ?? ""; },
    set textContent(value) { state.speech.push(value); },
  };
  const env = {
    chrome: { runtime: { sendMessage: noop, onMessage: { addListener(fn) { onMessage = fn; } } } },
    URLSearchParams,
    crypto: { randomUUID: () => "test-tab" },
    performance: { now: () => state.now },
    document: {
      get hidden() { return state.hidden; },
      body: {},
      addEventListener: noop, removeEventListener: noop,
      querySelector(selector) {
        if (selector === ".kibitz-announcement") return region;
        if (selector === "svg.kibitz-overlay") return svg;
        if (selector === ".kibitz-panel .kibitz-odds[hidden]" && !state.odds) return {};
        return null;
      },
    },
    window: { addEventListener: noop, removeEventListener: noop },
    MutationObserver: class { observe() {} disconnect() {} },
    setInterval: noop, clearInterval: noop,
    setTimeout: noop, clearTimeout: noop,
    __kibitzOverlay: {
      build: "0.9.2", config,
      position: () => state.position,
      lowTime: () => state.lowTime,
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
      if (path.startsWith("/api/engine?")) {
        engineProbes.push(path);
        return response({ available: state.available, ...(state.builtin ? { builtin: true } : {}) });
      }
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
  return { driver: env.__kibitzDriver, state, config, requests, draws, diagnostics, engineProbes };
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

test("copying follows the coached position, even before the next poll or during a drag", async () => {
  const { driver, state, config, requests } = startDriver(() => response({
    ...hint(-20), variation: "e5 Nf3 Nc6", eval: { text: "−0.2" },
  }));
  assert.equal(driver.currentLine(), null);
  await driver.tick();
  assert.equal(driver.currentLine(), null);
  config.showOpponent = true;
  await driver.tick();
  assert.equal(driver.currentLine(), "e5 Nf3 Nc6 (−0.2)");
  state.position = { transient: true };
  assert.equal(driver.currentLine(), null);
  await driver.tick();
  state.position = { boardFen: fen };
  await driver.tick();
  assert.equal(driver.currentLine(), "e5 Nf3 Nc6 (−0.2)");
  assert.equal(requests.length, 1);
  state.position = { moves: ["d4"] };
  assert.equal(driver.currentLine(), null);
  state.position = { boardFen: fen };
  driver.refresh({ resample: true });
  assert.equal(driver.currentLine(), null);
  await driver.tick();
  config.paused = true;
  assert.equal(driver.currentLine(), null);
});

test("copy never offers a stale line after a failure, game end or engine switch", async () => {
  const { driver, config, state } = startDriver((query, count) => {
    if (count === 1) return response({ ...hint(0), variation: "c5" });
    if (count === 2) return { ok: false, status: 503 };
    return response({ ...hint(0), terminal: "draw", lines: [], eval: null });
  });
  state.color = "b";
  await driver.tick();
  assert.equal(driver.currentLine(), "c5");
  config.engine = "lite";
  assert.equal(driver.currentLine(), null);
  config.engine = "maia3-5m";
  driver.refresh({ resample: true });
  await driver.tick();
  assert.equal(driver.currentLine(), null);
  await driver.tick();
  assert.equal(driver.currentLine(), null);
});

test("a failed deep search retires the quick line even when the arrows remain", async () => {
  let quickLine;
  const { driver, state, config, diagnostics } = startDriver((query, count) => {
    if (count === 1) return response({ ...hint(0), engine: "lite", variation: "e5 Nf3" });
    quickLine = driver.currentLine();
    return { ok: false, status: 503 };
  });
  config.engine = "lite";
  state.color = "b";
  await driver.tick();
  assert.equal(quickLine, "e5 Nf3");
  assert.equal(driver.currentLine(), null);
  assert.equal(state.arrows, true);
  assert.deepEqual(state.speech, ["Best e7e5. Even."]);
  assert.equal(diagnostics().request.error, "http");
});

test("only the final Stockfish recommendation is announced, not low-time searches or repaints", async () => {
  const { driver, config, state, requests } = startDriver((_query, count) =>
    response({ ...hint(count === 2 ? -44 : 100), engine: "lite", best: { uci: "e7e5", san: "e5" } }));
  config.engine = "lite";
  state.color = "b";
  await driver.tick();
  state.lowTime = { depth: 8, multiPv: 1 };
  await driver.tick();
  state.arrows = false;
  await driver.tick();
  assert.equal(requests.length, 3);
  assert.deepEqual(state.speech, ["Best e5. Black ahead by 0.4."]);
  state.position = { moves: ["d4"] };
  await driver.tick();
  assert.deepEqual(state.speech.slice(-2), ["", "Best e5. White ahead by 1.0."]);
});

test("a failed deep search announces the usable quick result", async () => {
  const { driver, config, state } = startDriver((_query, count) => count === 1
    ? response({ ...hint(30), engine: "lite", eval: { whitePovMate: 3 } })
    : { ok: false, error: "timeout" });
  config.engine = "lite";
  state.color = "b";
  await driver.tick();
  assert.deepEqual(state.speech, ["Best e7e5. White mates in 3."]);
});

test("opponent hints, re-sampling, pause and retry respect what the user can see", async () => {
  const { driver, config, state } = startDriver((_query, count) => {
    if (count > 3) return { ok: false, error: "timeout" };
    const best = count === 3 ? { uci: "c7c5", san: "c5" } : { uci: "e7e5", san: "e5" };
    return response({ ...hint(50), best });
  });
  await driver.tick();
  assert.deepEqual(state.speech, []);
  config.showOpponent = true;
  driver.refresh();
  await driver.tick();
  for (let i = 0; i < 2; i++) {
    driver.refresh({ resample: true });
    await driver.tick();
  }
  assert.deepEqual(state.speech, ["Best e5. White ahead by 0.5.", "Best c5. White ahead by 0.5."]);
  config.paused = true;
  driver.refresh();
  assert.equal(state.speech.at(-1), "");
  config.paused = false;
  await driver.tick();
  await driver.tick();
  assert.deepEqual(state.speech.slice(-2), ["", "engine timed out"]);
});

test("an unsupported variant never reaches the engine", async () => {
  const { driver, state, requests, draws } = startDriver();
  state.position = { unsupported: true };
  await driver.tick();
  assert.equal(requests.length, 0);
  assert.equal(draws[0].message, "position unsupported");
  await driver.tick();
  assert.deepEqual(state.speech, ["position unsupported"]);
});

test("a built-in engine that cannot serve the selected engine reports the server offline and recovers", async () => {
  const { driver, state, requests, draws, engineProbes } = startDriver();
  state.available = false;
  state.builtin = true;
  await driver.tick();
  assert.equal(draws.at(-1).message, "server offline");
  assert.equal(engineProbes.length, 1);
  assert.equal(requests.length, 0);

  state.now = 1000;
  await driver.tick();
  assert.equal(engineProbes.length, 1);
  assert.equal(draws.at(-1).message, "server offline");

  state.available = true;
  state.builtin = false;
  state.now = 2000;
  await driver.tick();
  assert.equal(engineProbes.length, 2);
  assert.equal(requests.length, 1);
  assert.equal(draws.at(-1).engine, "maia3-5m");
});

test("offline and permission failures keep diagnostics errors within the allowed set", async () => {
  for (const error of ["offline", "permission"]) {
    const { driver, state, diagnostics } = startDriver(() => ({ ok: false, status: 0, error }));
    await driver.tick();
    assert.deepEqual(diagnostics().request, { viaRelay: true, status: 0, error: "connection" });
    assert.deepEqual(state.speech, [error === "offline" ? "server offline" : "allow local server access"]);
  }
});

test("installing an engine restores hints on the same board without a reload", async () => {
  const { driver, state, requests, draws, engineProbes } = startDriver();
  state.available = false;
  await driver.tick();
  assert.equal(draws.at(-1).message, "engine not installed");
  for (let poll = 1; poll <= 4; poll++) {
    state.now = poll * 800;
    await driver.tick();
  }
  assert.equal(engineProbes.length, 2);
  assert.equal(requests.length, 0);
  assert.deepEqual(state.speech, ["engine not installed"]);

  state.available = true;
  state.now = 4800;
  await driver.tick();
  assert.equal(engineProbes.length, 3);
  assert.equal(requests.length, 1);
  assert.equal(draws.at(-1).engine, "maia3-5m");
  state.now = 8000;
  await driver.tick();
  assert.equal(engineProbes.length, 3);
  assert.equal(requests.length, 1);
});

test("moves and resampling respect an unavailable engine's retry deadline", async () => {
  const { driver, state, config, requests, engineProbes } = startDriver();
  state.available = false;
  await driver.tick();
  state.position = { moves: ["d4"] };
  state.available = true;
  state.now = 1999;
  await driver.tick();
  driver.refresh({ resample: true });
  await driver.tick();
  config.paused = true;
  await driver.tick();
  config.paused = false;
  await driver.tick();
  assert.equal(engineProbes.length, 1);
  assert.equal(requests.length, 0);

  state.now = 2000;
  await driver.tick();
  assert.equal(engineProbes.length, 2);
  assert.deepEqual(requests.map(q => q.get("moves")), ["d4"]);
});

test("a missing engine waits for a visible, unpaused board before retrying", async () => {
  const { driver, state, config, requests, engineProbes } = startDriver();
  state.available = false;
  await driver.tick();
  state.available = true;
  state.now = 3000;
  state.hidden = true;
  await driver.tick();
  state.hidden = false;
  config.paused = true;
  await driver.tick();
  assert.equal(engineProbes.length, 1);
  assert.equal(requests.length, 0);
  config.paused = false;
  await driver.tick();
  assert.equal(engineProbes.length, 2);
  assert.equal(requests.length, 1);
});

test("switching engines bypasses the previous engine's cooldown", async () => {
  const { driver, state, config, requests, engineProbes } = startDriver();
  config.engine = "full";
  state.available = false;
  await driver.tick();
  config.engine = "maia3-5m";
  state.available = true;
  await driver.tick();
  state.now = 2500;
  await driver.tick();
  assert.deepEqual(engineProbes, ["/api/engine?name=full", "/api/engine?name=maia3-5m"]);
  assert.equal(requests.length, 1);
});

test("Maia 3 sampling changes take effect on the next hint", async () => {
  const { driver, config, requests } = startDriver();
  config.maia3Temp = 0;
  config.maia3TopP = 1;
  await driver.tick();
  assert.equal(requests.at(-1).get("temperature"), "0");
  assert.equal(requests.at(-1).get("topP"), "1");

  config.maia3Temp = 0.5;
  config.maia3TopP = 0.8;
  driver.refresh();
  await driver.tick();
  assert.equal(requests.length, 2);
  assert.equal(requests.at(-1).get("temperature"), "0.5");
  assert.equal(requests.at(-1).get("topP"), "0.8");

  // Temperature 0 disables Top P in the panel but keeps its stored value.
  config.maia3Temp = 0;
  driver.refresh();
  await driver.tick();
  assert.equal(requests.length, 3);
  assert.equal(requests.at(-1).get("temperature"), "0");
  assert.equal(requests.at(-1).get("topP"), "0.8");
});
