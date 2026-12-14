import assert from "node:assert/strict";
import test from "node:test";
import { Chess } from "chess.js";
import { Study, studyPgn } from "../study.js";

test("review preserves annotations, but only exports the displayed line", () => {
  const chess = new Chess();
  const study = new Study(chess);
  for (const san of ["f3", "e5", "g4", "Qh4#"]) study.play(san);
  study.current.quality = "best";
  study.seek(2);
  assert.equal(chess.isGameOver(), false);
  assert.equal(study.current.san, "e5");
  const exported = new Chess();
  exported.loadPgn(studyPgn(undefined, study.log, study.ply), { strict: true });
  assert.deepEqual(exported.history(), ["f3", "e5"]);
  assert.equal(exported.getHeaders().Result, "*");
  assert.deepEqual(exported.getComments(), []);
  study.play({ from: "g2", to: "g4" });
  assert.equal(study.seek(4), true);
  assert.equal(chess.isCheckmate(), true);
  assert.equal(study.current.quality, "best");
  assert.match(studyPgn(undefined, study.log, study.ply), /Qh4# \{Best\.\} 0-1/);
});

test("only a different legal move replaces a continuation, and reset forgets it", () => {
  const chess = new Chess();
  const study = new Study(chess);
  for (const san of ["e4", "e5", "Nf3", "Nc6"]) study.play(san);
  study.seek(1);
  assert.throws(() => study.play("Qh5"), /Invalid move/);
  assert.equal(study.seek(4), true);
  assert.deepEqual(chess.history(), ["e4", "e5", "Nf3", "Nc6"]);
  study.seek(1);
  study.play("c5");
  assert.equal(study.seek(3), false);
  assert.deepEqual(chess.history(), ["e4", "c5"]);
  assert.deepEqual(study.log.map(({ san }) => san), ["e4", "c5"]);
  study.seek(0);
  assert.equal(study.seek(-1), false);
  study.reset();
  assert.equal(study.seek(1), false);
  assert.equal(study.current, undefined);
  assert.equal(chess.fen(), new Chess().fen());
});

test("seeking from an imported position restores castling, en passant, and promotion choices", () => {
  for (const [fen, sans] of [
    ["r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 37", ["O-O", "O-O-O"]],
    ["4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2", ["exd6", "Kd7"]],
    ["4k3/P7/8/8/8/8/8/4K3 w - - 0 1", ["a8=N"]],
  ]) {
    const chess = new Chess(fen);
    const study = new Study(chess);
    for (const san of sans) study.play(san);
    const end = chess.fen();
    study.seek(0);
    assert.equal(chess.fen(), fen);
    assert.equal(study.current, undefined);
    study.seek(sans.length);
    assert.equal(chess.fen(), end);
    assert.deepEqual(chess.history(), sans);
    const copy = new Chess();
    copy.loadPgn(studyPgn(chess.getHeaders().FEN, study.log, study.ply), { strict: true });
    assert.equal(copy.fen(), end);
    assert.equal(copy.getHeaders().FEN, fen);
    if (sans[0] === "a8=N") {
      study.seek(0);
      study.play("a8=R+");
      assert.equal(study.current.san, "a8=R+");
      assert.equal(chess.isGameOver(), false);
    }
  }
});

test("changing depth refreshes only the viewed verdict and never exports a stale alternative", () => {
  const study = new Study(new Chess());
  assert.equal(study.pendingAt(8), null);
  study.play("e4");
  Object.assign(study.pendingAt(8), { quality: "best", enginePick: true, bestSan: "e4" });
  study.play("f6");
  Object.assign(study.pendingAt(8), { quality: "mistake", bestSan: "e5", loss: 1.04 });
  assert.equal(study.pendingAt(8), null);
  assert.match(studyPgn(undefined, study.log), /f6 \{Mistake\. Engine pick: e5\.\}/);

  const pending = study.pendingAt(16);
  assert.equal(pending, study.current);
  assert.equal(pending.loss, null);
  assert.equal(pending.bestSan, null);
  assert.match(studyPgn(undefined, study.log), /e4 \{Best\.\} f6 \*/);
  assert.equal(study.pendingAt(16), pending, "a failed search can be retried");
  Object.assign(pending, { quality: "blunder", bestSan: "e6", loss: 2.5 });
  study.seek(1);
  assert.equal(study.pendingAt(16).enginePick, false);
  study.seek(2);
  assert.equal(study.pendingAt(16), null);
  assert.match(studyPgn(undefined, study.log), /e4 f6 \{Blunder\. Engine pick: e6\.\} \*/);
  study.pendingAt(12);
  assert.equal(study.pendingAt(8), pending);
  assert.match(studyPgn(undefined, study.log), /e4 f6 \*/);
});

test("jumping back and forward restores repetition without inventing a draw on a branch", () => {
  const chess = new Chess();
  const study = new Study(chess);
  const cycle = ["Nf3", "Nf6", "Ng1", "Ng8"];
  for (const san of [...cycle, ...cycle]) study.play(san);
  assert.equal(chess.isThreefoldRepetition(), true);
  study.seek(1);
  assert.equal(chess.isThreefoldRepetition(), false);
  study.seek(8);
  assert.equal(chess.isThreefoldRepetition(), true);
  study.seek(6);
  study.play("e4");
  assert.equal(chess.isGameOver(), false);
  assert.equal(study.seek(8), false);
});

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

test("zero-ply exports preserve the starting position and result without the continuation", () => {
  roundTrip(undefined, [], "*");
  roundTrip("7k/6Q1/6K1/8/8/8/8/8 b - - 0 30", [], "1-0");
  roundTrip("7k/8/6K1/8/8/8/8/8 b - - 0 30", [], "1/2-1/2");

  const fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 37";
  const study = new Study(new Chess(fen));
  study.play("e5");
  study.current.quality = "best";
  study.seek(0);
  const pgn = studyPgn(fen, study.log, study.ply);
  assert.match(pgn, /\n\n\*\n$/);
  const imported = new Chess();
  imported.loadPgn(pgn, { strict: true });
  assert.equal(imported.fen(), fen);
  assert.deepEqual(imported.history(), []);
  assert.deepEqual(imported.getComments(), []);
  study.seek(1);
  assert.equal(study.current.quality, "best");
});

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
