import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { formatHint, hintPosition } from "../hint.js";

const hostScript = await readFile(new URL("../extension/engine-host.js", import.meta.url), "utf8");
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const hintApi = { hintPosition, formatHint };

function hintPath(query = {}) {
  return `/api/hint?${new URLSearchParams(query)}`;
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function makeTimers() {
  let now = 0;
  let nextId = 0;
  const pending = new Map();
  return {
    setTimeout(fn, ms) {
      const id = ++nextId;
      pending.set(id, { at: now + Math.max(0, Number(ms) || 0), fn });
      return id;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let pickedId = null;
        let picked = null;
        for (const [id, timer] of pending) {
          if (timer.at > target) continue;
          if (!picked || timer.at < picked.at || (timer.at === picked.at && id < pickedId)) {
            picked = timer;
            pickedId = id;
          }
        }
        if (!picked) break;
        pending.delete(pickedId);
        now = picked.at;
        picked.fn();
      }
      now = target;
    },
    count() {
      return pending.size;
    },
  };
}

function makeWorkerClass(workers) {
  return class MockWorker {
    constructor(url) {
      this.url = url;
      this.commands = [];
      this.terminated = false;
      this.onmessage = null;
      this.onerror = null;
      workers.push(this);
    }
    postMessage(command) {
      this.commands.push(command);
    }
    emit(data) {
      this.onmessage?.({ data });
    }
    error(event = { message: "boom" }) {
      this.onerror?.(event);
    }
    terminate() {
      this.terminated = true;
    }
  };
}

function makeHost({ hint = hintApi, timers = makeTimers(), useGlobals = false } = {}) {
  const workers = [];
  const WorkerClass = makeWorkerClass(workers);
  const extra = useGlobals ? { Worker: WorkerClass, __kibitzHint: hint } : {};
  const context = { URL, URLSearchParams, ...extra };
  runInNewContext(hostScript, context, { filename: "engine-host.js" });
  const create = context.__kibitzEngineHost.create;
  const options = useGlobals
    ? { workerUrl: "stockfish.js", timers }
    : { workerUrl: "stockfish.js", WorkerClass, hint, timers };
  return { host: create(options), workers, timers };
}

function handshake(worker) {
  worker.emit("uciok");
  worker.emit("readyok");
}

function captureHint(calls) {
  return {
    hintPosition(params) {
      return { fen: params.get("fen") || START, turn: "w", terminal: null };
    },
    formatHint(fen, turn, result, multipv, maia3) {
      calls.push({ fen, turn, result, multipv, maia3 });
      return {
        best: { rank: 1, uci: result.uci, san: result.uci, cp: null, mate: null },
        lines: result.lines,
        eval: null,
        variation: result.uci,
      };
    },
  };
}

test("start is idempotent and completes the UCI handshake before becoming ready", () => {
  const { host, workers } = makeHost({ useGlobals: true });
  assert.deepEqual(plain(host.status()), { ready: false, searching: false, queued: 0 });
  assert.equal(workers.length, 0);

  host.start();
  host.start();
  assert.equal(workers.length, 1);
  const worker = workers[0];
  assert.equal(worker.url, "stockfish.js");
  assert.deepEqual(worker.commands, ["uci"]);

  worker.emit("uciok");
  assert.deepEqual(worker.commands, [
    "uci",
    "setoption name Hash value 32",
    "isready",
  ]);
  assert.deepEqual(plain(host.status()), { ready: false, searching: false, queued: 0 });

  worker.emit("readyok");
  assert.deepEqual(plain(host.status()), { ready: true, searching: false, queued: 0 });
});

test("a queued hint runs after ready and returns formatted lines, then replays from cache", async () => {
  const { host, workers, timers } = makeHost({ useGlobals: true });
  host.start();
  const worker = workers[0];
  const path = hintPath({ fen: START });
  const pending = host.handleHint(path, { client: "tab", seq: 1 });
  assert.deepEqual(plain(host.status()), { ready: false, searching: false, queued: 1 });
  assert.equal(worker.commands.some((command) => command.startsWith("go ")), false);

  worker.emit("uciok");
  assert.deepEqual(plain(host.status()), { ready: false, searching: false, queued: 1 });
  worker.emit("readyok");
  assert.deepEqual(plain(host.status()), { ready: true, searching: true, queued: 0 });
  assert.deepEqual(worker.commands.slice(-3), [
    "setoption name MultiPV value 3",
    `position fen ${START}`,
    "go depth 12",
  ]);

  worker.emit("info depth 11 multipv 2 score cp 20 pv d2d4 d7d5");
  worker.emit("info depth 12 multipv 1 score cp 35 pv e2e4 e7e5 g1f3");
  worker.emit("info depth 12 multipv 2 score cp 22 pv d2d4 d7d5 c2c4");
  worker.emit("info depth 12 multipv 3 score mate -2 pv f2f3 e7e5");
  worker.emit("bestmove e2e4 ponder e7e5");

  const response = await pending;
  assert.equal(response.ok, true);
  assert.equal(response.status, 200);
  const payload = JSON.parse(response.body);
  assert.equal(payload.fen, START);
  assert.equal(payload.turn, "w");
  assert.equal(payload.depth, 12);
  assert.equal(payload.engine, "lite");
  assert.equal(payload.terminal, undefined);
  assert.equal(payload.best.san, "e4");
  assert.deepEqual(payload.lines.map((line) => line.rank), [1, 2, 3]);
  assert.equal(payload.lines[1].cp, 22);
  assert.equal(payload.lines[2].mate, -2);
  assert.equal(payload.eval.cp, 35);
  assert.equal(payload.variation, "e4 e5 Nf3");
  assert.deepEqual(plain(host.status()), { ready: true, searching: false, queued: 0 });
  assert.equal(timers.count(), 0);

  const commandCount = worker.commands.length;
  const cached = await host.handleHint(path, { client: "tab", seq: 1 });
  assert.deepEqual(plain(cached), plain(response));
  assert.equal(worker.commands.length, commandCount);
  timers.advance(40_000);
  assert.equal(worker.terminated, false);
  assert.deepEqual(plain(host.status()), { ready: true, searching: false, queued: 0 });
});

test("search result keeps sorted MultiPV slots and resets cp and mate correctly", async () => {
  const calls = [];
  const { host, workers, timers } = makeHost({ hint: captureHint(calls) });
  host.start();
  const worker = workers[0];
  handshake(worker);

  const pending = host.handleHint(hintPath({ fen: START, depth: "12", multipv: "2" }));
  assert.deepEqual(worker.commands.slice(-3), [
    "setoption name MultiPV value 2",
    `position fen ${START}`,
    "go depth 12",
  ]);
  worker.emit("info depth 5 multipv 2 score cp 10 pv d2d4");
  worker.emit("info depth 6 multipv 1 score mate 3 pv e2e4");
  worker.emit("info depth 7 multipv 1 score cp 44 pv e2e4 e7e5");
  worker.emit("info depth 8 multipv 2 score cp 15 pv d2d4 d7d5");
  worker.emit("info depth 9 multipv 2 score mate -4 pv d2d4 c2c4");
  worker.emit("bestmove e2e4 ponder e7e5");

  const response = await pending;
  assert.equal(response.ok, true);
  const payload = JSON.parse(response.body);
  assert.equal(payload.fen, START);
  assert.equal(payload.depth, 12);
  assert.equal(payload.engine, "lite");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].fen, START);
  assert.equal(calls[0].turn, "w");
  assert.equal(calls[0].multipv, 2);
  assert.equal(calls[0].maia3, false);
  assert.deepEqual(plain(calls[0].result), {
    uci: "e2e4",
    lines: [
      { rank: 1, pv: ["e2e4", "e7e5"], cp: 44, depth: 7 },
      { rank: 2, pv: ["d2d4", "c2c4"], mate: -4, depth: 9 },
    ],
  });

  const none = host.handleHint(hintPath({ fen: START, depth: "8", multipv: "1" }));
  worker.emit("bestmove (none)");
  assert.deepEqual(plain(await none), { ok: false, status: 503, body: '{"error":"invalid engine move"}' });
  const zero = host.handleHint(hintPath({ fen: START, depth: "9", multipv: "1" }));
  worker.emit("bestmove 0000 ponder e7e5");
  assert.deepEqual(plain(await zero), { ok: false, status: 503, body: '{"error":"invalid engine move"}' });
  assert.equal(calls.length, 1);
  assert.deepEqual(plain(host.status()), { ready: true, searching: false, queued: 0 });

  const next = host.handleHint(hintPath({ fen: START, depth: "10", multipv: "1" }));
  worker.emit("info depth 10 score cp 5 pv e2e4");
  worker.emit("bestmove e2e4");
  assert.equal((await next).ok, true);
  assert.equal(calls.length, 2);
  assert.equal(timers.count(), 0);
});

test("depth and multipv are clamped and rounded with server fallback semantics", async () => {
  const calls = [];
  const { host, workers, timers } = makeHost({ hint: captureHint(calls) });
  host.start();
  const worker = workers[0];
  handshake(worker);

  const cases = [
    { query: { fen: START }, depth: 12, multipv: 3, go: "go depth 12", option: "setoption name MultiPV value 3" },
    { query: { fen: START, depth: "1", multipv: "99" }, depth: 6, multipv: 5, go: "go depth 6", option: "setoption name MultiPV value 5" },
    { query: { fen: START, depth: "99", multipv: "0" }, depth: 18, multipv: 1, go: "go depth 18", option: "setoption name MultiPV value 1" },
    { query: { fen: START, depth: "10.6", multipv: "2.4" }, depth: 11, multipv: 2, go: "go depth 11", option: "setoption name MultiPV value 2" },
  ];
  for (const item of cases) {
    const pending = host.handleHint(hintPath(item.query));
    assert.deepEqual(worker.commands.slice(-3), [
      item.option,
      `position fen ${START}`,
      item.go,
    ]);
    worker.emit("bestmove e2e4");
    const response = await pending;
    assert.equal(response.ok, true);
    const payload = JSON.parse(response.body);
    assert.equal(payload.depth, item.depth);
    assert.equal(calls.at(-1).multipv, item.multipv);
  }

  const commandCount = worker.commands.length;
  const fallback = await host.handleHint(hintPath({ fen: START, depth: "abc", multipv: "" }));
  assert.equal(fallback.ok, true);
  assert.equal(JSON.parse(fallback.body).depth, 12);
  assert.equal(worker.commands.length, commandCount);
  assert.equal(timers.count(), 0);
});

test("invalid positions return 400 and terminal positions skip search", async () => {
  const { host, workers } = makeHost();
  const invalid = await host.handleHint("/api/hint?fen=not-a-fen");
  assert.deepEqual(plain(invalid), {
    ok: false,
    status: 400,
    body: '{"error":"invalid position"}',
  });
  assert.equal(workers.length, 0);

  const terminal = await host.handleHint(hintPath({ moves: "f3,e5,g4,Qh4#", depth: "99", multipv: "0" }));
  assert.equal(terminal.ok, true);
  assert.equal(terminal.status, 200);
  const payload = JSON.parse(terminal.body);
  assert.deepEqual(payload, {
    fen: "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3",
    turn: "w",
    depth: 18,
    engine: "lite",
    terminal: "checkmate",
    best: null,
    lines: [],
    eval: null,
  });
  assert.equal(workers.length, 0);
  assert.equal(host.status().ready, false);
});

test("a newer sequence cancels the active search and drains before the next go", async () => {
  const { host, workers, timers } = makeHost();
  host.start();
  const worker = workers[0];
  handshake(worker);

  const first = host.handleHint(hintPath({ fen: START, depth: "12" }), { client: "tab", seq: 1 });
  assert.equal(worker.commands.at(-1), "go depth 12");
  const second = host.handleHint(hintPath({ fen: START, depth: "8" }), { client: "tab", seq: 2 });

  assert.deepEqual(plain(await first), { ok: true, status: 200, body: '{"cancelled":true}' });
  assert.equal(worker.commands.at(-1), "stop");
  assert.deepEqual(plain(host.status()), { ready: true, searching: true, queued: 1 });
  const stopIndex = worker.commands.lastIndexOf("stop");
  assert.equal(worker.commands.slice(stopIndex + 1).some((command) => command.startsWith("go ")), false);

  const stale = await host.handleHint(hintPath({ fen: START, depth: "10" }), { client: "tab", seq: 1 });
  assert.deepEqual(plain(stale), { ok: true, status: 200, body: '{"cancelled":true}' });
  assert.equal(worker.commands.filter((command) => command === "stop").length, 1);

  worker.emit("info depth 12 multipv 1 score cp 50 pv d2d4");
  assert.deepEqual(plain(host.status()), { ready: true, searching: true, queued: 1 });
  assert.equal(worker.commands.slice(stopIndex + 1).some((command) => command.startsWith("go ")), false);

  worker.emit("bestmove d2d4");
  assert.deepEqual(plain(host.status()), { ready: true, searching: true, queued: 0 });
  assert.deepEqual(worker.commands.slice(-3), [
    "setoption name MultiPV value 3",
    `position fen ${START}`,
    "go depth 8",
  ]);

  worker.emit("info depth 8 multipv 1 score cp 25 pv e2e4 e7e5");
  worker.emit("bestmove e2e4");
  const result = await second;
  assert.equal(result.ok, true);
  const payload = JSON.parse(result.body);
  assert.equal(payload.depth, 8);
  assert.equal(payload.best.san, "e4");
  assert.deepEqual(plain(host.status()), { ready: true, searching: false, queued: 0 });
  assert.equal(timers.count(), 0);
});

test("cancel(client) removes queued work and stops only that client's active search", async () => {
  const { host, workers, timers } = makeHost();
  host.start();
  const worker = workers[0];
  handshake(worker);

  const active = host.handleHint(hintPath({ fen: START, depth: "14" }), { client: "a", seq: 1 });
  const queuedSame = host.handleHint(hintPath({ fen: START, depth: "10" }), { client: "a", seq: 1 });
  const queuedOther = host.handleHint(hintPath({ fen: START, depth: "9" }), { client: "b", seq: 1 });
  assert.deepEqual(plain(host.status()), { ready: true, searching: true, queued: 2 });

  host.cancel("a");
  assert.deepEqual(plain(await active), { ok: true, status: 200, body: '{"cancelled":true}' });
  assert.deepEqual(plain(await queuedSame), { ok: true, status: 200, body: '{"cancelled":true}' });
  assert.equal(worker.commands.filter((command) => command === "go depth 14").length, 1);
  assert.equal(worker.commands.at(-1), "stop");
  assert.deepEqual(plain(host.status()), { ready: true, searching: true, queued: 1 });
  const stopIndex = worker.commands.lastIndexOf("stop");
  assert.equal(worker.commands.slice(stopIndex + 1).some((command) => command.startsWith("go ")), false);

  worker.emit("info depth 14 score cp 80 pv e2e4");
  worker.emit("bestmove e2e4");
  assert.deepEqual(worker.commands.slice(-3), [
    "setoption name MultiPV value 3",
    `position fen ${START}`,
    "go depth 9",
  ]);
  worker.emit("bestmove e2e4");
  const result = await queuedOther;
  assert.equal(result.ok, true);
  assert.equal(JSON.parse(result.body).depth, 9);
  assert.equal(JSON.parse(result.body).best.san, "e4");
  assert.deepEqual(plain(host.status()), { ready: true, searching: false, queued: 0 });
  assert.equal(timers.count(), 0);
});

test("a stopped search that never drains is replaced without dropping other queued work", async () => {
  const { host, workers, timers } = makeHost();
  host.start();
  const firstWorker = workers[0];
  handshake(firstWorker);

  const cancelled = host.handleHint(hintPath({ fen: START, depth: "12" }), { client: "a" });
  const waiting = host.handleHint(hintPath({ fen: START, depth: "7" }), { client: "b" });
  assert.deepEqual(plain(host.status()), { ready: true, searching: true, queued: 1 });

  host.cancel("a");
  assert.deepEqual(plain(await cancelled), { ok: true, status: 200, body: '{"cancelled":true}' });
  assert.equal(firstWorker.commands.at(-1), "stop");

  timers.advance(4_999);
  assert.equal(firstWorker.terminated, false);
  assert.equal(workers.length, 1);
  timers.advance(1);
  assert.equal(firstWorker.terminated, true);
  assert.equal(workers.length, 2);
  const secondWorker = workers[1];
  assert.equal(secondWorker.commands[0], "uci");
  assert.deepEqual(plain(host.status()), { ready: false, searching: false, queued: 1 });

  firstWorker.emit("bestmove e2e4");
  assert.equal(workers.length, 2);
  handshake(secondWorker);
  assert.deepEqual(secondWorker.commands.slice(-3), [
    "setoption name MultiPV value 3",
    `position fen ${START}`,
    "go depth 7",
  ]);
  secondWorker.emit("info depth 7 score cp 12 pv e2e4");
  secondWorker.emit("bestmove e2e4");
  const result = await waiting;
  assert.equal(result.ok, true);
  assert.equal(JSON.parse(result.body).best.san, "e4");
  assert.deepEqual(plain(host.status()), { ready: true, searching: false, queued: 0 });
  assert.equal(timers.count(), 0);
});

test("the waiting queue rejects new work once 32 requests are queued", async () => {
  const { host, workers } = makeHost();
  host.start();
  const worker = workers[0];
  handshake(worker);

  const active = host.handleHint(hintPath({ fen: START, depth: "6" }));
  const queued = [];
  for (let index = 0; index < 32; index++) {
    queued.push(host.handleHint(hintPath({ fen: START, depth: "7" })));
  }
  assert.deepEqual(plain(host.status()), { ready: true, searching: true, queued: 32 });
  const busy = await host.handleHint(hintPath({ fen: START, depth: "8" }));
  assert.deepEqual(plain(busy), {
    ok: false,
    status: 503,
    body: '{"error":"engine busy","busy":true}',
  });
  assert.deepEqual(plain(host.status()), { ready: true, searching: true, queued: 32 });

  host.quit();
  const settled = await Promise.all([active, ...queued]);
  for (const response of settled) {
    assert.deepEqual(plain(response), { ok: true, status: 200, body: '{"cancelled":true}' });
  }
  assert.equal(worker.terminated, true);
  assert.deepEqual(plain(host.status()), { ready: false, searching: false, queued: 0 });
});

test("worker errors fail active and queued work and recover on a fresh worker", async () => {
  const { host, workers } = makeHost();
  host.start();
  const firstWorker = workers[0];
  handshake(firstWorker);

  const active = host.handleHint(hintPath({ fen: START, depth: "12" }), { client: "a" });
  const queued = host.handleHint(hintPath({ fen: START, depth: "8" }), { client: "b" });
  firstWorker.error({ message: "private /tmp/stockfish exploded", filename: "secret" });

  const responses = await Promise.all([active, queued]);
  for (const response of responses) {
    assert.equal(response.ok, false);
    assert.equal(response.status, 503);
    assert.deepEqual(JSON.parse(response.body), { error: "engine failed" });
    assert.equal(response.body.includes("secret"), false);
  }
  assert.equal(firstWorker.terminated, true);
  assert.deepEqual(plain(host.status()), { ready: false, searching: false, queued: 0 });

  firstWorker.emit("bestmove e2e4");
  const next = host.handleHint(hintPath({ fen: START, depth: "10" }), { client: "c" });
  assert.equal(workers.length, 2);
  const secondWorker = workers[1];
  assert.equal(secondWorker.commands[0], "uci");
  handshake(secondWorker);
  assert.deepEqual(secondWorker.commands.slice(-3), [
    "setoption name MultiPV value 3",
    `position fen ${START}`,
    "go depth 10",
  ]);
  secondWorker.emit("info depth 10 multipv 1 score cp 15 pv e2e4");
  secondWorker.emit("bestmove e2e4");
  const result = await next;
  assert.equal(result.ok, true);
  assert.equal(JSON.parse(result.body).best.san, "e4");
  assert.deepEqual(plain(host.status()), { ready: true, searching: false, queued: 0 });
});

test("startup watchdog extends on uciok and fails pending work on timeout", async () => {
  const { host, workers, timers } = makeHost();
  host.start();
  const worker = workers[0];
  const pending = host.handleHint(hintPath({ fen: START, depth: "12" }), { client: "a" });
  assert.deepEqual(plain(host.status()), { ready: false, searching: false, queued: 1 });

  timers.advance(20_000);
  worker.emit("uciok");
  assert.deepEqual(worker.commands, [
    "uci",
    "setoption name Hash value 32",
    "isready",
  ]);
  timers.advance(20_000);
  assert.equal(worker.terminated, false);
  assert.deepEqual(plain(host.status()), { ready: false, searching: false, queued: 1 });
  timers.advance(10_000);
  assert.equal(worker.terminated, true);

  const failed = await pending;
  assert.equal(failed.ok, false);
  assert.equal(failed.status, 503);
  assert.deepEqual(JSON.parse(failed.body), { error: "engine startup timed out" });
  assert.deepEqual(plain(host.status()), { ready: false, searching: false, queued: 0 });
  assert.equal(timers.count(), 0);

  const next = host.handleHint(hintPath({ fen: START, depth: "8" }), { client: "b" });
  assert.equal(workers.length, 2);
  const secondWorker = workers[1];
  assert.equal(secondWorker.commands[0], "uci");
  handshake(secondWorker);
  secondWorker.emit("info depth 8 score cp 3 pv e2e4");
  secondWorker.emit("bestmove e2e4");
  assert.equal((await next).ok, true);
  assert.equal(timers.count(), 0);
});

test("search silence watchdog resets on info and recovers after timing out", async () => {
  const { host, workers, timers } = makeHost();
  host.start();
  const firstWorker = workers[0];
  handshake(firstWorker);
  const active = host.handleHint(hintPath({ fen: START, depth: "12" }), { client: "a" });
  assert.deepEqual(plain(host.status()), { ready: true, searching: true, queued: 0 });

  timers.advance(25_000);
  firstWorker.emit("info depth 1 score cp 5 pv e2e4");
  timers.advance(29_999);
  assert.equal(firstWorker.terminated, false);
  assert.deepEqual(plain(host.status()), { ready: true, searching: true, queued: 0 });
  timers.advance(1);
  assert.equal(firstWorker.terminated, true);

  const failed = await active;
  assert.equal(failed.ok, false);
  assert.equal(failed.status, 503);
  assert.deepEqual(JSON.parse(failed.body), { error: "engine search timed out" });
  assert.deepEqual(plain(host.status()), { ready: false, searching: false, queued: 0 });

  const next = host.handleHint(hintPath({ fen: START, depth: "8" }), { client: "b" });
  assert.equal(workers.length, 2);
  const secondWorker = workers[1];
  assert.equal(secondWorker.commands[0], "uci");
  handshake(secondWorker);
  secondWorker.emit("info depth 8 score cp 9 pv e2e4");
  secondWorker.emit("bestmove e2e4");
  assert.equal((await next).ok, true);
  assert.equal(timers.count(), 0);
});
