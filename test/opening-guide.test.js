import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { OPENING_BOOK_TSV } from "../training/openings-data.js";

const guideSource = await readFile(new URL("../extension/opening-guide.js", import.meta.url), "utf8");

function loadGuide(extra = {}) {
  const context = { ...extra };
  runInNewContext(guideSource, context);
  return { guide: context.__kibitzOpening, context };
}

const plain = (value) => JSON.parse(JSON.stringify(value));

const ITALIAN_TSV = [
  "C50\tItalian Game\te4 e5 Nf3 Nc6 Bc4\tposition-one b KQkq -\te2e4 e7e5 g1f3 b8c6 f1c4",
  "C50\tItalian Game: Giuoco Piano\te4 e5 Nf3 Nc6 Bc4 Bc5\tposition-two b KQkq -\te2e4 e7e5 g1f3 b8c6 f1c4 f8c5",
  "C55\tItalian Game: Two Knights Defense\te4 e5 Nf3 Nc6 Bc4 Nf6\tposition-three b KQkq -\te2e4 e7e5 g1f3 b8c6 f1c4 g8f6",
].join("\n");

test("normalizeSan strips annotations, move numbers, checks and castling zeros", () => {
  const { guide } = loadGuide();
  assert.equal(guide.normalizeSan(" 1...e5!? "), "e5");
  assert.equal(guide.normalizeSan("Qxf7#+"), "Qxf7");
  assert.equal(guide.normalizeSan("0-0"), "O-O");
  assert.equal(guide.normalizeSan("exd6 e.p."), "exd6");
  assert.equal(guide.normalizeSan(""), "");
  assert.equal(guide.normalizeSan(null), "");
  assert.deepEqual(guide.normalizeMoves(["e4", " e5 ", "", null]), ["e4", "e5"]);
});

test("parseBook and searchOpenings use the bundled Lichess book", () => {
  const { guide } = loadGuide();
  const book = guide.parseBook(OPENING_BOOK_TSV);
  assert.equal(book.entries.length, 3865);
  assert.ok(book.byPosition.size > 3000);
  const italian = guide.searchOpenings(book, "Italian Game", 3);
  assert.equal(italian[0].name, "Italian Game");
  assert.equal(italian[0].eco, "C50");
  assert.deepEqual(plain(italian[0].moves), ["e4", "e5", "Nf3", "Nc6", "Bc4"]);
  assert.deepEqual(plain(italian[0].ucis), []);

  const najdorf = guide.searchOpenings(book, "Najdorf B90", 5);
  assert.ok(najdorf.length > 0);
  assert.ok(najdorf.every((entry) => /najdorf/i.test(entry.name) && entry.eco === "B90"));
  assert.equal(guide.searchOpenings(book, "defense", 3).length, 3);
  assert.equal(guide.searchOpenings(book, "no-such-opening-xyz").length, 0);
  assert.deepEqual(plain(guide.searchOpenings(book, "")), []);
  const first = guide.searchOpenings(book, "Najdorf", 1)[0];
  const movesLength = first.moves.length;
  first.moves.push("h3");
  assert.equal(guide.searchOpenings(book, "Najdorf", 1)[0].moves.length, movesLength);
  const sicilianChoices = guide.bookPosition(book, ["e4", "c5"], "").continuations;
  assert.equal(sicilianChoices[0].san, "Nf3");
  assert.equal(sicilianChoices[0].eco, "B27");
  assert.deepEqual(plain(sicilianChoices.slice(0, 4).map((item) => item.san)), ["Nf3", "d4", "Nc3", "c3"]);
  assert.throws(() => guide.parseBook(""), /empty/);
  assert.throws(() => guide.parseBook("\n\n"), /empty/);
});

test("bookPosition keeps continuations named only deeper in the book", () => {
  const { guide } = loadGuide();
  const book = guide.parseBook(OPENING_BOOK_TSV);
  const afterD5 = guide.bookPosition(book, ["e4", "d5"], "");
  assert.equal(afterD5.name, "Scandinavian Defense");
  assert.equal(afterD5.eco, "B01");
  const choices = guide.directionChoices(afterD5, 8);
  assert.equal(choices[0].san, "exd5");
  assert.equal(choices[0].name, "Scandinavian Defense");
  assert.equal(choices[0].eco, "B01");
  assert.ok(choices.some((choice) => choice.san === "Nc3"));

  const deepBook = guide.parseBook([
    "B01\tScandinavian Defense\te4 d5\tposition-six b KQkq -\te2e4 d7d5",
    "B01\tScandinavian Defense: Main Line\te4 d5 exd5 Qxd5 Nc3 Qa5\tposition-seven w KQkq -\te2e4 d7d5 e4d5 d8d5 b1c3 d5a5",
  ].join("\n"));
  const deepChoices = guide.directionChoices(guide.bookPosition(deepBook, ["e4", "d5"], ""), 8);
  assert.equal(deepChoices[0].san, "exd5");
  assert.equal(deepChoices[0].uci, "e4d5");
  assert.deepEqual(plain(guide.focusFromDirection(deepBook, ["e4", "d5"], deepChoices[0])), {
    name: "Scandinavian Defense",
    eco: "B01",
    moves: ["e4", "d5", "exd5"],
    ucis: ["e2e4", "d7d5", "e4d5"],
  });
});

test("browseOpenings filters named plans by moves, name and ECO", () => {
  const { guide } = loadGuide();
  const book = guide.parseBook(OPENING_BOOK_TSV);
  const all = guide.browseOpenings(book, [], "", 5);
  assert.equal(all.total, 3332);
  assert.equal(all.matches.length, 5);
  assert.deepEqual(plain(all.matches[0]), {
    name: "King's Pawn Game",
    eco: "B00",
    moves: ["e4"],
    ucis: [],
  });
  assert.equal(all.matches[1].name, "Queen's Pawn Game");

  const afterE4 = guide.browseOpenings(book, ["e4"], "", 2000);
  assert.equal(afterE4.total, 1833);
  assert.ok(afterE4.matches.some((opening) => opening.name === "Sicilian Defense" && opening.eco === "B20"));
  assert.ok(afterE4.matches.every((opening) => opening.moves[0] === "e4"));
  assert.ok(afterE4.matches.every((opening) => !opening.name.startsWith("Amar")));

  const sicilian = guide.browseOpenings(book, ["e4", "c5"], "", 1000);
  assert.equal(sicilian.total, 365);
  assert.ok(sicilian.matches.every((opening) => opening.moves[0] === "e4" && opening.moves[1] === "c5"));
  assert.ok(sicilian.matches.some((opening) => opening.name === "Sicilian Defense: Najdorf Variation"));

  const najdorf = guide.browseOpenings(book, ["e4", "c5"], "najdorf", 3);
  assert.equal(najdorf.total, 28);
  assert.equal(najdorf.matches.length, 3);
  assert.equal(najdorf.matches[0].name, "Sicilian Defense: Najdorf Variation");
  assert.equal(najdorf.matches[0].eco, "B90");
  assert.ok(najdorf.matches[0].moves.join(" ").startsWith("e4 c5 Nf3 d6"));

  const wrongPrefix = guide.browseOpenings(book, ["d4"], "italian", 10);
  assert.equal(wrongPrefix.total, 0);
  assert.deepEqual(plain(wrongPrefix.matches), []);

  const deepBook = guide.parseBook([
    "B01\tScandinavian Defense\te4 d5\tposition-six b KQkq -\te2e4 d7d5",
    "B01\tScandinavian Defense: Main Line\te4 d5 exd5 Qxd5 Nc3 Qa5\tposition-seven w KQkq -\te2e4 d7d5 e4d5 d8d5 b1c3 d5a5",
  ].join("\n"));
  const limited = guide.browseOpenings(deepBook, ["e4", "d5"], "", 1);
  assert.equal(limited.total, 2);
  assert.equal(limited.matches.length, 1);
  const full = guide.browseOpenings(deepBook, ["e4", "d5"], "", 2);
  assert.equal(full.matches[1].name, "Scandinavian Defense: Main Line");
  assert.deepEqual(plain(full.matches[1].ucis), ["e2e4", "d7d5", "e4d5", "d8d5", "b1c3", "d5a5"]);
});

test("parseBook keeps only valid UCI move sequences and bookPosition returns named continuations", () => {
  const { guide } = loadGuide();
  const book = guide.parseBook(ITALIAN_TSV);
  assert.equal(book.entries.length, 3);
  assert.deepEqual(plain(book.entries[0].ucis), ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4"]);

  const beforeBc4 = guide.bookPosition(book, ["e4", "e5", "Nf3", "Nc6"], "");
  assert.equal(beforeBc4.name, null);
  assert.deepEqual(plain(beforeBc4.continuations), [
    { san: "Bc4", name: "Italian Game", eco: "C50", uci: "f1c4" },
  ]);
  assert.deepEqual(plain(beforeBc4.prefixUcis), ["e2e4", "e7e5", "g1f3", "b8c6"]);

  const italian = guide.bookPosition(book, ["e4", "e5", "Nf3", "Nc6", "Bc4"], "");
  assert.equal(italian.name, "Italian Game");
  assert.equal(italian.eco, "C50");
  assert.equal(italian.exact, true);
  assert.deepEqual(plain(italian.continuations.map(({ san, eco, uci }) => [san, eco, uci])), [
    ["Bc5", "C50", "f8c5"],
    ["Nf6", "C55", "g8f6"],
  ]);
  assert.deepEqual(plain(guide.directionChoices(italian, 1)), [
    { san: "Bc5", name: "Italian Game: Giuoco Piano", eco: "C50", uci: "f8c5" },
  ]);

  const played = ["e4", "e5", "Nf3", "Nc6"];
  const choice = guide.directionChoices(beforeBc4, 1)[0];
  assert.deepEqual(plain(guide.focusFromDirection(book, played, choice)), {
    name: "Italian Game",
    eco: "C50",
    moves: ["e4", "e5", "Nf3", "Nc6", "Bc4"],
    ucis: ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4"],
  });
  assert.equal(guide.focusFromDirection(book, played, null), null);
  assert.deepEqual(plain(guide.directionChoices(null)), []);
});

test("openingProgress reports line progress, reached, and player/opponent deviations", () => {
  const { guide } = loadGuide();
  const focus = {
    name: "Italian Game",
    eco: "C50",
    moves: ["e4", "e5", "Nf3", "Nc6", "Bc4"],
    ucis: ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4"],
  };
  assert.deepEqual(plain(guide.openingProgress(focus, [], "w")), {
    status: "on-line", matched: 0, total: 5, suggestedMove: "e4", suggestedColor: "w", deviation: null,
  });
  assert.equal(guide.openingProgress(focus, ["e4"], "w").suggestedMove, "e5");
  assert.equal(guide.openingProgress(focus, ["e4"], "w").suggestedColor, "b");
  const reached = guide.openingProgress(focus, ["e4", "e5", "Nf3", "Nc6", "Bc4"], "w");
  assert.equal(reached.status, "reached");
  assert.equal(reached.matched, 5);
  assert.equal(guide.openingProgress(focus, [...focus.moves, "Bc5"], "w").status, "reached");

  const opponent = guide.openingProgress(focus, ["e4", "c5"], "w");
  assert.equal(opponent.status, "off-line");
  assert.deepEqual(plain(opponent.deviation), {
    index: 1, expected: "e5", played: "c5", color: "b", byPlayer: false,
  });
  const player = guide.openingProgress(focus, ["d4"], "w");
  assert.equal(player.status, "off-line");
  assert.equal(player.deviation.byPlayer, true);
  assert.equal(guide.openingProgress(null, ["e4"], "w"), null);
});

test("focusFromOpening rejects invalid focus data and preserves valid UCIs", () => {
  const { guide } = loadGuide();
  const focus = guide.focusFromOpening({
    name: " Italian Game ",
    eco: " C50 ",
    moves: ["0-0", "e5"],
    ucis: ["e1g1", "e7e5"],
  });
  assert.deepEqual(plain(focus), {
    name: "Italian Game",
    eco: "C50",
    moves: ["O-O", "e5"],
    ucis: ["e1g1", "e7e5"],
  });
  assert.deepEqual(plain(guide.focusFromOpening({ name: "X", eco: "C50", moves: ["e4"], ucis: ["bad"] })), {
    name: "X", eco: "C50", moves: ["e4"],
  });
  assert.equal(guide.focusFromOpening(null), null);
  assert.equal(guide.focusFromOpening({ name: "", eco: "C50", moves: ["e4"] }), null);
  assert.equal(guide.focusFromOpening({ name: "X", eco: "C50", moves: [] }), null);
});

test("getBook loads and caches the local opening book text", async () => {
  const { guide, context } = loadGuide({ __kibitzOpeningBookText: ITALIAN_TSV });
  const book = await guide.getBook();
  assert.equal(book.entries.length, 3);
  assert.equal(await guide.getBook(), book);
  assert.equal(context.__kibitzOpeningBookText, ITALIAN_TSV);
  guide.resetBookCache();
  const again = await guide.getBook();
  assert.notEqual(again, book);
  assert.equal(again.entries.length, 3);
});
