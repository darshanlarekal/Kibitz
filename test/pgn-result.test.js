import assert from "node:assert/strict";
import test from "node:test";
import { Chess } from "chess.js";
import { studyPgn } from "../study.js";
import { Journal } from "../training/progress.js";
import { parsePgn, reviewGame } from "../training/review.js";

function checkExport(study, expected, ply = study.log.length) {
  const pgn = studyPgn(study.log[0].before, study.log, ply);
  const game = new Chess();
  game.loadPgn(pgn, { strict: true });
  assert.equal(game.getHeaders().Result, expected);
  assert.equal(pgn.trimEnd().split(/\s+/).at(-1), expected);
  assert.deepEqual(game.history(), study.log.slice(0, ply).map(move => move.san));
}

test("PGN exports retain declared results even without a terminal position", () => {
  checkExport(parsePgn('[Result "1-0"]\n\n1. e4 e5 1-0'), "1-0");
  checkExport(parsePgn('[Result "0-1"]\n\n1. e4 e5'), "0-1");
  checkExport(parsePgn("1. d4 d5 1/2-1/2"), "1/2-1/2");
  checkExport(parsePgn("1. d4 d5 *"), "*");
  checkExport(parsePgn("1. f3 e5 2. g4 Qh4# *"), "0-1");
});

test("PGN results must agree with the marker and final position", () => {
  assert.throws(() => parsePgn('[Result "won"]\n\n1. e4'), /result/i);
  assert.throws(() => parsePgn('[Result "0-1"]\n\n1. e4 1-0'), /result/i);
  assert.throws(() => parsePgn("1. f3 e5 2. g4 Qh4# 1-0"), /final position/i);
  assert.throws(() => parsePgn("1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8 0-1"), /final position/i);
});

test("only the complete, unchanged imported line gets its result", () => {
  const study = parsePgn("1. e4 e5 1-0");
  study.seek(1);
  checkExport(study, "*", study.ply);
  checkExport(study, "1-0");
  study.play("e5");
  assert.throws(() => study.play("e6"));
  checkExport(study, "1-0");
  study.play("Nf3");
  checkExport(study, "*");
  checkExport(study, "*", 2);
  const branch = parsePgn("1. e4 e5 0-1");
  branch.seek(1);
  branch.play("c5");
  checkExport(branch, "*");
});

test("a saved report keeps only a valid result, not headers or comments", async () => {
  const study = parsePgn('[White "Do not save"]\n\n1. d4 {private} d5 1/2-1/2');
  const report = await reviewGame(study, {
    depth: 8,
    analyze: fen => ({ whiteCp: 0, bestUci: new Chess(fen).moves({ verbose: true })[0].lan }),
  });
  let data;
  const storage = { getItem: () => data, setItem: (_, value) => { data = value; } };
  new Journal(storage).save(report, "w");
  assert.doesNotMatch(data, /Do not save|private/);
  const read = () => ({ log: new Journal(storage).entries[0].report.items });
  checkExport(read(), "1/2-1/2");
  data = data.replace("1/2-1/2", "not a result");
  checkExport(read(), "*");
  const legacy = JSON.parse(data);
  delete legacy[0].report.items.at(-1).result;
  data = JSON.stringify(legacy);
  checkExport(read(), "*");
});
