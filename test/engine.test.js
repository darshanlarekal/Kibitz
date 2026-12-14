import assert from "node:assert/strict";
import test from "node:test";
import { Engine } from "../engine.js";

function createEngine(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "Worker", previous);
    else delete globalThis.Worker;
  });
  globalThis.Worker = class {
    commands = [];
    postMessage(line) { this.commands.push(line); }
    emit(data) { this.onmessage({ data }); }
    terminate() { this.terminated = true; }
  };
  return new Engine("stockfish.js");
}

test("only the latest position starts when the worker becomes ready", async (t) => {
  const engine = createEngine(t);
  const first = engine.analyze("initial", 12);
  const last = engine.analyze("after e4", 8);
  engine.worker.emit("uciok");
  assert.equal(await first, null);
  assert.equal(engine.worker.commands.at(-1), "isready");
  engine.worker.emit("readyok");
  assert.deepEqual(engine.worker.commands.slice(-2), ["position fen after e4", "go depth 8"]);
  engine.worker.emit("info depth 8 score cp -27 pv e7e5 g1f3");
  engine.worker.emit("bestmove e7e5");
  const result = await last;
  assert.equal(result.bestMove, "e7e5");
  assert.equal(result.info.cp, -27);
  assert.deepEqual(result.info.pv, ["e7e5", "g1f3"]);
});

test("a stopped search owns its remaining info and bestmove, even after two replacements", async (t) => {
  const engine = createEngine(t);
  const worker = engine.worker;
  worker.emit("uciok");
  worker.emit("readyok");
  const first = engine.analyze("A", 16);
  const middle = engine.analyze("B", 12);
  const last = engine.analyze("C", 8);
  assert.equal(await first, null);
  assert.equal(await middle, null);
  assert.deepEqual(worker.commands.slice(3), ["position fen A", "go depth 16", "stop"]);
  worker.emit("info depth 15 score cp 220 pv e2e4");
  worker.emit("bestmove e2e4");
  assert.deepEqual(worker.commands.slice(-2), ["position fen C", "go depth 8"]);
  worker.emit("bestmove g1f3");
  assert.deepEqual(await last, { bestMove: "g1f3", info: null });
});

for (const stage of ["startup", "search", "replacement"]) {
  test(`worker failure during ${stage} rejects outstanding and future analysis`, async (t) => {
    const engine = createEngine(t);
    if (stage !== "startup") engine.worker.emit("readyok");
    if (stage === "replacement") engine.analyze("old", 12);
    const analysis = engine.analyze("current", 8);
    engine.worker.onerror({ message: "worker failed" });
    await assert.rejects(analysis, /engine failed/);
    await assert.rejects(engine.analyze("next", 8), /engine failed/);
    assert.equal(engine.worker.terminated, true);
  });
}

test("cancelling a review releases queued work without attributing late scores to the board", async (t) => {
  const engine = createEngine(t);
  const worker = engine.worker;
  const early = engine.analyze("A", 8);
  engine.stop();
  worker.emit("readyok");
  assert.equal(await early, null);
  assert.equal(worker.commands.includes("position fen A"), false);
  const first = engine.analyze("B", 8);
  const queued = engine.analyze("C", 8);
  engine.stop();
  assert.deepEqual(await Promise.all([first, queued]), [null, null]);
  const next = engine.analyze("D", 12);
  worker.emit("info depth 8 score cp 999 pv a2a4");
  worker.emit("bestmove a2a4");
  assert.deepEqual(worker.commands.slice(-3), ["stop", "position fen D", "go depth 12"]);
  worker.emit("bestmove e2e4");
  assert.deepEqual(await next, { bestMove: "e2e4", info: null });
});

test("a terminal reply is not a move and quitting settles the next search", async (t) => {
  const engine = createEngine(t);
  engine.worker.emit("readyok");
  for (const move of ["0000", "(none)"]) {
    const terminal = engine.analyze("mate", 8);
    engine.worker.emit(`bestmove ${move}`);
    assert.equal(await terminal, null);
  }
  const pending = engine.analyze("initial", 8);
  engine.quit();
  await assert.rejects(pending, /engine stopped/);
  await assert.rejects(engine.analyze("initial", 12), /engine stopped/);
});
