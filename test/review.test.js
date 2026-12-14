import assert from "node:assert/strict";
import test from "node:test";
import { Chess } from "chess.js";
import { Study } from "../study.js";
import { parsePgn, reviewGame } from "../training/review.js";

function makeStudy(moves, fen) {
  const study = new Study(new Chess(fen));
  for (const move of moves) study.play(move);
  return study;
}

function positions(moves, fen) {
  const chess = new Chess(fen);
  const fens = [chess.fen()];
  const lan = [];
  for (const move of moves) {
    const played = chess.move(move);
    lan.push(played.lan);
    fens.push(chess.fen());
  }
  return { fens, lan, chess };
}

function winChance(cp) {
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368 * cp)) - 1);
}

function near(actual, expected, epsilon = 1e-9) {
  assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} != ${expected}`);
}

function scriptedAnalyzer(values) {
  const calls = [];
  let active = 0;
  let maxActive = 0;
  const analyze = async (fen, depth) => {
    calls.push({ fen, depth });
    active++;
    maxActive = Math.max(maxActive, active);
    await Promise.resolve();
    active--;
    const value = typeof values === "function" ? values(fen, depth) : values.get(fen);
    if (!value) throw new Error(`Unexpected analysis position: ${fen}`);
    return { ...value, depth };
  };
  return { analyze, calls, maxActive: () => maxActive };
}

test("parsePgn imports one annotated chess.com/lichess game and leaves the Study at the final move", () => {
  const pgn = `[Event "Rated rapid game"]
[Site "https://lichess.org/example"]
[Date "2024.01.02"]
[White "White"]
[Black "Black"]
[Result "1-0"]
[Variant "Standard"]
[TimeControl "600+0"]
[ECO "C60"]

1. e4 { [%eval 0.18] [%clk 0:10:00] } 1... e5 { [%clk 0:09:59] } 2. Nf3 $1 Nc6 {[%clk 0:09:50]} 3. Bb5! a6?! 4. Ba4 Nf6 5. O-O Be7 1-0
`;
  const study = parsePgn(pgn);
  assert.ok(study instanceof Study);
  assert.equal(study.ply, 10);
  assert.equal(study.log.length, 10);
  assert.deepEqual(study.log.map((entry) => entry.san), [
    "e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4", "Nf6", "O-O", "Be7",
  ]);
  assert.deepEqual(study.log.map((entry) => entry.color), [
    "w", "b", "w", "b", "w", "b", "w", "b", "w", "b",
  ]);
  assert.equal(study.current.san, "Be7");
  assert.equal(study.chess.turn(), "w");
  assert.equal(study.chess.isGameOver(), false);
});

test("parsePgn accepts zero-notation short castling for both sides and preserves 0-1 results", () => {
  const study = parsePgn("1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. 0-0 Be7 5. d3 0-0 0-1");
  assert.deepEqual(study.log.map((entry) => entry.san), [
    "e4", "e5", "Nf3", "Nc6", "Bc4", "Nf6", "O-O", "Be7", "d3", "O-O",
  ]);
  assert.equal(study.ply, 10);

  for (const suffix of ["!", "?!", "$1", "{castle}"]) {
    const castled = parsePgn(`1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. 0-0${suffix} *`);
    assert.equal(castled.log.at(-1).san, "O-O");
  }

  const resultOnly = parsePgn("1. e4 e5 0-1");
  assert.deepEqual(resultOnly.log.map((entry) => entry.san), ["e4", "e5"]);
});

test("parsePgn accepts zero-notation long castling with check from a custom FEN", () => {
  const whiteFen = "3k4/8/8/8/8/8/8/R3K3 w Q - 0 1";
  const white = parsePgn(`[SetUp "1"]\n[FEN "${whiteFen}"]\n\n1. 0-0-0+!? *`);
  assert.deepEqual(white.log.map((entry) => entry.san), ["O-O-O+"]);
  assert.equal(white.chess.fen(), "3k4/8/8/8/8/8/8/2KR4 b - - 1 1");
  assert.equal(white.chess.inCheck(), true);

  const blackFen = "r3k3/8/8/8/8/8/8/4K3 b q - 0 1";
  const black = parsePgn(`[SetUp "1"]\n[FEN "${blackFen}"]\n\n1... 0-0-0! *`);
  assert.deepEqual(black.log.map((entry) => [entry.number, entry.color, entry.san]), [
    [1, "b", "O-O-O"],
  ]);
});

test("parsePgn rejects malformed, mixed, illegal, or junk-suffixed zero-notation castling", () => {
  const opening = "1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. ";
  for (const move of ["0-0x", "0-0+foo", "0-0-0-0", "0-0--", "0-0++", "0-0!+", "0-O", "0-0-O"]) {
    assert.throws(() => parsePgn(`${opening}${move} *`), /number|invalid|ambiguous/i);
  }
  for (const move of ["O-0", "O-O-0"]) {
    assert.throws(() => parsePgn(`${opening}${move} *`), /invalid|ambiguous/i);
  }
  assert.throws(() => parsePgn("1. e4 e5 2. 0-0 *"), /invalid|ambiguous/i);
  const noRights = '[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/8/4K2R w - - 0 1"]\n\n1. 0-0 *';
  assert.throws(() => parsePgn(noRights), /invalid|ambiguous/i);
  assert.throws(() => parsePgn(`${opening}0-0 1-0 garbage`), /trailing|result/i);
});

test("parsePgn accepts a standard FEN with Black to move and common comments", () => {
  const fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 37";
  const pgn = `[Event "From position"]
[SetUp "1"]
[FEN "${fen}"]
[Variant "From Position"]
[Result "*"]

37... e5 {[%clk 0:05:00]} 38. Nf3 Nc6 { [%eval -0.2] } *
`;
  const study = parsePgn(pgn);
  const expected = positions(["e5", "Nf3", "Nc6"], fen);
  assert.equal(study.log[0].number, 37);
  assert.equal(study.log[0].color, "b");
  assert.deepEqual(study.log.map((entry) => entry.san), ["e5", "Nf3", "Nc6"]);
  assert.equal(study.ply, 3);
  assert.equal(study.chess.fen(), expected.chess.fen());

  const withoutSetUp = parsePgn(`[FEN "${fen}"]\n\n37... e5 *`);
  assert.deepEqual(withoutSetUp.log.map((entry) => entry.san), ["e5"]);

  const firstMove = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
  const one = parsePgn(`[SetUp "1"]\n[FEN "${firstMove}"]\n\n1... e5 2. Nf3 *`);
  assert.deepEqual(one.log.map((entry) => [entry.number, entry.san]), [[1, "e5"], [2, "Nf3"]]);
});

test("parsePgn rejects empty, oversized, and move-less input", () => {
  assert.throws(() => parsePgn(null), /string/i);
  assert.throws(() => parsePgn(" \n\t "), /empty/i);
  assert.throws(() => parsePgn(" ".repeat(200_001)), /too large/i);
  assert.throws(() => parsePgn("1. e4 ".repeat(2001)), /too large/i);
  assert.throws(() => parsePgn('[Event "x"]\n\n*'), /no moves/i);
});

test("parsePgn rejects variations, null moves, ambiguous or illegal moves, and trailing corruption", () => {
  assert.throws(() => parsePgn("1. e4 (1. d4) e5 1-0"), /variation|main line/i);
  assert.throws(() => parsePgn("1. e4 e5 2. Nf3 -- 1-0"), /null/i);
  assert.throws(() => parsePgn("1. Nf3 d5 2. d4 Nf6 3. Nd2 1-0"), /invalid|ambiguous/i);
  assert.throws(() => parsePgn("1. Ng1f3 1-0"), /invalid|ambiguous/i);
  assert.throws(() => parsePgn("1. e4 e5 1-0 2. Nf3"), /trailing|result/i);
  assert.throws(() => parsePgn("1. e4 e5 2. Nf3 1-0 garbage"), /trailing|result/i);
  assert.throws(() => parsePgn("1. e4 e5 xyz"), /invalid|ambiguous/i);
  assert.throws(() => parsePgn("1. e4 { [%clk 0:01:00]"), /comment/i);
  assert.throws(() => parsePgn("1. e4 } e5"), /brace/i);
  assert.throws(() => parsePgn("1. e4 e5 2."), /move number/i);
  assert.throws(() => parsePgn("1. e4 1... e5 3. Nf3"), /move number/i);
});

test("parsePgn rejects multiple games and nonstandard games", () => {
  const twoGames = `[Event "A"]
[Result "1-0"]

1. e4 e5 1-0

[Event "B"]
[Result "0-1"]

1. d4 d5 0-1
`;
  assert.throws(() => parsePgn(twoGames), /multiple|trailing/i);
  assert.throws(() => parsePgn("1. e4 e5 1-0 1. d4 d5 0-1"), /multiple|trailing/i);
  assert.throws(() => parsePgn('[Variant "Chess960"]\n\n1. e4 e5 *'), /variant/i);
  assert.throws(() => parsePgn('[Variant "Atomic"]\n\n1. e4 e5 *'), /variant/i);
  assert.throws(() => parsePgn('[SetUp "1"]\n\n1. e4 e5 *'), /setup|fen/i);
  assert.throws(() => parsePgn('[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/8/4K3 w KQkq - 0 1"]\n\n1. Kd2 *'), /fen/i);
  assert.throws(() => parsePgn('[FEN "8/8/8/8/8/8/8/8 w - - 0 1"]\n\n1. e4 *'), /fen/i);
});

test("reviewGame reports every move in SAN, reuses the next position, reports progress, and leaves the Study untouched", async () => {
  const moves = ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6"];
  const study = makeStudy(moves);
  const { fens } = positions(moves);
  const values = new Map([
    [fens[0], { whiteCp: 20, bestUci: "e2e4", pv: ["e2e4", "e7e5", "g1f3"] }],
    [fens[1], { whiteCp: 25, bestUci: "e7e5", pv: ["e7e5", "g1f3", "b8c6"] }],
    [fens[2], { whiteCp: 25, bestUci: "g1f3", pv: ["g1f3", "b8c6", "f1b5"] }],
    [fens[3], { whiteCp: 20, bestUci: "b8c6", pv: ["b8c6", "f1b5", "a7a6"] }],
    [fens[4], { whiteCp: 30, bestUci: "f1b5", pv: ["f1b5", "a7a6", "b5c6"] }],
    [fens[5], { whiteCp: 35, bestUci: "a7a6", pv: ["a7a6", "b5c6", "d7c6"] }],
    [fens[6], { whiteCp: 40, bestUci: "b5c6", pv: ["b5c6", "d7c6"] }],
  ]);
  const runner = scriptedAnalyzer(values);
  const progress = [];
  study.seek(2);
  const logBefore = JSON.stringify(study.log);
  const fenBefore = study.chess.fen();

  const report = await reviewGame(study, {
    depth: 10,
    analyze: runner.analyze,
    onProgress: (done, total) => progress.push([done, total]),
  });

  assert.deepEqual(Object.keys(report).sort(), ["depth", "items", "sides", "startFen"]);
  assert.equal(report.depth, 10);
  assert.equal(report.startFen, fens[0]);
  assert.equal(report.items.length, 6);
  assert.deepEqual(runner.calls, fens.map((fen) => ({ fen, depth: 10 })));
  assert.equal(runner.maxActive(), 1);
  assert.deepEqual(progress, [[1, 6], [2, 6], [3, 6], [4, 6], [5, 6], [6, 6]]);

  const first = report.items[0];
  for (const key of [
    "ply", "depth", "quality", "enginePick", "loss", "bestSan", "bestUci", "pv", "playedPv",
    "beforeEval", "afterEval", "accuracy", "missed", "number", "from", "to", "lan", "san",
    "before", "color",
  ]) {
    assert.ok(key in first, `missing item field ${key}`);
  }
  assert.equal(first.ply, 1);
  assert.equal(first.depth, 10);
  assert.equal(first.san, "e4");
  assert.equal(first.quality, "best");
  assert.equal(first.enginePick, true);
  assert.equal(first.loss, 0);
  assert.equal(first.bestSan, "e4");
  assert.equal(first.bestUci, "e2e4");
  assert.deepEqual(first.pv, ["e4", "e5", "Nf3"]);
  assert.deepEqual(first.playedPv, ["e5", "Nf3", "Nc6"]);
  near(first.beforeEval, winChance(20));
  near(first.afterEval, winChance(25));
  assert.equal(first.accuracy, 100);
  assert.equal(first.missed, false);

  const third = report.items[2];
  assert.equal(third.san, "Nf3");
  assert.equal(third.loss, 0.05);
  near(third.accuracy, 100 - (winChance(25) - winChance(20)));
  const sixth = report.items[5];
  assert.deepEqual(sixth.pv, ["a6", "Bxc6", "dxc6"]);
  assert.deepEqual(sixth.playedPv, ["Bxc6", "dxc6"]);

  assert.deepEqual(Object.keys(report.sides.w).sort(), [
    "accuracy", "blunders", "inaccuracies", "missed", "mistakes", "moves",
  ]);
  assert.equal(report.sides.w.moves, 3);
  assert.equal(report.sides.b.moves, 3);
  const whiteAccuracy = report.items.filter((item) => item.color === "w")
    .reduce((sum, item) => sum + item.accuracy, 0) / 3;
  const blackAccuracy = report.items.filter((item) => item.color === "b")
    .reduce((sum, item) => sum + item.accuracy, 0) / 3;
  near(report.sides.w.accuracy, whiteAccuracy);
  near(report.sides.b.accuracy, blackAccuracy);
  for (const side of [report.sides.w, report.sides.b]) {
    assert.equal(side.mistakes, 0);
    assert.equal(side.blunders, 0);
    assert.equal(side.inaccuracies, 0);
    assert.equal(side.missed, 0);
  }

  assert.equal(study.ply, 2);
  assert.equal(study.chess.fen(), fenBefore);
  assert.equal(JSON.stringify(study.log), logBefore);
  assert.equal(study.log[0].quality, null);
  assert.equal(study.log[2].quality, null);
});

test("reviewGame grades centipawn losses, keeps exact loss, and flags a missed winning capture", async () => {
  const fen = "4k3/8/8/3q4/4P3/8/8/4K3 w - - 0 1";
  const study = makeStudy(["Kf2"], fen);
  const { fens } = positions(["Kf2"], fen);
  const values = new Map([
    [fens[0], { whiteCp: 600, bestUci: "e4d5", pv: ["e4d5"] }],
    [fens[1], { whiteCp: 400, bestUci: "e8d8", pv: ["e8d8"] }],
  ]);
  const runner = scriptedAnalyzer(values);
  const report = await reviewGame(study, { depth: 10, analyze: runner.analyze });
  const item = report.items[0];
  assert.equal(item.san, "Kf2");
  assert.equal(item.quality, "mistake");
  assert.equal(item.enginePick, false);
  assert.equal(item.loss, 2);
  assert.equal(item.bestSan, "exd5");
  assert.equal(item.bestUci, "e4d5");
  assert.deepEqual(item.pv, ["exd5"]);
  assert.deepEqual(item.playedPv, ["Kd8"]);
  near(item.beforeEval, winChance(600));
  near(item.afterEval, winChance(400));
  near(item.accuracy, 100 - (winChance(600) - winChance(400)));
  assert.equal(item.missed, true);
  assert.deepEqual(report.sides.w, {
    moves: 1,
    accuracy: item.accuracy,
    mistakes: 1,
    blunders: 0,
    inaccuracies: 0,
    missed: 1,
  });
  assert.deepEqual(report.sides.b, {
    moves: 0,
    accuracy: null,
    mistakes: 0,
    blunders: 0,
    inaccuracies: 0,
    missed: 0,
  });
});

test("reviewGame handles missing mate without fabricating a pawn loss and caps accuracy", async () => {
  const fen = "7k/8/5KQ1/8/8/8/8/8 w - - 0 1";
  const study = makeStudy(["Qg5"], fen);
  const { fens } = positions(["Qg5"], fen);
  const values = new Map([
    [fens[0], { whiteMate: 1, bestUci: "g6g7", pv: ["g6g7"] }],
    [fens[1], { whiteCp: 500, bestUci: "h8h7", pv: ["h8h7"] }],
  ]);
  const runner = scriptedAnalyzer(values);
  const report = await reviewGame(study, { depth: 12, analyze: runner.analyze });
  const item = report.items[0];
  assert.equal(item.san, "Qg5");
  assert.equal(item.quality, "blunder");
  assert.equal(item.enginePick, false);
  assert.equal(item.loss, null);
  assert.equal(item.bestSan, "Qg7#");
  assert.equal(item.bestUci, "g6g7");
  assert.deepEqual(item.pv, ["Qg7#"]);
  assert.deepEqual(item.playedPv, ["Kh7"]);
  assert.equal(item.beforeEval, 100);
  near(item.afterEval, winChance(500));
  assert.equal(item.accuracy, 25);
  assert.equal(item.missed, true);
  assert.equal(report.sides.w.blunders, 1);
  assert.equal(report.sides.w.missed, 1);
  assert.equal(report.sides.w.accuracy, 25);
});

test("reviewGame short-circuits checkmate and repetition without analyzing terminal positions", async () => {
  const mateMoves = ["f3", "e5", "g4", "Qh4#"];
  const mateStudy = makeStudy(mateMoves);
  const matePositions = positions(mateMoves);
  const mateValues = new Map([
    [matePositions.fens[0], { whiteCp: 0, bestUci: "f2f3", pv: ["f2f3", "e7e5"] }],
    [matePositions.fens[1], { whiteCp: 0, bestUci: "e7e5", pv: ["e7e5", "g2g4"] }],
    [matePositions.fens[2], { whiteCp: 0, bestUci: "e2e4", pv: ["e2e4"] }],
    [matePositions.fens[3], { whiteMate: -1, bestUci: "d8h4", pv: ["d8h4"] }],
  ]);
  const mateRunner = scriptedAnalyzer(mateValues);
  const mateProgress = [];
  const mateReport = await reviewGame(mateStudy, {
    depth: 9,
    analyze: mateRunner.analyze,
    onProgress: (done, total) => mateProgress.push([done, total]),
  });
  assert.equal(mateReport.items.length, 4);
  assert.deepEqual(mateRunner.calls.map((call) => call.fen), matePositions.fens.slice(0, 4));
  assert.deepEqual(mateProgress, [[1, 4], [2, 4], [3, 4], [4, 4]]);
  const blunder = mateReport.items[2];
  assert.equal(blunder.san, "g4");
  assert.equal(blunder.quality, "blunder");
  assert.equal(blunder.loss, null);
  assert.equal(blunder.accuracy, 25);
  assert.equal(blunder.missed, false);
  const mating = mateReport.items[3];
  assert.equal(mating.san, "Qh4#");
  assert.equal(mating.quality, "best");
  assert.equal(mating.enginePick, true);
  assert.equal(mating.loss, null);
  assert.equal(mating.beforeEval, 0);
  assert.equal(mating.afterEval, 0);
  assert.equal(mating.accuracy, 100);
  assert.deepEqual(mating.playedPv, []);
  assert.equal(mating.missed, false);
  assert.deepEqual(mateReport.sides.w, {
    moves: 2,
    accuracy: (100 + 25) / 2,
    mistakes: 0,
    blunders: 1,
    inaccuracies: 0,
    missed: 0,
  });
  assert.equal(mateReport.sides.b.accuracy, 100);

  const repeatMoves = ["Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "Nf6", "Ng1", "Ng8"];
  const repeatStudy = makeStudy(repeatMoves);
  const repeatPositions = positions(repeatMoves);
  assert.equal(repeatPositions.chess.isThreefoldRepetition(), true);
  assert.equal(repeatPositions.chess.isGameOver(), true);
  const repeatValues = new Map(repeatPositions.fens.slice(0, -1).map((fen, index) => [
    fen,
    { whiteCp: 0, bestUci: repeatPositions.lan[index], pv: [repeatPositions.lan[index]] },
  ]));
  const repeatRunner = scriptedAnalyzer(repeatValues);
  const repeatReport = await reviewGame(repeatStudy, { depth: 9, analyze: repeatRunner.analyze });
  assert.equal(repeatReport.items.length, 8);
  assert.deepEqual(
    repeatRunner.calls.map((call) => call.fen),
    repeatPositions.fens.slice(0, 8),
  );
  const last = repeatReport.items[7];
  assert.equal(last.san, "Ng8");
  assert.equal(last.quality, "best");
  assert.equal(last.loss, 0);
  assert.equal(last.beforeEval, 50);
  assert.equal(last.afterEval, 50);
  assert.equal(last.accuracy, 100);
  assert.deepEqual(last.playedPv, []);
  assert.equal(last.missed, false);
});

test("reviewGame returns an empty report for a zero-move Study and validates its arguments", async () => {
  const study = new Study(new Chess());
  let calls = 0;
  let progressCalls = 0;
  const report = await reviewGame(study, {
    depth: 12,
    analyze: async () => {
      calls++;
      throw new Error("should not analyze");
    },
    onProgress: () => progressCalls++,
  });
  assert.deepEqual(report, {
    depth: 12,
    startFen: new Chess().fen(),
    items: [],
    sides: {
      w: { moves: 0, accuracy: null, mistakes: 0, blunders: 0, inaccuracies: 0, missed: 0 },
      b: { moves: 0, accuracy: null, mistakes: 0, blunders: 0, inaccuracies: 0, missed: 0 },
    },
  });
  assert.equal(calls, 0);
  assert.equal(progressCalls, 0);

  await assert.rejects(reviewGame(study, { depth: 0, analyze: async () => ({}) }), /depth/i);
  await assert.rejects(reviewGame(study, { depth: 8, analyze: null }), /analyze/i);
  await assert.rejects(reviewGame({ log: [], chess: null }, { depth: 8, analyze: async () => ({}) }), /Study/i);
  const oneMove = makeStudy(["e4"]);
  await assert.rejects(
    reviewGame(oneMove, {
      depth: 8,
      analyze: async () => ({ whiteCp: 10, bestUci: "e5e6", pv: [], depth: 8 }),
    }),
    /bestUci|illegal/i,
  );
});

test("reviewGame aborts promptly and ignores late analysis results", async () => {
  const study = makeStudy(["e4"]);
  const preAborted = new AbortController();
  preAborted.abort();
  let preCalls = 0;
  const preProgress = [];
  await assert.rejects(
    reviewGame(study, {
      depth: 8,
      signal: preAborted.signal,
      analyze: async () => {
        preCalls++;
        return { whiteCp: 0, bestUci: "e2e4", pv: ["e2e4"], depth: 8 };
      },
      onProgress: (done, total) => preProgress.push([done, total]),
    }),
    (error) => error.name === "AbortError",
  );
  assert.equal(preCalls, 0);
  assert.deepEqual(preProgress, []);

  const controller = new AbortController();
  const calls = [];
  const progress = [];
  let release;
  let started;
  const waiting = new Promise((resolve) => {
    started = resolve;
  });
  const run = reviewGame(study, {
    depth: 8,
    signal: controller.signal,
    onProgress: (done, total) => progress.push([done, total]),
    analyze: (fen, depth) => {
      calls.push({ fen, depth });
      started();
      return new Promise((resolve) => {
        release = resolve;
      });
    },
  });
  await waiting;
  assert.equal(calls.length, 1);
  controller.abort();
  await assert.rejects(run, (error) => error.name === "AbortError");
  release({ whiteCp: 0, bestUci: "e7e5", pv: ["e7e5"], depth: 8 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(calls.length, 1);
  assert.deepEqual(progress, []);
});
