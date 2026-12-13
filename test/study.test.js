import assert from "node:assert/strict";
import test from "node:test";
import { Chess } from "chess.js";
import { studyPgn } from "../study.js";

function roundTrip(fen, log, result) {
  const original = new Chess(fen);
  for (const { san } of log) original.move(san);
  const pgn = studyPgn(fen, log);
  const imported = new Chess();
  imported.loadPgn(pgn, { strict: true });
  assert.equal(imported.fen(), original.fen());
  assert.deepEqual(imported.history(), original.history());
  assert.equal(imported.getHeaders().Result, result);
  assert.equal(pgn.trimEnd().split(/\s+/).at(-1), result);
  return { pgn, imported };
}

test("a study starting on Black's 37th move preserves its setup, alternatives and castling", () => {
  const fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 37";
  const log = ["e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4", "Nf6", "O-O"].map((san) => (
    { san, bestSan: san, quality: "best" }
  ));
  log[0] = { san: "e5", bestSan: "c5", quality: "good" };
  const { pgn, imported } = roundTrip(fen, log, "*");
  assert.equal(imported.getHeaders().FEN, fen);
  assert.equal(imported.getHeaders().SetUp, "1");
  assert.match(pgn, /37\.\.\. e5 \{Good\. Engine pick: c5\.\} 38\. Nf3/);
  assert.doesNotMatch(pgn, /}\d/);
  assert.equal(imported.getComment(), "Best.");
});

test("wrapping a long annotated move keeps the previous ungraded SAN separate", () => {
  const { pgn, imported } = roundTrip(undefined, [
    { san: "b4", quality: "inaccuracy", bestSan: "a3" },
    { san: "Nc6" },
    { san: "h4", quality: "inaccuracy", bestSan: "b5" },
    { san: "g5", quality: "inaccuracy", bestSan: "Rb8" },
  ], "*");
  assert.match(pgn, /Nc6\s+2\. h4/);
  assert.ok(pgn.split("\n\n")[1].split("\n").every((line) => line.length <= 79));
  assert.deepEqual(imported.getComments().map(({ comment }) => comment), [
    "Inaccuracy. Engine pick: a3.", "Inaccuracy. Engine pick: b5.", "Inaccuracy. Engine pick: Rb8.",
  ]);
});

test("pending moves stay ungraded and replacing a move drops the old comment", () => {
  const log = [{ san: "e4", quality: "best", bestSan: "e4" }, { san: "f6", quality: "mistake", bestSan: "e5" }];
  assert.match(roundTrip(undefined, log, "*").pgn, /f6 \{Mistake\. Engine pick: e5\.\}/);
  log.pop();
  log.push({ san: "c5", quality: null, bestSan: null });
  const { imported } = roundTrip(undefined, log, "*");
  assert.deepEqual(imported.getComments().map(({ comment }) => comment), ["Best."]);
  assert.equal(imported.getHeaders().FEN, undefined);
});

test("PGN results reflect both mating sides, underpromotion and repetition", () => {
  for (const [fen, moves, result] of [
    [undefined, ["f3", "e5", "g4", "Qh4#"], "0-1"],
    [undefined, ["e4", "e5", "Qh5", "Nc6", "Bc4", "Nf6", "Qxf7#"], "1-0"],
    ["4k3/P7/8/8/8/8/8/4K3 w - - 0 1", ["a8=N"], "1/2-1/2"],
    [undefined, ["Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "Nf6", "Ng1", "Ng8"], "1/2-1/2"],
  ]) {
    roundTrip(fen, moves.map((san) => ({ san })), result);
  }
});
