import assert from "node:assert/strict";
import test from "node:test";
import { Chess } from "chess.js";
import { Puzzle, puzzleQueue } from "../training/puzzles.js";

const START = new Chess().fen();
const BLACK_AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";

function makeItem({
  before = START,
  color,
  ply = 1,
  san,
  bestSan,
  pv,
  quality = "blunder",
  missed = false,
  enginePick = false,
  loss = 2,
  bestUci,
  ...extra
} = {}) {
  const board = new Chess(before);
  const played = board.move(san);
  const bestBoard = new Chess(before);
  const best = bestBoard.move(bestSan);
  return {
    before,
    color: color ?? played.color,
    ply,
    depth: 16,
    quality,
    enginePick,
    loss,
    bestSan: best.san,
    bestUci: bestUci ?? best.lan,
    pv,
    playedPv: [],
    beforeEval: 50,
    afterEval: 20,
    accuracy: 20,
    missed,
    number: Number(played.before.split(" ")[5]),
    from: played.from,
    to: played.to,
    promotion: played.promotion,
    lan: played.lan,
    san: played.san,
    ...extra,
  };
}

test("puzzleQueue selects verified alternatives for the chosen color and orders by study priority", () => {
  const blunder = makeItem({ ply: 1, san: "f3", bestSan: "e4", pv: ["e4", "e5"], loss: 5 });
  const mistake = makeItem({ ply: 2, san: "a3", bestSan: "d4", pv: ["d4", "d5"], quality: "mistake", loss: 1 });
  const missed = makeItem({
    ply: 3,
    san: "h3",
    bestSan: "Nf3",
    pv: ["Nf3", "Nf6"],
    quality: "inaccuracy",
    missed: true,
    loss: 0.5,
  });
  const solved = makeItem({ ply: 4, san: "b3", bestSan: "c4", pv: ["c4", "c5"], loss: 8 });
  const revealed = makeItem({ ply: 5, san: "a4", bestSan: "g3", pv: ["g3", "g6"], quality: "mistake", loss: 2 });
  const blackMissed = makeItem({
    before: BLACK_AFTER_E4,
    color: "b",
    ply: 1,
    san: "h6",
    bestSan: "e5",
    pv: ["e5", "Nf3"],
    quality: "inaccuracy",
    missed: true,
    loss: 0.2,
  });
  const inaccuracy = makeItem({ ply: 6, san: "c3", bestSan: "Nc3", pv: ["Nc3", "Nc6"], quality: "inaccuracy" });
  const enginePick = makeItem({ ply: 7, san: "f3", bestSan: "e4", pv: ["e4", "e5"], enginePick: true });
  const sameAsPlayed = makeItem({ ply: 8, san: "e4", bestSan: "e4", pv: ["e4"] });
  const wrongUci = makeItem({ ply: 9, san: "g3", bestSan: "d4", pv: ["d4", "d5"], bestUci: "c2c4" });
  const wrongPvStart = makeItem({ ply: 10, san: "b4", bestSan: "d4", pv: ["c4", "c5"] });
  const illegalPv = makeItem({ ply: 11, san: "a3", bestSan: "d4", pv: ["d4", "e9"] });
  const illegalBest = {
    ...makeItem({ ply: 12, san: "f3", bestSan: "e4", pv: ["e4"] }),
    bestSan: "Ke9",
    bestUci: "e1e9",
    pv: ["Ke9"],
  };
  const illegalPlayed = {
    ...makeItem({ ply: 13, san: "f3", bestSan: "c4", pv: ["c4", "c5"] }),
    san: "Ke9",
    lan: "e1e9",
  };
  const missingPv = { ...makeItem({ ply: 14, san: "d3", bestSan: "e4", pv: ["e4"] }), pv: [] };
  const otherColor = makeItem({
    before: BLACK_AFTER_E4,
    color: "b",
    ply: 15,
    san: "h6",
    bestSan: "e5",
    pv: ["e5"],
  });

  const entries = [
    {
      id: "game-white",
      date: 2,
      color: "w",
      opening: "Test",
      report: {
        items: [
          blunder,
          blunder,
          mistake,
          missed,
          solved,
          revealed,
          inaccuracy,
          enginePick,
          sameAsPlayed,
          wrongUci,
          wrongPvStart,
          illegalPv,
          illegalBest,
          illegalPlayed,
          missingPv,
          otherColor,
        ],
      },
      practice: { 2: "tried", 4: "solved", 5: "revealed", 8: "ignored" },
    },
    {
      id: "game-black",
      date: 1,
      color: "b",
      opening: "Test",
      report: { items: [blackMissed] },
      practice: {},
    },
  ];
  const before = structuredClone(entries);
  const queue = puzzleQueue(entries);
  assert.deepEqual(entries, before, "archive data is left untouched");
  assert.deepEqual(queue.map(({ id, item, status }) => [id, item.ply, status]), [
    ["game-white", 1, null],
    ["game-white", 2, "tried"],
    ["game-white", 3, null],
    ["game-black", 1, null],
    ["game-white", 5, "revealed"],
    ["game-white", 4, "solved"],
  ]);
  assert.equal(queue[0].item, blunder);
  assert.throws(() => puzzleQueue({}), /array/i);
});

test("puzzleQueue verifies the played alternative and drops duplicate puzzle positions", () => {
  const item = makeItem({ ply: 1, san: "f3", bestSan: "e4", pv: ["e4", "e5"] });
  const badPlayed = { ...item, ply: 2, san: "Ke9", lan: "e1e9" };
  const wrongColor = { ...item, ply: 3, color: "b" };
  const entries = [
    {
      id: "a",
      color: "w",
      report: { items: [{ ...item, ply: 4 }, item, badPlayed, wrongColor] },
      practice: { 1: "solved", 4: "solved" },
    },
    {
      id: "b",
      color: "w",
      report: { items: [item] },
      practice: {},
    },
  ];
  const queue = puzzleQueue(entries);
  assert.equal(queue.length, 1);
  assert.deepEqual([queue[0].id, queue[0].item.ply, queue[0].status], ["b", 1, null]);
  assert.equal(queue[0].item, item);
});

test("Puzzle solves a white line and auto-plays opponent replies", () => {
  const item = makeItem({
    ply: 1,
    san: "f3",
    bestSan: "e4",
    pv: ["e4", "e5", "Nf3", "Nc6", "Bc4"],
    quality: "blunder",
    loss: 2,
  });
  const puzzle = new Puzzle(item);
  assert.equal(puzzle.chess.fen(), START);
  assert.equal(puzzle.chess.turn(), "w");
  assert.deepEqual(puzzle.solution, ["e4", "e5", "Nf3", "Nc6", "Bc4"]);
  assert.equal(puzzle.index, 0);
  assert.equal(puzzle.done, false);
  assert.equal(puzzle.revealed, false);

  assert.deepEqual(puzzle.play("e4"), { correct: true, reply: "e5", done: false });
  assert.equal(puzzle.index, 2);
  assert.equal(puzzle.chess.turn(), "w");
  assert.deepEqual(puzzle.chess.history(), ["e4", "e5"]);

  assert.deepEqual(puzzle.play({ from: "g1", to: "f3" }), { correct: true, reply: "Nc6", done: false });
  assert.equal(puzzle.index, 4);
  assert.deepEqual(puzzle.play("Bc4"), { correct: true, reply: null, done: true });
  assert.equal(puzzle.index, 5);
  assert.equal(puzzle.done, true);
  assert.equal(puzzle.revealed, false);
  assert.deepEqual(puzzle.chess.history(), ["e4", "e5", "Nf3", "Nc6", "Bc4"]);

  const finalFen = puzzle.chess.fen();
  assert.deepEqual(puzzle.play("d4"), { correct: false, reply: null, done: true });
  assert.equal(puzzle.chess.fen(), finalFen);
});

test("Puzzle handles a black line and ends on the player's last turn", () => {
  const item = makeItem({
    before: BLACK_AFTER_E4,
    color: "b",
    ply: 2,
    san: "f6",
    bestSan: "e5",
    pv: ["e5", "Nf3", "Nc6", "Bc4", "Bc5", "d3"],
    quality: "mistake",
  });
  const puzzle = new Puzzle(item);
  assert.equal(puzzle.chess.turn(), "b");
  assert.deepEqual(puzzle.solution, ["e5", "Nf3", "Nc6", "Bc4", "Bc5"]);
  assert.deepEqual(puzzle.play("e5"), { correct: true, reply: "Nf3", done: false });
  assert.deepEqual(puzzle.play("Nc6"), { correct: true, reply: "Bc4", done: false });
  assert.deepEqual(puzzle.play("Bc5"), { correct: true, reply: null, done: true });
  assert.equal(puzzle.chess.turn(), "w");

  const oneMove = new Puzzle(makeItem({
    before: BLACK_AFTER_E4,
    color: "b",
    san: "f6",
    bestSan: "e5",
    pv: ["e5", "Nf3"],
  }));
  assert.deepEqual(oneMove.solution, ["e5"]);
  assert.deepEqual(oneMove.play("e5"), { correct: true, reply: null, done: true });
});

test("wrong legal and illegal attempts leave the position and progress unchanged", () => {
  const puzzle = new Puzzle(makeItem({
    san: "f3",
    bestSan: "e4",
    pv: ["e4", "e5", "Nf3"],
  }));
  const initial = puzzle.chess.fen();
  const attempts = [
    "d4",
    "e5",
    "Qh5",
    "e9",
    "e2e5",
    "",
    "  ",
    "--",
    { from: "e2", to: "e5" },
    { from: "e7", to: "e5" },
    { from: "a2", to: "a3" },
    { from: "g1" },
    null,
    42,
  ];
  for (const attempt of attempts) {
    assert.deepEqual(puzzle.play(attempt), { correct: false, reply: null, done: false }, `attempt ${JSON.stringify(attempt)}`);
    assert.equal(puzzle.chess.fen(), initial);
    assert.equal(puzzle.index, 0);
    assert.equal(puzzle.done, false);
  }

  puzzle.play("e4");
  const afterFirst = puzzle.chess.fen();
  assert.deepEqual(puzzle.play("Nc3"), { correct: false, reply: null, done: false });
  assert.equal(puzzle.chess.fen(), afterFirst);
  assert.equal(puzzle.index, 2);
});

test("Puzzle accepts castling and en passant through SAN and coordinates", () => {
  const castlingItem = makeItem({
    before: "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1",
    san: "Kd1",
    bestSan: "O-O",
    pv: ["O-O", "O-O-O", "Rae1"],
    quality: "blunder",
  });
  const castling = new Puzzle(castlingItem);
  assert.deepEqual(castling.solution, ["O-O", "O-O-O", "Rae1"]);
  assert.deepEqual(castling.play({ from: "e1", to: "g1" }), { correct: true, reply: "O-O-O", done: false });
  assert.equal(castling.chess.get("g1").type, "k");
  assert.equal(castling.chess.get("f1").type, "r");
  assert.deepEqual(castling.play("Rae1"), { correct: true, reply: null, done: true });
  castling.reset();
  assert.deepEqual(castling.play("O-O"), { correct: true, reply: "O-O-O", done: false });

  const enPassantItem = makeItem({
    before: "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2",
    san: "Kf1",
    bestSan: "exd6",
    pv: ["exd6", "Kd7", "Kf2"],
    quality: "mistake",
  });
  const enPassant = new Puzzle(enPassantItem);
  assert.deepEqual(enPassant.solution, ["exd6", "Kd7", "Kf2"]);
  assert.deepEqual(enPassant.play({ from: "e5", to: "d6" }), { correct: true, reply: "Kd7", done: false });
  assert.equal(enPassant.chess.get("d5"), undefined);
  assert.equal(enPassant.chess.get("d6").color, "w");
  assert.deepEqual(enPassant.play("Kf2"), { correct: true, reply: null, done: true });
});

test("Puzzle distinguishes underpromotions and accepts SAN or coordinate moves", () => {
  const item = makeItem({
    before: "4k3/P7/8/8/8/8/8/4K3 w - - 0 1",
    san: "Kf1",
    bestSan: "a8=N",
    pv: ["a8=N", "Kd7", "Nb6+"],
    quality: "mistake",
  });
  const puzzle = new Puzzle(item);
  assert.deepEqual(puzzle.solution, ["a8=N", "Kd7", "Nb6+"]);
  const initial = puzzle.chess.fen();
  for (const promotion of ["q", "r", "b"]) {
    assert.deepEqual(
      puzzle.play({ from: "a7", to: "a8", promotion }),
      { correct: false, reply: null, done: false },
    );
    assert.equal(puzzle.chess.fen(), initial);
  }
  assert.deepEqual(puzzle.play("a8=Q+"), { correct: false, reply: null, done: false });
  assert.deepEqual(puzzle.play({ from: "a7", to: "a8" }), { correct: false, reply: null, done: false });
  assert.deepEqual(puzzle.play({ from: "a7", to: "a8", promotion: "n" }), {
    correct: true,
    reply: "Kd7",
    done: false,
  });
  assert.equal(puzzle.chess.get("a8").type, "n");
  assert.deepEqual(puzzle.play("Nb6+"), { correct: true, reply: null, done: true });

  puzzle.reset();
  assert.deepEqual(puzzle.play("a8=N"), { correct: true, reply: "Kd7", done: false });
  assert.deepEqual(puzzle.play("Nb6"), { correct: true, reply: null, done: true });
});

test("Puzzle accepts equivalent mating notation and an alternate checkmate", () => {
  const before = "7k/5K2/8/8/8/8/8/2Q5 w - - 0 1";
  const item = makeItem({
    before,
    san: "Qa3",
    bestSan: "Qh6#",
    pv: ["Qh6#"],
    quality: "blunder",
    loss: null,
  });

  const notation = new Puzzle(item);
  assert.deepEqual(notation.solution, ["Qh6#"]);
  const initial = notation.chess.fen();
  assert.deepEqual(notation.play("Qa3"), { correct: false, reply: null, done: false });
  assert.equal(notation.chess.fen(), initial);
  assert.deepEqual(notation.play("Qh6"), { correct: true, reply: null, done: true });
  assert.equal(notation.chess.isCheckmate(), true);
  assert.equal(notation.index, 1);

  const alternate = new Puzzle(item);
  assert.deepEqual(alternate.play("Qh1#"), { correct: true, reply: null, done: true });
  assert.equal(alternate.chess.isCheckmate(), true);
  assert.equal(alternate.chess.get("h1").type, "q");
  assert.equal(alternate.index, 1);
  assert.equal(alternate.revealed, false);
});

test("Puzzle copies item data and reset/reveal restore and finish the line", () => {
  const source = makeItem({
    san: "f3",
    bestSan: "e4",
    pv: ["e4", "e5", "Nf3", "Nc6"],
  });
  const original = structuredClone(source);
  Object.freeze(source.pv);
  Object.freeze(source);
  const puzzle = new Puzzle(source);
  assert.deepEqual(source, original);
  assert.notEqual(puzzle.solution, source.pv);
  assert.deepEqual(puzzle.solution, ["e4", "e5", "Nf3"]);

  assert.deepEqual(puzzle.play("e4"), { correct: true, reply: "e5", done: false });
  assert.equal(puzzle.index, 2);
  assert.deepEqual(puzzle.reveal(), ["Nf3"]);
  assert.equal(puzzle.index, 3);
  assert.equal(puzzle.done, true);
  assert.equal(puzzle.revealed, true);
  const finished = puzzle.chess.fen();
  assert.deepEqual(puzzle.play("Nf3"), { correct: false, reply: null, done: true });
  assert.equal(puzzle.chess.fen(), finished);

  puzzle.reset();
  assert.equal(puzzle.chess.fen(), START);
  assert.deepEqual(puzzle.chess.history(), []);
  assert.equal(puzzle.index, 0);
  assert.equal(puzzle.done, false);
  assert.equal(puzzle.revealed, false);
  assert.deepEqual(puzzle.reveal(), ["e4", "e5", "Nf3"]);
  assert.equal(puzzle.index, 3);
  assert.equal(puzzle.done, true);
  assert.equal(puzzle.revealed, true);

  puzzle.reset();
  assert.deepEqual(puzzle.play("e4"), { correct: true, reply: "e5", done: false });
  assert.deepEqual(puzzle.play("Nf3"), { correct: true, reply: null, done: true });
  assert.equal(puzzle.revealed, false);
  assert.deepEqual(puzzle.reveal(), []);
  assert.equal(puzzle.revealed, false);
});

test("Puzzle rejects malformed items with readable errors", () => {
  const valid = makeItem({ san: "f3", bestSan: "e4", pv: ["e4", "e5"] });
  assert.throws(() => new Puzzle(null), /item/i);
  assert.throws(() => new Puzzle({ ...valid, before: "" }), /position/i);
  assert.throws(() => new Puzzle({ ...valid, before: "not a fen" }), /position/i);
  assert.throws(() => new Puzzle({ ...valid, color: "b" }), /side/i);
  assert.throws(() => new Puzzle({ ...valid, bestSan: "e5" }), /alternative move/i);
  assert.throws(() => new Puzzle({ ...valid, bestSan: "e4", bestUci: "d2d4" }), /engine move/i);
  assert.throws(() => new Puzzle({ ...valid, bestSan: "Ke9", bestUci: "e1e9", pv: ["Ke9"] }), /alternative move/i);
  assert.throws(() => new Puzzle({ ...valid, bestSan: "f3", bestUci: "f2f3" }), /played move/i);
  assert.throws(() => new Puzzle({ ...valid, pv: [] }), /line/i);
  assert.throws(() => new Puzzle({ ...valid, pv: ["d4", "d5"] }), /line/i);
  assert.throws(() => new Puzzle({ ...valid, pv: ["e4", "e9"] }), /line/i);
  assert.throws(() => new Puzzle({ ...valid, san: "Ke9", lan: "e1e9" }), /played move/i);
});
