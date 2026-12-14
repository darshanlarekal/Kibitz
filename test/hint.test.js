import assert from "node:assert/strict";
import test from "node:test";
import { Chess } from "chess.js";
import { formatHint, hintPosition, playableFen } from "../hint.js";

function replay(moves) {
  const board = new Chess();
  for (const move of moves) board.move(move);
  return board.fen();
}

function observedFen(fen, enPassant = "-") {
  const [placement, turn] = fen.split(" ");
  return `${placement} ${turn} - ${enPassant} 0 1`;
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

test("castling rights need their king and matching rook on the home squares", () => {
  const cases = [
    ["4k3/8/8/8/8/8/8/4K2R w K - 0 1", true],
    ["r3k3/8/8/8/8/8/8/4K3 w K - 0 1", false],
    ["r3k3/8/8/8/8/8/8/3K3R w K - 0 1", false],
    ["4k3/8/8/8/8/8/8/R3K3 w K - 0 1", false],
    ["4k3/8/8/8/8/8/8/4K2r w K - 0 1", false],
    ["4k3/8/8/8/8/8/8/4K2N w K - 0 1", false],
    ["4k3/8/8/8/8/8/8/R3K3 w Q - 0 1", true],
    ["4k3/8/8/8/8/8/8/4K2R w Q - 0 1", false],
    ["r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", true],
    ["r3k2r/8/8/8/8/8/8/R3K2R b kq - 0 1", true],
    ["4k3/8/8/8/8/8/8/R3K2R b k - 0 1", false],
    ["4k3/8/8/8/8/8/8/R3K2R b q - 0 1", false],
    ["rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", true],
    ["4kr2/8/8/8/8/8/8/4K2R w K - 0 1", true],
  ];
  for (const [fen, valid] of cases) {
    assert.equal(playableFen(fen), valid, fen);
    if (valid) assert.equal(hintPosition(input({ fen })).fen, fen);
    else assert.throws(() => hintPosition(input({ fen })), /invalid position/, fen);
  }
});

test("en passant needs the moved pawn, an empty target and an empty origin", () => {
  const cases = [
    ["4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 3", true],
    ["4k3/8/8/4P3/8/8/8/4K3 w - d6 0 2", false],
    ["4k3/8/8/3P4/8/8/8/4K3 w - d6 0 2", false],
    ["4k3/8/3p4/3pP3/8/8/8/4K3 w - d6 0 2", false],
    ["4k3/3p4/8/3pP3/8/8/8/4K3 w - d6 0 2", false],
    ["4k3/8/8/8/3pP3/8/8/4K3 b - e3 0 2", true],
    ["4k3/8/8/8/8/8/4P3/4K3 b - e3 0 2", false],
    ["4k3/8/8/8/4P3/8/8/4K3 b - e6 0 2", false],
  ];
  for (const [fen, valid] of cases) {
    assert.equal(playableFen(fen), valid, fen);
    if (valid) assert.equal(hintPosition(input({ fen })).fen, fen);
    else assert.throws(() => hintPosition(input({ fen })), /invalid position/, fen);
  }
  // No adjacent capturer, or a pinned capturer: a valid double push still yields no legal capture.
  for (const placement of ["4k3/8/8/3p4/8/8/P7/4K3", "k3r3/8/8/3pP3/8/8/8/4K3"]) {
    const result = hintPosition(input({ fen: `${placement} w - d6 0 2` }));
    assert.equal(result.fen, `${placement} w - - 0 2`);
  }
});

test("short FENs, matching board reads and SAN replays keep legal special moves", () => {
  assert.equal(playableFen("4k3/8/8/8/8/8/8/4K3 w - -"), true);
  assert.equal(
    hintPosition(input({ fen: "4k3/8/8/8/8/8/8/4K3 w - -" })).fen,
    "4k3/8/8/8/8/8/8/4K3 w - - 0 1"
  );

  const moves = ["e4", "a6", "e5", "d5"];
  const expected = replay(moves);
  assert.match(expected, / d6 /);
  const observed = observedFen(expected, "d6");
  assert.equal(hintPosition(input({ moves, boardFen: observed })).fen, expected);
  assert.throws(
    () => hintPosition(input({ moves, boardFen: observedFen(expected, "e6") })),
    /invalid position/
  );

  const enPassant = [...moves, "exd6"];
  assert.equal(hintPosition(input({ moves: enPassant })).fen, replay(enPassant));
  const castling = ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "O-O"];
  assert.equal(hintPosition(input({ moves: castling })).fen, replay(castling));
});

test("a Maia 3 sample outside the sole ranked line still has a position evaluation", () => {
  for (const [fen, turn, top, sample, expected] of [
    [replay([]), "w", "e2e4", "d2d4", 80],
    [replay(["e4"]), "b", "e7e5", "d7d5", -80],
  ]) {
    const hint = formatHint(fen, turn, { uci: sample, lines: [{ rank: 1, cp: 80, pv: [top] }] }, 1, true);
    assert.equal(hint.best.uci, sample);
    assert.equal(hint.variation, turn === "w" ? "d4" : "d5");
    assert.equal(hint.best.rank, 1);
    assert.equal(hint.best.whitePovCp, null);
    assert.equal(hint.eval.whitePovCp, expected);
  }
});

test("the displayed move owns its SAN continuation, not the other MultiPV candidates", () => {
  const lines = [
    { rank: 1, cp: 40, pv: ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6", "b5a4", "g8f6", "e1g1"] },
    { rank: 2, cp: 30, pv: ["d2d4", "g8f6", "c2c4", "0000", "e7e6"] },
  ];
  const top = formatHint(replay([]), "w", { uci: "e2e4", lines }, 2, false);
  assert.equal(top.variation, "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O");
  assert.equal(top.lines[1].san, "d4");
  const sampled = formatHint(replay([]), "w", { uci: "d2d4", lines }, 2, true);
  assert.equal(sampled.variation, "d4 Nf6 c4");
  assert.equal(sampled.eval.text, "+0.4");
  const changed = formatHint(replay([]), "w", { uci: "c2c4", lines }, 2, false);
  assert.equal(changed.variation, "c4");
  assert.equal(changed.best.san, "c4");
});

test("extra pieces compete for missing pawns of the same color", () => {
  for (const fen of [
    "4k3/8/8/8/8/8/PPPPPPPP/2QQK3 w - - 0 1",
    "2qqk3/pppppppp/8/8/8/8/8/4K3 b - - 0 1",
    "4k3/8/8/8/8/8/PPPPPPPP/NNN1K3 w - - 0 1",
    "4k3/8/8/8/8/8/1PPPPPPP/QQRRR2K w - - 0 1",
    "6rk/6pp/8/8/8/8/QQQQQQQQ/QQ2K3 w - - 0 65",
  ]) {
    assert.throws(() => hintPosition(input({ fen })), /invalid position/, fen);
    assert.throws(() => hintPosition(input({ boardFen: fen, moves: "e4" })), /invalid position/, fen);
  }
  for (const fen of [
    "4k3/8/8/8/8/8/2PPPPPP/QQRRR2K w - - 0 1",
    "6rk/6pp/8/8/8/8/QQQQQQQQ/Q3K3 w - - 0 65",
  ]) {
    assert.equal(hintPosition(input({ fen })).fen, fen);
  }
});

test("only one original bishop can occupy each square color, including across ranks", () => {
  for (const fen of [
    "4k3/8/8/8/8/8/PPPPPPPP/B1B1K3 w - - 0 1",
    "b3k3/pppppppp/8/3b4/8/8/8/4K3 b - - 0 1",
  ]) {
    assert.throws(() => hintPosition(input({ fen })), /invalid position/, fen);
  }
  for (const fen of [
    "4k3/8/8/8/8/8/PPPPPPPP/B2BK3 w - - 0 1",
    "4k3/8/8/8/8/8/1PPPPPPP/B1B1K3 w - - 0 1",
    "b3k3/pppppppp/8/2b5/8/8/8/4K3 b - - 0 1",
  ]) {
    assert.equal(hintPosition(input({ fen })).fen, fen);
  }
});

test("copyable variations preserve promotion, check and mate, and reject an illegal first move", () => {
  const promotion = formatHint("4k3/P7/8/8/8/8/8/4K3 w - - 0 1", "w",
    { lines: [{ rank: 1, pv: ["a7a8r", "e8e7"] }] }, 1, false);
  assert.equal(promotion.variation, "a8=R+ Ke7");
  const capture = formatHint(replay(["e4", "a6", "e5"]), "b",
    { lines: [{ rank: 1, pv: ["d7d5", "e5d6", "e7d6"] }] }, 1, false);
  assert.equal(capture.variation, "d5 exd6 exd6");
  const invalid = formatHint(replay([]), "w", { lines: [{ rank: 1, pv: ["e2e5", "e7e6"] }] }, 1, false);
  assert.equal(invalid.variation, null);
});

test("mate and its score are formatted in White's perspective", () => {
  const hint = formatHint(replay(["f3", "e5", "g4"]), "b", {
    uci: "d8h4",
    lines: [{ rank: 1, mate: 1, pv: ["d8h4"] }],
  }, 1, false);
  assert.equal(hint.best.san, "Qh4#");
  assert.equal(hint.variation, "Qh4#");
  assert.equal(hint.eval.whitePovMate, -1);
  assert.equal(hint.eval.text, "-M1");
});
