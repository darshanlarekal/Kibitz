import assert from "node:assert/strict";
import test from "node:test";
import { Chess } from "chess.js";
import { Study, studyPgn } from "../study.js";

test("allowing mate in one is not an improvement over a large material deficit", () => {
  for (const [fen, move, response, cp, mate] of [
    ["2brkbn1/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQ - 3 3", "Nf6", "Qxf7#", 1450, 1],
    ["rnb1k1nr/pppp1ppp/8/2b1p3/4P2q/2N5/PPPP1PPP/2BRKBN1 w - - 3 4", "Nf3", "Qxf2#", -3400, -1],
  ]) {
    const study = new Study(new Chess(fen));
    study.play(move);
    study.gradeCurrent({ whiteCp: cp }, { whiteMate: mate });
    assert.equal(study.current.quality, "blunder");
    assert.equal(study.current.loss, null);
    study.play(response);
    assert.equal(study.chess.isCheckmate(), true);
    study.gradeCurrent({ whiteMate: mate }, { whiteResult: mate });
    assert.equal(study.current.quality, "best");
    const exported = studyPgn(fen, study.log);
    assert.ok(exported.includes(`${move} {Blunder.}`));
    assert.ok(exported.includes(`${response} {Best.}`));
  }
});

test("mate outranks material; losing it or shortening the opponent's mate is costly", () => {
  const study = new Study(new Chess());
  study.play("e4");
  for (const [before, after, expected] of [
    [{ whiteCp: 2300 }, { whiteMate: 12 }, "best"],
    [{ whiteMate: 12 }, { whiteCp: 2300 }, "blunder"],
    [{ whiteMate: -8 }, { whiteMate: -1 }, "blunder"],
    [{ whiteMate: -8 }, { whiteResult: 0 }, "best"],
    [{ whiteMate: 2 }, { whiteResult: 0 }, "blunder"],
    [{ whiteMate: 2 }, { whiteMate: 1 }, "best"],
    [{ whiteMate: 2, bestUci: "e2e4" }, { whiteMate: 3 }, "best"],
  ]) {
    study.gradeCurrent(before, after);
    assert.equal(study.current.quality, expected);
    assert.equal(study.current.loss, null);
  }
});

test("centipawn losses retain exact grade boundaries above 15 pawns and on draws", () => {
  const study = new Study(new Chess());
  study.play("e4");
  for (const [loss, expected] of [[14, "best"], [15, "good"], [45, "inaccuracy"], [90, "mistake"], [220, "blunder"]]) {
    study.gradeCurrent({ whiteCp: 2345 }, { whiteCp: 2345 - loss });
    assert.equal(study.current.quality, expected);
    assert.equal(study.current.loss, loss / 100);
  }
  study.play("e5");
  study.gradeCurrent({ whiteCp: -160 }, { whiteResult: 0 });
  assert.equal(study.current.quality, "mistake");
  assert.equal(study.current.loss, 1.6);
  study.gradeCurrent({ whiteCp: -160, bestUci: "e7e5" }, { whiteCp: 0 });
  assert.equal(study.current.quality, "best");
});
