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
  worker.onmessage({ data: "readyok" });
  await env.__kibitzCoach.tick();
  assert.deepEqual(positions, []);
  const boardFen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b - - 0 1";
  position = { moves: ["e4", "--", "--"], boardFen };
  await env.__kibitzCoach.tick();
  assert.deepEqual(positions, [boardFen]);
  position = { moves: ["e4"], boardFen };
  await env.__kibitzCoach.tick();
  assert.equal(positions[1], new Chess().move("e4").after);
});
