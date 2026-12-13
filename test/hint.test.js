import assert from "node:assert/strict";
import test from "node:test";
import { Chess } from "chess.js";
import { formatHint, hintPosition } from "../hint.js";

function replay(moves) {
  const board = new Chess();
  for (const move of moves) board.move(move);
  return board.fen();
}

function observedFen(fen) {
  const [placement, turn] = fen.split(" ");
  return `${placement} ${turn} - - 0 1`;
}

const input = (values) => new URLSearchParams(values);

test("verified history keeps castling rights at the shown ply, not at the latest ply", () => {
  const history = ["h3", "a6", "Rh2", "a5", "Rh1", "b6"];
  for (const [ply, castling] of [[6, "Qkq"], [2, "KQkq"]]) {
    const moves = history.slice(0, ply);
    const expected = replay(moves);
    assert.equal(hintPosition(input({ moves, boardFen: observedFen(expected) })).fen, expected);
    assert.equal(expected.split(" ")[2], castling);
  }
});

test("garbled or mismatched moves fall back to the observed board without inventing rights", () => {
  const boardFen = observedFen(replay(["e4"]));
  for (const moves of ["1. e4,2. d4", "d4", "e4,e5,Nf3"]) {
    assert.deepEqual(hintPosition(input({ moves, boardFen })), { fen: boardFen, turn: "b", terminal: null });
  }
  assert.throws(() => hintPosition(input({ moves: "1. e4,2. d4" })));
});

test("a null move invalidates the full history even when the final layout and turn match", () => {
  const boardFen = observedFen(replay(["e4"]));
  for (const pass of ["--", "--?!"]) {
    assert.throws(() => hintPosition(input({ moves: `e4,${pass}` })), /invalid position/);
    const moves = `e4,${pass},${pass}`;
    assert.equal(hintPosition(input({ moves, boardFen })).fen, boardFen);
    assert.equal(hintPosition(input({ moves, fen: boardFen })).fen, boardFen);
  }
});

test("a known FEN takes precedence over a replay with different castling rights", () => {
  const fen = observedFen(replay(["h3", "a6"]));
  assert.equal(hintPosition(input({ fen, moves: "h3,a6" })).fen, fen);
});

test("SAN replay detects threefold repetition; FEN alone cannot", () => {
  const cycle = ["Nf3", "Nf6", "Ng1", "Ng8"];
  const moves = [...cycle, ...cycle];
  const fen = replay(moves);
  assert.equal(hintPosition(input({ moves, boardFen: observedFen(fen) })).terminal, "draw");
  assert.equal(hintPosition(input({ moves, fen })).terminal, "draw");
  assert.equal(hintPosition(input({ fen })).terminal, null);
});

test("reject impossible boards without an engine and distinguish mate from draw", () => {
  assert.throws(() => hintPosition(input({ fen: "8/8/8/8/8/8/4k3/4K3 w - - 0 1" })), /invalid position/);
  assert.throws(() => hintPosition(input({ fen: "4k3/p7/pppppppp/8/8/8/8/4K3 w - - 0 1" })), /invalid position/);
  assert.throws(() => hintPosition(input({ fen: "4k3/8/8/8/8/8/4R3/4K3 w - - 0 1" })), /invalid position/);
  assert.throws(() => hintPosition(input({ fen: "4k3/8/8/8/8/Q7/PPPPPPPP/RNBQKBNR w - - 0 1" })), /invalid position/);
  const checked = "4k3/8/8/8/8/8/4R3/4K3 b - - 0 37";
  assert.deepEqual(hintPosition(input({ fen: checked })), { fen: checked, turn: "b", terminal: null });
  assert.equal(hintPosition(input({ moves: "f3,e5,g4,Qh4#" })).terminal, "checkmate");
});

test("a Maia 3 sample outside the sole ranked line still has a position evaluation", () => {
  for (const [fen, turn, top, sample, expected] of [
    [replay([]), "w", "e2e4", "d2d4", 80],
    [replay(["e4"]), "b", "e7e5", "d7d5", -80],
  ]) {
    const hint = formatHint(fen, turn, { uci: sample, lines: [{ rank: 1, cp: 80, pv: [top] }] }, 1, true);
    assert.equal(hint.best.uci, sample);
    assert.equal(hint.best.rank, 1);
    assert.equal(hint.best.whitePovCp, null);
    assert.equal(hint.eval.whitePovCp, expected);
  }
});

test("mate and its score are formatted in White's perspective", () => {
  const hint = formatHint(replay(["f3", "e5", "g4"]), "b", {
    uci: "d8h4",
    lines: [{ rank: 1, mate: 1, pv: ["d8h4"] }],
  }, 1, false);
  assert.equal(hint.best.san, "Qh4#");
  assert.equal(hint.eval.whitePovMate, -1);
  assert.equal(hint.eval.text, "-M1");
});
