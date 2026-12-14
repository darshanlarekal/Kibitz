import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { Chess } from "chess.js";

const script = await readFile(new URL("../coach.js", import.meta.url), "utf8");

test("the no-install coach reuses only the current hint when an analysis board flips", { timeout: 2000 }, async () => {
  const chess = new Chess();
  const draws = [];
  let flipped = false;
  let panelSide;
  let worker;
  let searches = 0;
  const overlay = {
    config: { depth: 8, multiPv: 1 },
    position: () => ({ fen: chess.fen() }),
    orientation: () => flipped,
    refreshPanel() { panelSide = flipped ? "b" : "w"; },
    clear() {},
    draw(hint) { draws.push([hint.best.san, flipped]); },
  };
  const env = {
    Chess, Blob, URL, document: { body: {} }, __KIBA_ENGINE_SOURCE__: "stockfish", __kibitzOverlay: overlay,
    MutationObserver: class { observe() {} disconnect() {} }, setTimeout() {}, clearTimeout() {},
    Worker: class {
      constructor() { worker = this; }
      postMessage(line) { if (line.startsWith("go ")) searches++; }
      emit(data) { this.onmessage({ data }); }
      terminate() {}
    },
  };
  runInNewContext(script, env);
  const coach = env.__kibitzCoach;
  const first = coach.tick();
  worker.emit("readyok");
  worker.emit("info depth 8 score cp 30 pv e2e4");
  worker.emit("bestmove e2e4");
  await first;
  flipped = true;
  await coach.tick();
  await coach.tick();
  assert.equal(panelSide, "b");
  flipped = false;
  await coach.tick();
  assert.equal(panelSide, "w");
  assert.deepEqual(draws, [["e4", false], ["e4", true], ["e4", false]]);
  assert.equal(searches, 1);

  chess.move("e4");
  const second = coach.tick();
  flipped = true;
  await coach.tick();
  assert.equal(draws.length, 3, "no White arrow on Black's position during a search");
  worker.emit("info depth 8 score cp -30 pv e7e5");
  worker.emit("bestmove e7e5");
  await second;
  assert.deepEqual(draws.at(-1), ["e5", true]);
  overlay.config.paused = true;
  flipped = false;
  await coach.tick();
  assert.equal(draws.length, 4);
  assert.equal(panelSide, "w");
  assert.equal(searches, 2);
  coach.destroy();
});
