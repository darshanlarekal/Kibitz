import assert from "node:assert/strict";
import test from "node:test";
import { Chess } from "chess.js";
import { Study } from "../study.js";
import { OPENING_BOOK_SOURCE } from "../training/openings-data.js";
import { bookReply, explore, searchOpenings } from "../training/openings.js";

function studyOf(moves) {
  const study = new Study(new Chess());
  for (const san of moves) study.play(san, { strict: true });
  return study;
}

function exploreStudy(study) {
  return explore(study.chess.fen(), study.log.slice(0, study.ply));
}

function exploreLine(moves) {
  return exploreStudy(studyOf(moves));
}

function replayMoves(moves) {
  const chess = new Chess();
  for (const san of moves) chess.move(san, { strict: true });
  return chess;
}

function assertLegalContinuations(fen, result) {
  const chess = new Chess(fen);
  const legal = chess.moves({ verbose: true });
  const legalBySan = new Map(legal.map((move) => [move.san, move]));
  assert.equal(result.continuations.length, legal.length);
  assert.equal(new Set(result.continuations.map((move) => move.san)).size, legal.length);
  assert.deepEqual(
    result.continuations.map((move) => move.san).sort(),
    [...legalBySan.keys()].sort(),
  );
  for (const continuation of result.continuations) {
    assert.deepEqual(Object.keys(continuation).sort(), ["eco", "name", "san"]);
    const move = legalBySan.get(continuation.san);
    assert.ok(move, `illegal continuation ${continuation.san}`);
    if (continuation.name === null) {
      assert.equal(continuation.eco, null);
    } else {
      assert.equal(typeof continuation.eco, "string");
      const child = explore(move.after);
      // A continuation can be named by a deeper book line even when no exact
      // child entry exists for its position.
      if (child.exact) {
        assert.equal(child.name, continuation.name);
        assert.equal(child.eco, continuation.eco);
      }
    }
  }
}

test("initial position exposes all twenty legal first moves and their opening names", () => {
  const startFen = new Chess().fen();
  const result = explore(startFen, []);
  assert.deepEqual(Object.keys(result).sort(), ["continuations", "eco", "exact", "name"]);
  assert.equal(result.name, null);
  assert.equal(result.eco, null);
  assert.equal(result.exact, false);
  assert.equal(result.continuations.length, 20);
  assert.deepEqual(
    result.continuations.map((move) => move.san).sort(),
    new Chess().moves().sort(),
  );
  assertLegalContinuations(startFen, result);

  const bySan = new Map(result.continuations.map((move) => [move.san, move]));
  assert.deepEqual(bySan.get("e4"), { san: "e4", name: "King's Pawn Game", eco: "B00" });
  assert.deepEqual(bySan.get("d4"), { san: "d4", name: "Queen's Pawn Game", eco: "A40" });
  assert.deepEqual(bySan.get("Nf3"), { san: "Nf3", name: "Zukertort Opening", eco: "A04" });
  assert.deepEqual(bySan.get("c4"), { san: "c4", name: "English Opening", eco: "A10" });
  assert.deepEqual(bySan.get("a3"), { san: "a3", name: "Anderssen's Opening", eco: "A00" });
  for (const move of result.continuations) {
    assert.equal(typeof move.name, "string");
    assert.match(move.eco, /^[A-E]\d\d$/);
  }
});

test("known opening lines resolve exact names, ECO codes, and named continuations", () => {
  const known = [
    [["e4", "c5"], "Sicilian Defense", "B20"],
    [["e4", "e5", "Nf3", "Nc6", "Bb5"], "Ruy Lopez", "C60"],
    [
      ["e4", "c5", "Nf3", "d6", "d4", "cxd4", "Nxd4", "Nf6", "Nc3", "a6"],
      "Sicilian Defense: Najdorf Variation",
      "B90",
    ],
    [["d4", "d5", "c4", "e6"], "Queen's Gambit Declined", "D30"],
    [["d4", "d5", "c4", "e6", "Nc3", "Nf6"], "Queen's Gambit Declined: Normal Defense", "D35"],
    [["d4", "Nf6", "c4", "g6", "Nc3", "d5"], "Grünfeld Defense", "D80"],
  ];
  for (const [moves, name, eco] of known) {
    const study = studyOf(moves);
    const result = exploreStudy(study);
    assert.equal(result.name, name);
    assert.equal(result.eco, eco);
    assert.equal(result.exact, true);
    assertLegalContinuations(study.chess.fen(), result);
  }

  const afterE4 = exploreLine(["e4"]);
  const e4BySan = new Map(afterE4.continuations.map((move) => [move.san, move]));
  assert.deepEqual(e4BySan.get("c5"), { san: "c5", name: "Sicilian Defense", eco: "B20" });
  assert.deepEqual(e4BySan.get("e5"), { san: "e5", name: "King's Pawn Game", eco: "C20" });
  assert.deepEqual(e4BySan.get("b5"), { san: "b5", name: null, eco: null });

  const sicilian = exploreLine(["e4", "c5"]);
  const sicilianBySan = new Map(sicilian.continuations.map((move) => [move.san, move]));
  assert.deepEqual(sicilianBySan.get("Nf3"), {
    san: "Nf3",
    name: "Sicilian Defense",
    eco: "B27",
  });
  assertLegalContinuations(studyOf(["e4", "c5"]).chess.fen(), sicilian);
});

test("continuations named only deeper in the book stay available", () => {
  const afterD5 = exploreLine(["e4", "d5"]);
  const bySan = new Map(afterD5.continuations.map((move) => [move.san, move]));
  assert.deepEqual(bySan.get("exd5"), {
    san: "exd5",
    name: "Scandinavian Defense",
    eco: "B01",
  });
  assert.deepEqual(bySan.get("Nc3"), {
    san: "Nc3",
    name: "Scandinavian Defense",
    eco: "B01",
  });
  assert.equal(bySan.get("d3").name, null);
  assertLegalContinuations(studyOf(["e4", "d5"]).chess.fen(), afterD5);
});

test("transpositions resolve by position, including across move numbers", () => {
  const canonical = exploreLine([
    "e4", "c5", "Nf3", "d6", "d4", "cxd4", "Nxd4", "Nf6", "Nc3", "a6",
  ]);
  const swapped = exploreLine([
    "e4", "c5", "Nf3", "a6", "d4", "cxd4", "Nxd4", "Nf6", "Nc3", "d6",
  ]);
  assert.equal(canonical.name, "Sicilian Defense: Najdorf Variation");
  assert.equal(swapped.name, canonical.name);
  assert.equal(swapped.eco, "B90");
  assert.equal(swapped.exact, true);

  const neoCatalanA = exploreLine(["c4", "e6", "Nf3", "d5", "g3", "Nf6"]);
  const neoCatalanB = exploreLine(["Nf3", "d5", "c4", "e6", "g3", "Nf6"]);
  assert.equal(neoCatalanA.name, "English Opening: Neo-Catalan");
  assert.equal(neoCatalanA.eco, "A13");
  assert.equal(neoCatalanB.name, neoCatalanA.name);
  assert.equal(neoCatalanB.eco, neoCatalanA.eco);
  assert.equal(neoCatalanB.exact, true);

  // Returning knights and then playing 1.e4 reaches the 1.e4 position with
  // different fullmove and halfmove counters.
  const direct = studyOf(["e4"]).chess.fen();
  const cycled = studyOf(["Nf3", "Nf6", "Ng1", "Ng8", "e4"]).chess.fen();
  assert.notEqual(direct, cycled);
  const directResult = explore(direct, []);
  const cycledResult = explore(cycled, []);
  assert.equal(directResult.name, "King's Pawn Game");
  assert.equal(directResult.eco, "B00");
  assert.equal(cycledResult.name, directResult.name);
  assert.equal(cycledResult.eco, directResult.eco);
  assert.equal(cycledResult.exact, true);

  const changedCounters = explore(direct.replace(/ 0 1$/, " 12 34"), []);
  assert.equal(changedCounters.name, "King's Pawn Game");
  assert.equal(changedCounters.eco, "B00");
  assert.equal(changedCounters.exact, true);
});

test("castling continuations and castling rights use legal positions", () => {
  const dragon = studyOf([
    "e4", "c5", "Nf3", "d6", "d4", "cxd4", "Nxd4", "Nf6", "Nc3", "g6",
    "Be3", "Bg7", "f3", "Nc6", "Qd2", "O-O",
  ]);
  const beforeQueensideCastle = exploreStudy(dragon);
  assert.equal(beforeQueensideCastle.name, "Sicilian Defense: Dragon Variation, Yugoslav Attack");
  assert.equal(beforeQueensideCastle.eco, "B76");
  assert.equal(beforeQueensideCastle.exact, true);
  const ooo = beforeQueensideCastle.continuations.find((move) => move.san === "O-O-O");
  assert.deepEqual(ooo, {
    san: "O-O-O",
    name: "Sicilian Defense: Dragon Variation, Yugoslav Attack, Modern Line",
    eco: "B76",
  });
  const afterQueensideBoard = new Chess(dragon.chess.fen());
  const oooMove = afterQueensideBoard.move("O-O-O", { strict: true });
  assert.ok(oooMove.flags.includes("q"));
  const afterQueenside = explore(afterQueensideBoard.fen(), []);
  assert.equal(afterQueenside.name, ooo.name);
  assert.equal(afterQueenside.eco, ooo.eco);
  assert.equal(afterQueenside.exact, true);
  assert.equal(
    afterQueenside.continuations.some((move) => move.san === "O-O-O"),
    false,
  );

  const benoni = studyOf([
    "d4", "Nf6", "c4", "c5", "d5", "e6", "Nc3", "exd5", "cxd5", "d6",
    "e4", "g6", "Nf3", "Bg7", "Be2",
  ]);
  const beforeKingsideCastle = exploreStudy(benoni);
  assert.equal(beforeKingsideCastle.name, "Benoni Defense: Classical Variation, Traditional Variation");
  assert.equal(beforeKingsideCastle.eco, "A70");
  assert.equal(beforeKingsideCastle.exact, true);
  const oo = beforeKingsideCastle.continuations.find((move) => move.san === "O-O");
  assert.deepEqual(oo, {
    san: "O-O",
    name: "Benoni Defense: Classical Variation",
    eco: "A72",
  });
  const afterKingsideBoard = new Chess(benoni.chess.fen());
  const ooMove = afterKingsideBoard.move("O-O", { strict: true });
  assert.ok(ooMove.flags.includes("k"));
  const afterKingside = explore(afterKingsideBoard.fen(), []);
  assert.equal(afterKingside.name, oo.name);
  assert.equal(afterKingside.eco, oo.eco);
  assert.equal(afterKingside.exact, true);

  const fields = benoni.chess.fen().split(" ");
  fields[2] = "-";
  const withoutRights = explore(fields.join(" "), []);
  assert.equal(withoutRights.exact, false);
  assert.equal(
    withoutRights.continuations.some((move) => move.san === "O-O" || move.san === "O-O-O"),
    false,
  );
  assertLegalContinuations(benoni.chess.fen(), beforeKingsideCastle);
});

test("out-of-book positions report the deepest named parent and remain legal", () => {
  const ruff = studyOf(["e4", "e5", "Nf3", "Nc6", "Bb5", "Rb8"]);
  const outOfBook = exploreStudy(ruff);
  assert.deepEqual(Object.keys(outOfBook).sort(), ["continuations", "eco", "exact", "name"]);
  assert.equal(outOfBook.name, "Ruy Lopez");
  assert.equal(outOfBook.eco, "C60");
  assert.equal(outOfBook.exact, false);
  assertLegalContinuations(ruff.chess.fen(), outOfBook);

  const noHistory = explore(ruff.chess.fen(), []);
  assert.equal(noHistory.name, null);
  assert.equal(noHistory.eco, null);
  assert.equal(noHistory.exact, false);
  assert.deepEqual(noHistory.continuations, outOfBook.continuations);

  const deeper = studyOf(["e4", "e5", "Nf3", "Nc6", "Bb5", "Rb8", "Ba6"]);
  const deeperOut = exploreStudy(deeper);
  assert.equal(deeperOut.name, "Ruy Lopez");
  assert.equal(deeperOut.eco, "C60");
  assert.equal(deeperOut.exact, false);
  assertLegalContinuations(deeper.chess.fen(), deeperOut);

  const ware = studyOf(["a4", "h5"]);
  const wareOut = exploreStudy(ware);
  assert.equal(wareOut.name, "Ware Opening");
  assert.equal(wareOut.eco, "A00");
  assert.equal(wareOut.exact, false);
  const wareNoHistory = explore(ware.chess.fen(), []);
  assert.equal(wareNoHistory.name, null);
  assert.equal(wareNoHistory.exact, false);
});

test("en passant positions are matched and normalized like the dataset", () => {
  const opening = studyOf(["d4", "c5", "d5", "e5"]);
  const fen = opening.chess.fen();
  assert.match(fen, / e6 /);
  const result = exploreStudy(opening);
  assert.equal(result.name, "Benoni Defense: Old Benoni");
  assert.equal(result.eco, "A44");
  assert.equal(result.exact, true);
  const epCapture = result.continuations.find((move) => move.san === "dxe6");
  assert.ok(epCapture);
  assert.equal(epCapture.name, null);
  assert.equal(epCapture.eco, null);
  assertLegalContinuations(fen, result);

  const withoutEp = explore(fen.replace(" e6 ", " - "), []);
  assert.equal(withoutEp.exact, false);
  assert.equal(withoutEp.name, null);
  assert.equal(
    withoutEp.continuations.some((move) => move.san === "dxe6"),
    false,
  );

  // The history entry immediately before dxe6 carries the legal en passant
  // square, so the deepest known parent still resolves to Old Benoni.
  const afterCapture = studyOf(["d4", "c5", "d5", "e5", "dxe6"]);
  const afterResult = exploreStudy(afterCapture);
  assert.equal(afterResult.name, "Benoni Defense: Old Benoni");
  assert.equal(afterResult.eco, "A44");
  assert.equal(afterResult.exact, false);
});

test("terminal book positions have no continuations", () => {
  const mate = studyOf(["f3", "e5", "g4", "Qh4#"]);
  const result = exploreStudy(mate);
  assert.equal(result.name, "Barnes Opening: Fool's Mate");
  assert.equal(result.eco, "A00");
  assert.equal(result.exact, true);
  assert.deepEqual(result.continuations, []);
});

test("searchOpenings finds names and ECO codes with legal, loadable lines", () => {
  const najdorf = searchOpenings("Najdorf");
  assert.ok(najdorf.length > 0 && najdorf.length <= 10);
  assert.deepEqual(Object.keys(najdorf[0]).sort(), ["eco", "moves", "name"]);
  assert.equal(najdorf[0].name, "Sicilian Defense: Najdorf Variation");
  assert.equal(najdorf[0].eco, "B90");
  assert.deepEqual(najdorf[0].moves, [
    "e4", "c5", "Nf3", "d6", "d4", "cxd4", "Nxd4", "Nf6", "Nc3", "a6",
  ]);
  assert.ok(najdorf.every((entry) => /najdorf/i.test(entry.name)));
  assert.equal(
    new Set(najdorf.map((entry) => `${entry.eco}\t${entry.name}`)).size,
    najdorf.length,
  );

  for (const opening of najdorf) {
    const study = new Study(new Chess());
    for (const san of opening.moves) study.play(san, { strict: true });
    const found = exploreStudy(study);
    assert.equal(found.name, opening.name);
    assert.equal(found.eco, opening.eco);
    assert.equal(found.exact, true);
  }

  const b90 = searchOpenings("b90", 7);
  assert.equal(b90.length, 7);
  assert.ok(b90.every((entry) => entry.eco === "B90"));
  for (const opening of b90) {
    assert.ok(Array.isArray(opening.moves));
    assert.ok(opening.moves.every((san) => typeof san === "string"));
    replayMoves(opening.moves);
  }

  const b9 = searchOpenings("B9", 25);
  assert.ok(b9.length > 0);
  assert.ok(b9.every((entry) => entry.eco.startsWith("B9")));

  const grunfeld = searchOpenings("grunfeld", 3);
  assert.ok(grunfeld.length > 0);
  assert.match(grunfeld[0].name, /^Grünfeld Defense/);

  const kingsIndian = searchOpenings("kings indian", 5);
  assert.ok(kingsIndian.length > 0);
  assert.ok(kingsIndian.every((entry) => /King's Indian/i.test(entry.name)));
  assert.ok(searchOpenings("king's indian", 5).length > 0);

  const combined = searchOpenings("Najdorf B90", 5);
  assert.ok(combined.length > 0);
  assert.ok(combined.every((entry) => /najdorf/i.test(entry.name) && entry.eco === "B90"));

  assert.equal(searchOpenings("defense", 3).length, 3);
  assert.equal(searchOpenings("defense").length, 10);
  assert.deepEqual(searchOpenings("defense", 0), []);
  assert.deepEqual(searchOpenings(""), []);
  assert.deepEqual(searchOpenings("   "), []);
  assert.deepEqual(searchOpenings("no-such-opening-xyz"), []);

  const first = searchOpenings("Najdorf", 1);
  const originalLength = first[0].moves.length;
  first[0].moves.push("h3");
  assert.equal(searchOpenings("Najdorf", 1)[0].moves.length, originalLength);
});

test("bookReply picks the most common continuation after an exact move prefix", () => {
  assert.equal(bookReply(["e4", "e5", "Nf3", "Nc6", "Bc4"]), "Bc5");
  assert.equal(bookReply(["e4", "e5"]), "Nf3");
  assert.equal(bookReply(["d4", "d5", "c4"]), "e6");
  assert.equal(bookReply(["e4", "e4"]), null);
  assert.equal(bookReply(["a3", "a6", "h3"]), null);
  assert.equal(bookReply([]), null);
  assert.equal(bookReply(null), null);
  assert.equal(bookReply(["e4", 5]), null);
  assert.equal(bookReply(["e4 e5"]), null);
});

test("bundled book carries CC0 license and pinned source revision", () => {
  assert.equal(OPENING_BOOK_SOURCE.dataset, "lichess-org/chess-openings");
  assert.equal(OPENING_BOOK_SOURCE.license, "CC0-1.0");
  assert.equal(OPENING_BOOK_SOURCE.sourceUrl, "https://github.com/lichess-org/chess-openings");
  assert.equal(OPENING_BOOK_SOURCE.revision, "48a8c0e733facfdc9a3723fe882e51ec28014074");
  assert.ok(OPENING_BOOK_SOURCE.entries >= 3000);
});
