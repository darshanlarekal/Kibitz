import assert from "node:assert/strict";
import test from "node:test";
import { Chess } from "chess.js";
import { Study, studyPgn } from "../study.js";

const load = (params) => Study.fromLink(new URLSearchParams(params));
const black = "r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 37";

test("a linked line can be reviewed, branched, exported and reset", () => {
  const { study, error } = load("moves=e4,e5,%20Nf3");
  assert.equal(error, null);
  assert.deepEqual(study.chess.history(), ["e4", "e5", "Nf3"]);
  assert.equal(study.chess.turn(), "b");
  assert.equal(study.current.number, 2);
  const end = study.chess.fen();
  study.seek(0);
  assert.equal(study.chess.fen(), new Chess().fen());
  study.seek(3);
  assert.equal(study.chess.fen(), end);
  study.seek(1);
  study.play("c5");
  const imported = new Chess();
  imported.loadPgn(studyPgn(undefined, study.log), { strict: true });
  assert.deepEqual(imported.history(), ["e4", "c5"]);
  study.reset();
  assert.equal(study.seek(1), false);
  assert.equal(study.chess.fen(), new Chess().fen());
});

test("link moves start at the supplied FEN, preserving side, move number and special moves", () => {
  assert.equal(load({ fen: black }).study.chess.fen(), black);
  const { study, error } = load({ fen: black, moves: "O-O,O-O-O" });
  assert.equal(error, null);
  assert.equal(study.current.number, 38);
  const pgn = studyPgn(study.chess.getHeaders().FEN, study.log);
  assert.match(pgn, /37\.\.\. O-O 38\. O-O-O/);
  study.seek(0);
  assert.equal(study.chess.fen(), black);
  const promotion = load("fen=4k3/P7/8/8/8/8/8/4K3+w+-+-+0+1&moves=a8%3DR%2B");
  assert.equal(promotion.study.current.san, "a8=R+");
  const ep = load({ fen: "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2", moves: "exd6" });
  assert.equal(ep.study.chess.get("d5"), undefined);
  assert.equal(ep.study.chess.get("d6").color, "w");
});

test("linked checkmate and repetition retain their history and result", () => {
  const mate = load("moves=f3,e5,g4,Qh4%23").study;
  assert.equal(mate.chess.isCheckmate(), true);
  assert.match(studyPgn(undefined, mate.log), /Qh4# 0-1/);
  const draw = load({ moves: "Nf3,Nf6,Ng1,Ng8,Nf3,Nf6,Ng1,Ng8" }).study;
  assert.equal(draw.chess.isThreefoldRepetition(), true);
  draw.seek(7);
  assert.equal(draw.chess.isGameOver(), false);
  draw.seek(8);
  assert.equal(draw.chess.isThreefoldRepetition(), true);
});

test("an invalid link cannot leave a playable prefix or a hidden continuation", () => {
  for (const moves of ["e4,d4", "e4,", "e4,,e5", "e4,--", "--?!", "e2e4", "f3,e5,g4,Qh4#,e4", "Nf3,Nf6,Ng1,Ng8,Nf3,Nf6,Ng1,Ng8,e4"]) {
    const { study, error } = load({ moves });
    assert.match(error, /Invalid move list/, moves);
    assert.equal(study.chess.fen(), new Chess().fen());
    assert.equal(study.seek(1), false);
  }
  const badLine = load({ fen: black, moves: "O-O,Qh5" });
  assert.match(badLine.error, /Invalid move list/);
  assert.equal(badLine.study.chess.fen(), black);
  assert.equal(badLine.study.seek(1), false);
  for (const fen of ["broken", "4k3/8/8/8/8/8/8/4K3 w K - 0 1"]) {
    const badStart = load({ fen, moves: "e4" });
    assert.match(badStart.error, /Invalid \?fen=/);
    assert.equal(badStart.study.chess.fen(), new Chess().fen());
    assert.equal(badStart.study.seek(1), false);
  }
});
