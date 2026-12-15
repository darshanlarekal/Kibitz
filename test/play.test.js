import assert from "node:assert/strict";
import test from "node:test";
import { Chess } from "chess.js";
import { Study, studyPgn } from "../study.js";
import {
  PLAY_LEVELS,
  DEFAULT_LEVEL_ID,
  levelFor,
  engineColor,
  resultFor,
  resignResult,
  legalMoveForUci,
  takebackPly,
  markResult,
  resultHeading,
  gameOverDetail,
  evalLabel,
} from "../training/play.js";

test("play levels map to depths, default to Club and clamp numeric values", () => {
  assert.deepEqual(
    PLAY_LEVELS.map(({ id, label, depth }) => [id, label, depth]),
    [["gentle", "Gentle", 4], ["club", "Club", 8], ["sharp", "Sharp", 12], ["master", "Master", 16]],
  );
  assert.equal(DEFAULT_LEVEL_ID, "club");
  assert.equal(levelFor().id, "club");
  assert.equal(levelFor("unknown").id, "club");
  assert.equal(levelFor(null).id, "club");
  assert.equal(levelFor("club").depth, 8);
  assert.equal(levelFor(" SHARP ").depth, 12);
  assert.equal(levelFor(-10).id, "gentle");
  assert.equal(levelFor(1).id, "gentle");
  assert.equal(levelFor("4").id, "gentle");
  assert.equal(levelFor(7).id, "club");
  assert.equal(levelFor(15).id, "master");
  assert.equal(levelFor(99).id, "master");
  assert.equal(levelFor("999").id, "master");
});

test("engine side and resignation results flip the player color", () => {
  assert.equal(engineColor("w"), "b");
  assert.equal(engineColor("b"), "w");
  assert.throws(() => engineColor("x"), TypeError);
  assert.equal(resignResult("w"), "0-1");
  assert.equal(resignResult("b"), "1-0");
  assert.throws(() => resignResult("x"), TypeError);
});

test("resultFor reports checkmate for either side and every draw", () => {
  const whiteMate = new Chess();
  for (const san of ["e4", "e5", "Qh5", "Nc6", "Bc4", "Nf6", "Qxf7#"]) whiteMate.move(san);
  assert.equal(resultFor(whiteMate), "1-0");

  const blackMate = new Chess();
  for (const san of ["f3", "e5", "g4", "Qh4#"]) blackMate.move(san);
  assert.equal(resultFor(blackMate), "0-1");

  const stalemate = new Chess("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1");
  assert.equal(stalemate.isStalemate(), true);
  assert.equal(resultFor(stalemate), "1/2-1/2");

  const insufficient = new Chess("4k3/8/8/8/8/8/8/4K3 w - - 0 1");
  assert.equal(resultFor(insufficient), "1/2-1/2");

  const repetition = new Chess();
  for (const san of ["Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "Nf6", "Ng1", "Ng8"]) repetition.move(san);
  assert.equal(repetition.isThreefoldRepetition(), true);
  assert.equal(resultFor(repetition), "1/2-1/2");

  assert.equal(resultFor(new Chess()), null);
});

test("legalMoveForUci converts legal UCI to SAN without mutating the board", () => {
  const chess = new Chess();
  const before = chess.fen();
  const move = legalMoveForUci(chess, "e2e4");
  assert.equal(move.from, "e2");
  assert.equal(move.to, "e4");
  assert.equal(move.promotion, undefined);
  assert.equal(move.san, "e4");
  assert.equal(chess.fen(), before);
  assert.equal(legalMoveForUci(chess, "G1F3")?.san, "Nf3");
  assert.equal(legalMoveForUci(chess, "e2e5"), null);
  assert.equal(legalMoveForUci(chess, "e3e4"), null);
  assert.equal(legalMoveForUci(chess, "e2e"), null);
  assert.equal(legalMoveForUci(chess, ""), null);
  assert.equal(legalMoveForUci(chess, null), null);
  assert.equal(legalMoveForUci(chess, "e7e8k"), null);
});

test("legalMoveForUci handles castling, en passant and promotions", () => {
  const castle = new Chess("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1");
  assert.equal(legalMoveForUci(castle, "e1g1")?.san, "O-O");
  assert.equal(legalMoveForUci(castle, "e1c1")?.san, "O-O-O");

  const enPassant = new Chess("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2");
  assert.equal(legalMoveForUci(enPassant, "e5d6")?.san, "exd6");

  const promotion = new Chess("4k3/P7/8/8/8/8/8/4K3 w - - 0 1");
  assert.deepEqual(legalMoveForUci(promotion, "a7a8q"), { from: "a7", to: "a8", promotion: "q", san: "a8=Q+" });
  assert.deepEqual(legalMoveForUci(promotion, "a7a8n"), { from: "a7", to: "a8", promotion: "n", san: "a8=N" });
  assert.equal(legalMoveForUci(promotion, "a7a8"), null);
  assert.equal(legalMoveForUci(promotion, "a7a8k"), null);
});

test("takebackPly targets the ply before the player's last move", () => {
  const log = [
    { color: "w", san: "e4" },
    { color: "b", san: "e5" },
    { color: "w", san: "Nf3" },
    { color: "b", san: "Nc6" },
  ];
  assert.equal(takebackPly([], "w"), null);
  assert.equal(takebackPly([{ color: "w" }], "b"), null);
  assert.equal(takebackPly([{ color: "w" }], "w"), 0);
  assert.equal(takebackPly(log.slice(0, 3), "w"), 2);
  assert.equal(takebackPly(log, "w"), 2);
  assert.equal(takebackPly([{ color: "w" }], "b"), null);
  assert.equal(takebackPly(log.slice(0, 2), "b"), 1);
  assert.equal(takebackPly(log, "b"), 3);
  assert.equal(takebackPly([...log, { color: "w" }, { color: "b" }], "w"), 4);
  assert.equal(takebackPly(log, "x"), null);
});

test("markResult records a PGN result on the last move and skips empty studies", () => {
  const empty = new Study(new Chess());
  assert.equal(markResult(empty, "1-0"), false);
  assert.match(studyPgn(undefined, empty.log), /\[Result "\*"\]/);

  const study = new Study(new Chess());
  study.play("e4");
  study.play("e5");
  assert.equal(markResult(study, "1-0"), true);
  assert.equal(study.log.at(-1).result, "1-0");
  const pgn = studyPgn(undefined, study.log);
  assert.match(pgn, /\[Result "1-0"\]/);
  assert.equal(pgn.trimEnd().split(/\s+/).at(-1), "1-0");
  const imported = new Chess();
  imported.loadPgn(pgn, { strict: true });
  assert.equal(imported.getHeaders().Result, "1-0");
  assert.equal(imported.getComments().length, 0);

  assert.equal(markResult(study, "bogus"), false);
  assert.equal(markResult(study, "*"), false);
  assert.equal(study.log.at(-1).result, "1-0");
  assert.equal(markResult(study, null), false);
  assert.equal("result" in study.log.at(-1), false);
});

test("result headings, details and eval labels match the player's perspective", () => {
  assert.equal(resultHeading("1-0", "w"), "You win");
  assert.equal(resultHeading("1-0", "b"), "Stockfish wins");
  assert.equal(resultHeading("0-1", "b"), "You win");
  assert.equal(resultHeading("0-1", "w"), "Stockfish wins");
  assert.equal(resultHeading("1/2-1/2", "w"), "Draw");
  assert.equal(resultHeading(null, "w"), "");

  const mate = new Chess();
  for (const san of ["f3", "e5", "g4", "Qh4#"]) mate.move(san);
  assert.equal(gameOverDetail(mate), "Checkmate");
  const stalemate = new Chess("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1");
  assert.equal(gameOverDetail(stalemate), "Stalemate");
  assert.equal(gameOverDetail(new Chess()), "");

  assert.equal(evalLabel({ whiteCp: 40 }), "+0.4");
  assert.equal(evalLabel({ whiteCp: -120 }), "−1.2");
  assert.equal(evalLabel({ whiteMate: 3 }), "M3");
  assert.equal(evalLabel({ whiteMate: -2 }), "-M2");
  assert.equal(evalLabel(null), "·");
});
