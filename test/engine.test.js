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
    emit(data) { this.onmessage?.({ data }); }
    terminate() { this.terminated = true; }
  };
  return new Engine("stockfish.js");
}

function useFakeTimers(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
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

test("startup without any reply times out and ignores late worker traffic", async (t) => {
  useFakeTimers(t);
  const engine = createEngine(t);
  const worker = engine.worker;
  const errors = [];
  engine.onError = (error) => errors.push(error);
  const pending = engine.analyze("initial", 8);
  const lateError = worker.onerror;
  const rejection = assert.rejects(pending, /startup timed out/);
  t.mock.timers.tick(5 * 60_000);
  await rejection;
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /startup timed out/);
  assert.equal(worker.terminated, true);
  await assert.rejects(engine.analyze("later", 8), /startup timed out/);
  worker.emit("uciok");
  worker.emit("readyok");
  worker.emit("info depth 8 score cp 40 pv e2e4");
  worker.emit("bestmove e2e4");
  lateError({ message: "late" });
  t.mock.timers.tick(5 * 60_000);
  assert.equal(errors.length, 1);
  assert.deepEqual(worker.commands, ["uci"]);
});

test("startup times out when uciok arrives but readyok never does", async (t) => {
  useFakeTimers(t);
  const engine = createEngine(t);
  const worker = engine.worker;
  const errors = [];
  engine.onError = (error) => errors.push(error);
  const pending = engine.analyze("initial", 8);
  t.mock.timers.tick(20_000);
  worker.emit("uciok");
  const rejection = assert.rejects(pending, /startup timed out/);
  t.mock.timers.tick(5 * 60_000);
  await rejection;
  assert.equal(errors.length, 1);
  assert.equal(worker.terminated, true);
  assert.deepEqual(worker.commands, ["uci", "setoption name Hash value 32", "isready"]);
});

test("uciok progress extends startup until readyok arrives", async (t) => {
  useFakeTimers(t);
  const engine = createEngine(t);
  const worker = engine.worker;
  let errors = 0;
  engine.onError = () => errors++;
  const pending = engine.analyze("initial", 8);
  t.mock.timers.tick(20_000);
  worker.emit("uciok");
  t.mock.timers.tick(20_000);
  worker.emit("readyok");
  assert.deepEqual(worker.commands.slice(-2), ["position fen initial", "go depth 8"]);
  worker.emit("bestmove e7e5");
  assert.equal((await pending).bestMove, "e7e5");
  t.mock.timers.tick(5 * 60_000);
  assert.equal(errors, 0);
  assert.equal(worker.terminated, undefined);
});

test("a silent active search times out, settles once and terminates the worker", async (t) => {
  useFakeTimers(t);
  const engine = createEngine(t);
  const worker = engine.worker;
  const errors = [];
  engine.onError = (error) => errors.push(error);
  worker.emit("uciok");
  worker.emit("readyok");
  const pending = engine.analyze("fen", 12);
  const rejection = assert.rejects(pending, /search timed out/);
  t.mock.timers.tick(5 * 60_000);
  await rejection;
  assert.equal(errors.length, 1);
  assert.equal(worker.terminated, true);
  const commands = worker.commands.slice();
  assert.deepEqual(commands.slice(-2), ["position fen fen", "go depth 12"]);
  worker.emit("info depth 12 score cp 30 pv e2e4");
  worker.emit("bestmove e2e4");
  t.mock.timers.tick(5 * 60_000);
  assert.equal(errors.length, 1);
  assert.deepEqual(worker.commands, commands);
  await assert.rejects(engine.analyze("later", 8), /search timed out/);
});

test("active search progress keeps a long search alive but leaves no deadline after bestmove", async (t) => {
  useFakeTimers(t);
  const engine = createEngine(t);
  const worker = engine.worker;
  let errors = 0;
  engine.onError = () => errors++;
  worker.emit("uciok");
  worker.emit("readyok");
  const pending = engine.analyze("long", 24);
  for (let i = 0; i < 180; i++) {
    t.mock.timers.tick(2_000);
    worker.emit(`info depth ${i} score cp ${i} pv e2e4`);
  }
  worker.emit("bestmove e2e4");
  const result = await pending;
  assert.equal(result.bestMove, "e2e4");
  assert.equal(result.info.depth, 179);
  t.mock.timers.tick(5 * 60_000);
  assert.equal(errors, 0);
  assert.equal(worker.terminated, undefined);
});

test("a search that goes silent after progress still times out and ignores late replies", async (t) => {
  useFakeTimers(t);
  const engine = createEngine(t);
  const worker = engine.worker;
  const errors = [];
  engine.onError = (error) => errors.push(error);
  worker.emit("uciok");
  worker.emit("readyok");
  const pending = engine.analyze("fen", 20);
  t.mock.timers.tick(10_000);
  worker.emit("info depth 10 score cp 15 pv e2e4");
  const rejection = assert.rejects(pending, /search timed out/);
  t.mock.timers.tick(5 * 60_000);
  await rejection;
  assert.equal(errors.length, 1);
  assert.equal(worker.terminated, true);
  worker.emit("bestmove e2e4");
  t.mock.timers.tick(5 * 60_000);
  assert.equal(errors.length, 1);
});

test("a replaced stopped search that never drains times out without sending stale commands", async (t) => {
  useFakeTimers(t);
  const engine = createEngine(t);
  const worker = engine.worker;
  const errors = [];
  engine.onError = (error) => errors.push(error);
  worker.emit("uciok");
  worker.emit("readyok");
  const first = engine.analyze("A", 16);
  const replacement = engine.analyze("B", 12);
  assert.equal(await first, null);
  assert.deepEqual(worker.commands.slice(-3), ["position fen A", "go depth 16", "stop"]);
  worker.emit("info depth 15 score cp 220 pv e2e4");
  const rejection = assert.rejects(replacement, /stop timed out/);
  t.mock.timers.tick(5 * 60_000);
  await rejection;
  assert.equal(errors.length, 1);
  assert.equal(worker.terminated, true);
  assert.deepEqual(worker.commands.slice(-3), ["position fen A", "go depth 16", "stop"]);
  worker.emit("bestmove e2e4");
  t.mock.timers.tick(5 * 60_000);
  assert.equal(errors.length, 1);
  assert.deepEqual(worker.commands.slice(-3), ["position fen A", "go depth 16", "stop"]);
  await assert.rejects(engine.analyze("C", 8), /stop timed out/);
});

test("stopping the only active search bounds an unanswered drain", async (t) => {
  useFakeTimers(t);
  const engine = createEngine(t);
  const worker = engine.worker;
  const errors = [];
  engine.onError = (error) => errors.push(error);
  worker.emit("uciok");
  worker.emit("readyok");
  const search = engine.analyze("A", 12);
  engine.stop();
  assert.equal(await search, null);
  t.mock.timers.tick(5 * 60_000);
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /stop timed out/);
  assert.equal(worker.terminated, true);
  await assert.rejects(engine.analyze("B", 8), /stop timed out/);
});

test("draining a stopped search clears its deadline and starts the replacement", async (t) => {
  useFakeTimers(t);
  const engine = createEngine(t);
  const worker = engine.worker;
  let errors = 0;
  engine.onError = () => errors++;
  worker.emit("uciok");
  worker.emit("readyok");
  const first = engine.analyze("A", 16);
  const next = engine.analyze("B", 12);
  assert.equal(await first, null);
  t.mock.timers.tick(4_000);
  worker.emit("bestmove e2e4");
  assert.deepEqual(worker.commands.slice(-2), ["position fen B", "go depth 12"]);
  worker.emit("bestmove d7d5");
  assert.deepEqual(await next, { bestMove: "d7d5", info: null });
  const commands = worker.commands.slice();
  t.mock.timers.tick(5 * 60_000);
  assert.equal(errors, 0);
  assert.equal(worker.terminated, undefined);
  assert.deepEqual(worker.commands, commands);
});

for (const stage of ["startup", "search", "drain"]) {
  test(`quitting during ${stage} clears deadlines and keeps onError silent`, async (t) => {
    useFakeTimers(t);
    const engine = createEngine(t);
    const worker = engine.worker;
    let errors = 0;
    engine.onError = () => errors++;
    let pending;
    if (stage !== "startup") {
      worker.emit("uciok");
      worker.emit("readyok");
    }
    if (stage === "drain") {
      const started = engine.analyze("A", 12);
      pending = engine.analyze("B", 8);
      assert.equal(await started, null);
    } else {
      pending = engine.analyze("initial", 8);
    }
    const lateError = worker.onerror;
    engine.quit();
    await assert.rejects(pending, /engine stopped/);
    assert.equal(errors, 0);
    assert.equal(worker.terminated, true);
    const commands = worker.commands.slice();
    worker.emit("readyok");
    worker.emit("info depth 8 score cp 50 pv e2e4");
    worker.emit("bestmove e2e4");
    lateError({ message: "late" });
    t.mock.timers.tick(5 * 60_000);
    assert.equal(errors, 0);
    assert.equal(worker.terminated, true);
    assert.deepEqual(worker.commands, commands);
  });
}

test("a worker error clears pending deadlines and reports the failure once", async (t) => {
  useFakeTimers(t);
  const engine = createEngine(t);
  const worker = engine.worker;
  const errors = [];
  engine.onError = (error) => errors.push(error);
  worker.emit("uciok");
  worker.emit("readyok");
  const pending = engine.analyze("initial", 8);
  const failure = { message: "worker failed" };
  const fail = worker.onerror;
  fail(failure);
  await assert.rejects(pending, /engine failed/);
  assert.equal(errors.length, 1);
  assert.equal(errors[0], failure);
  assert.equal(worker.terminated, true);
  fail({ message: "again" });
  t.mock.timers.tick(5 * 60_000);
  assert.equal(errors.length, 1);
  await assert.rejects(engine.analyze("next", 8), /engine failed/);
});
