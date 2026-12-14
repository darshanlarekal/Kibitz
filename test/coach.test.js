import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { Chess } from "chess.js";

const script = await readFile(new URL("../coach.js", import.meta.url), "utf8");

test("the in-page coach drops a null-ply replay and analyzes only the observed position", async () => {
  let position = { moves: ["e4", "--?!"] };
  const positions = [];
  let worker;
  const env = {
    Chess, Blob, URL: { createObjectURL: () => "local" }, document: { body: {} },
    MutationObserver: class { observe() {} }, setTimeout() {}, clearTimeout() {},
    __KIBA_ENGINE_SOURCE__: "stockfish",
    __kibitzOverlay: {
      config: { depth: 8, multiPv: 1 }, position: () => position, clear() {}, draw() {},
    },
    Worker: class {
      constructor() { worker = this; }
      postMessage(line) {
        if (line.startsWith("position fen ")) positions.push(line.slice(13));
        if (line.startsWith("go ")) this.onmessage({ data: "bestmove e7e5" });
      }
    },
  };
  runInNewContext(script, env);
  await env.__kibitzCoach.tick();
  assert.deepEqual(positions, []);
  const boardFen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b - - 0 1";
  position = { moves: ["e4", "--", "--"], boardFen };
  const pending = env.__kibitzCoach.tick();
  worker.onmessage({ data: "readyok" });
  await pending;
  assert.deepEqual(positions, [boardFen]);
  position = { moves: ["e4"], boardFen };
  await env.__kibitzCoach.tick();
  assert.equal(positions[1], new Chess().move("e4").after);
});

const afterE4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const afterE4E5 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
const afterD4 = "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1";

function startCoach() {
  const state = { position: null, paused: false, workers: [], draws: [], revoked: [] };
  class TestWorker {
    constructor() {
      if (state.blocked) throw new Error("Worker blocked");
      this.commands = [];
      this.terminated = false;
      state.workers.push(this);
    }
    postMessage(line) { this.commands.push(line); }
    emit(data) { this.onmessage({ data }); }
    fail(message) { this.onerror({ message }); }
    terminate() { this.terminated = true; }
  }
  const env = {
    Chess, Blob, document: { body: {} },
    URL: { createObjectURL: () => "local", revokeObjectURL: url => state.revoked.push(url) },
    MutationObserver: class { observe() {} disconnect() {} }, setTimeout() {}, clearTimeout() {},
    console: { error() {} },
    __KIBA_ENGINE_SOURCE__: "stockfish",
    __kibitzOverlay: {
      get config() { return { depth: 8, multiPv: 1, paused: state.paused }; },
      position: () => state.position,
      configure() {},
      clear() {},
      draw(data) { state.draws.push(data); },
    },
    Worker: TestWorker,
  };
  runInNewContext(script, env);
  return { state, coach: env.__kibitzCoach };
}

test("a worker failure during the only search settles that tick", { timeout: 2000 }, async () => {
  const { state, coach } = startCoach();
  state.position = { fen: afterE4 };
  const active = coach.tick();
  const worker = state.workers[0];
  worker.emit("uciok");
  worker.emit("readyok");
  assert.equal(worker.commands.at(-1), "go depth 8");

  worker.fail("wasm abort");
  assert.equal(await active, undefined);
  assert.equal(worker.terminated, true);
  assert.equal(state.draws.at(-1).error, true);
  assert.equal(state.draws.at(-1).message, "coach error");
  await coach.tick();
  assert.equal(state.workers.length, 1, "the failed position does not trigger a restart loop");
  coach.destroy();
  assert.deepEqual(state.revoked, ["local"]);
});

test("a failure while paused keeps the board clear and reconnects after resuming", { timeout: 2000 }, async () => {
  const { state, coach } = startCoach();
  state.position = { fen: afterE4 };
  const active = coach.tick();
  const worker = state.workers[0];
  worker.emit("uciok");
  worker.emit("readyok");
  state.paused = true;

  worker.fail("wasm abort");
  assert.equal(await active, undefined);
  assert.equal(state.draws.length, 0);

  state.paused = false;
  coach.configure({});
  const next = coach.tick();
  assert.equal(state.workers.length, 2);
  const second = state.workers[1];
  second.emit("uciok");
  second.emit("readyok");
  second.emit("info depth 8 score cp 20 multipv 1 pv e7e5");
  second.emit("bestmove e7e5");
  await next;
  assert.equal(state.draws.at(-1).fen, afterE4);
});

test("a worker failure settles active and queued hints and reconnects for the next position", { timeout: 2000 }, async () => {
  const { state, coach } = startCoach();
  state.position = { fen: afterE4 };
  const active = coach.tick();
  const first = state.workers[0];
  first.emit("uciok");
  first.emit("readyok");
  state.position = { fen: afterE4E5 };
  const queued = coach.tick();
  assert.equal(first.commands.at(-1), "stop");

  first.fail("wasm abort");
  assert.equal(await active, undefined);
  assert.equal(await queued, undefined);
  assert.equal(first.terminated, true);
  assert.equal(state.draws.at(-1).error, true);
  assert.equal(state.draws.at(-1).message, "coach error");

  state.position = { fen: afterD4 };
  const next = coach.tick();
  assert.equal(state.workers.length, 2);
  const second = state.workers[1];
  first.emit("bestmove e7e5");
  assert.equal(state.draws.length, 1);

  second.emit("uciok");
  second.emit("readyok");
  second.emit("info depth 8 score cp 12 multipv 1 pv d7d5 g8f6");
  second.emit("bestmove d7d5");
  await next;
  assert.equal(state.draws.at(-1).fen, afterD4);
  assert.deepEqual(second.commands.slice(-2), [`position fen ${afterD4}`, "go depth 8"]);
});

test("a startup worker failure settles the waiting tick and the next position reconnects", { timeout: 2000 }, async () => {
  const { state, coach } = startCoach();
  state.position = { fen: afterE4 };
  const pending = coach.tick();
  const first = state.workers[0];
  assert.deepEqual(first.commands, ["uci"]);

  first.fail("failed to boot");
  assert.equal(await pending, undefined);
  assert.equal(first.terminated, true);
  assert.equal(state.draws.at(-1).error, true);
  assert.equal(state.draws.at(-1).message, "coach error");

  state.position = { fen: afterE4E5 };
  const next = coach.tick();
  assert.equal(state.workers.length, 2);
  const second = state.workers[1];
  second.emit("uciok");
  second.emit("readyok");
  assert.deepEqual(second.commands.slice(-2), [`position fen ${afterE4E5}`, "go depth 8"]);
  second.emit("info depth 8 score cp 20 multipv 1 pv e7e5");
  second.emit("bestmove e7e5");
  await next;
  assert.equal(state.draws.at(-1).fen, afterE4E5);
});

test("a blocked worker does not loop and shutdown releases a pending startup", { timeout: 2000 }, async () => {
  const { state, coach } = startCoach();
  state.blocked = true;
  state.position = { fen: afterE4 };
  await coach.tick();
  await coach.tick();
  assert.deepEqual(state.draws.map(data => data.message), ["coach error"]);

  state.blocked = false;
  state.position = { fen: afterD4 };
  const pending = coach.tick();
  coach.destroy();
  await pending;
  assert.equal(state.workers[0].terminated, true);
  assert.deepEqual(state.revoked, ["local"]);
  state.workers[0].emit("readyok");
  assert.deepEqual(state.workers[0].commands, ["uci"]);
});

test("only the newest pre-ready position is analyzed and the older tick settles", { timeout: 2000 }, async () => {
  const { state, coach } = startCoach();
  state.position = { fen: afterE4 };
  const first = coach.tick();
  state.position = { fen: afterE4E5 };
  const last = coach.tick();
  assert.equal(await first, undefined);

  const worker = state.workers[0];
  worker.emit("uciok");
  worker.emit("readyok");
  assert.deepEqual(
    worker.commands.filter((line) => line.startsWith("position fen ")),
    [`position fen ${afterE4E5}`]
  );
  worker.emit("info depth 8 score cp 20 multipv 1 pv e7e5");
  worker.emit("bestmove e7e5");
  await last;
  assert.equal(state.draws.at(-1).fen, afterE4E5);
});
