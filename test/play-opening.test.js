import assert from "node:assert/strict";
import test from "node:test";
import { Chess } from "chess.js";
import {
  MAX_DIRECTIONS,
  directionChoices,
  focusFromDirection,
  focusFromOpening,
  legalMoveBySan,
  openingProgress,
} from "../training/play-opening.js";

const italian = {
  name: "Italian Game",
  eco: "C50",
  moves: ["e4", "e5", "Nf3", "Nc6", "Bc4"],
};

test("focusFromOpening validates and copies a searchable opening line", () => {
  const source = {
    name: "  Italian Game ",
    eco: " C50 ",
    moves: ["e4", "e5", "Nf3", "Nc6", "Bc4"],
  };
  const focus = focusFromOpening(source);
  assert.deepEqual(focus, {
    name: "Italian Game",
    eco: "C50",
    moves: ["e4", "e5", "Nf3", "Nc6", "Bc4"],
  });
  focus.moves.push("d3");
  assert.equal(source.moves.length, 5);

  assert.equal(focusFromOpening(null), null);
  assert.equal(focusFromOpening({ name: "Italian Game", eco: "C50", moves: [] }), null);
  assert.equal(focusFromOpening({ name: "Italian Game", eco: "C50", moves: [""] }), null);
  assert.equal(focusFromOpening({ name: "", eco: "C50", moves: ["e4"] }), null);
  assert.equal(focusFromOpening({ name: "Italian Game", eco: "", moves: ["e4"] }), null);
  assert.equal(focusFromOpening({ name: "Italian Game", eco: "C50", moves: "e4" }), null);
});

test("openingProgress follows the selected line and reports the next move and side", () => {
  const start = openingProgress(italian, [], "w");
  assert.deepEqual(start, {
    status: "on-line",
    matched: 0,
    total: 5,
    suggestedMove: "e4",
    suggestedColor: "w",
    deviation: null,
  });

  const afterE4 = openingProgress(italian, ["e4"], "w");
  assert.equal(afterE4.status, "on-line");
  assert.equal(afterE4.suggestedMove, "e5");
  assert.equal(afterE4.suggestedColor, "b");

  const afterE5 = openingProgress(italian, [{ san: "e4" }, { san: "e5" }], "w");
  assert.equal(afterE5.matched, 2);
  assert.equal(afterE5.suggestedMove, "Nf3");
  assert.equal(afterE5.suggestedColor, "w");

  const afterNf3 = openingProgress(italian, ["e4", "e5", "Nf3"], "w");
  assert.equal(afterNf3.matched, 3);
  assert.equal(afterNf3.suggestedMove, "Nc6");
  assert.equal(afterNf3.suggestedColor, "b");

  const reached = openingProgress(italian, italian.moves, "w");
  assert.deepEqual(reached, {
    status: "reached",
    matched: 5,
    total: 5,
    suggestedMove: null,
    suggestedColor: null,
    deviation: null,
  });

  const continued = openingProgress(italian, [...italian.moves, "Nf6"], "w");
  assert.equal(continued.status, "reached");
  assert.equal(openingProgress(null, ["e4"], "w"), null);
  assert.equal(openingProgress({ name: "x", eco: "x", moves: [] }, ["e4"], "w"), null);
});

test("openingProgress distinguishes opponent and player deviations", () => {
  const opponentDeviation = openingProgress(italian, ["e4", { san: "d5" }], "w");
  assert.equal(opponentDeviation.status, "off-line");
  assert.equal(opponentDeviation.matched, 1);
  assert.equal(opponentDeviation.suggestedMove, null);
  assert.equal(opponentDeviation.suggestedColor, null);
  assert.deepEqual(opponentDeviation.deviation, {
    index: 1,
    expected: "e5",
    played: "d5",
    color: "b",
    byPlayer: false,
  });

  const playerDeviation = openingProgress(italian, ["d4"], "w");
  assert.equal(playerDeviation.status, "off-line");
  assert.deepEqual(playerDeviation.deviation, {
    index: 0,
    expected: "e4",
    played: "d4",
    color: "w",
    byPlayer: true,
  });

  const blackPlayer = openingProgress(italian, ["e4", "c5"], "b");
  assert.equal(blackPlayer.status, "off-line");
  assert.equal(blackPlayer.deviation.byPlayer, true);

  const blackOpponent = openingProgress(italian, ["d4"], "b");
  assert.equal(blackOpponent.status, "off-line");
  assert.equal(blackOpponent.deviation.byPlayer, false);
});

test("directionChoices lists only named book continuations with stable limits", () => {
  const opening = {
    continuations: [
      { san: "Nf6", name: "Two Knights Defense", eco: "C55" },
      { san: "b5", name: null, eco: null },
      { san: "Bc5", name: "Giuoco Piano", eco: "C50" },
      { san: "Nf6", name: "Duplicate", eco: "C55" },
      { san: "Be7", name: "Hungarian Defense", eco: "C50" },
      { san: "d6", name: "Paris Defense", eco: "C50" },
    ],
  };
  assert.deepEqual(directionChoices(opening, 2), [
    { san: "Nf6", name: "Two Knights Defense", eco: "C55" },
    { san: "Bc5", name: "Giuoco Piano", eco: "C50" },
  ]);
  assert.deepEqual(directionChoices(opening), [
    { san: "Nf6", name: "Two Knights Defense", eco: "C55" },
    { san: "Bc5", name: "Giuoco Piano", eco: "C50" },
    { san: "Be7", name: "Hungarian Defense", eco: "C50" },
    { san: "d6", name: "Paris Defense", eco: "C50" },
  ]);
  assert.equal(MAX_DIRECTIONS, 8);
  assert.deepEqual(directionChoices(opening, 0).length, 4);
  assert.deepEqual(directionChoices(null), []);
  assert.deepEqual(directionChoices({ continuations: "bad" }), []);
  assert.deepEqual(directionChoices({ continuations: [{ san: "e4" }] }), []);
});

test("focusFromDirection builds a new target from the played line", () => {
  const log = [{ san: "e4" }, { san: "e5" }, { san: "Nf3" }];
  assert.deepEqual(
    focusFromDirection(log, { san: "Nc6", name: "Italian Game", eco: "C50" }),
    { name: "Italian Game", eco: "C50", moves: ["e4", "e5", "Nf3", "Nc6"] },
  );
  assert.equal(focusFromDirection(log, null), null);
  assert.equal(focusFromDirection(log, { san: "", name: "Italian Game", eco: "C50" }), null);
  assert.equal(focusFromDirection(log, { san: "Nc6", name: "", eco: "C50" }), null);
  assert.equal(focusFromDirection(log, { san: "Nc6", name: "Italian Game", eco: "" }), null);
});

test("legalMoveBySan accepts legal SAN and rejects unknown moves", () => {
  const chess = new Chess();
  assert.equal(legalMoveBySan(chess, "e4")?.san, "e4");
  assert.equal(legalMoveBySan(chess, "Nf3")?.san, "Nf3");
  assert.equal(legalMoveBySan(chess, "e5"), null);
  assert.equal(legalMoveBySan(chess, ""), null);
  assert.equal(legalMoveBySan(null, "e4"), null);
});
