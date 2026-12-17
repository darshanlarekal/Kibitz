import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { Chess } from "chess.js";

const SITES = {
  lichess: {
    script: await readFile(new URL("../overlay.js", import.meta.url), "utf8"),
    live: "/board",
    review: "/analysis/123",
  },
  "chess.com": {
    script: await readFile(new URL("../extension/chesscom-overlay.js", import.meta.url), "utf8"),
    live: "/play/computer",
    review: "/analysis/game/live/123",
  },
};

const typeClass = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };

function boardFen(placement, turn, enPassant = "-") {
  return `${placement} ${turn} - ${enPassant} 0 1`;
}

function makeBoard(site, placement, { flipped = false, lastMove = [], coordinatesRank = null } = {}) {
  const lichess = site === "lichess";
  let dragging = null;

  // Lichess positions pieces in screen pixels. Chess.com uses absolute square classes.
  function element(square, piece) {
    const file = "abcdefgh".indexOf(square[0]);
    const rank = Number(square[1]) - 1;
    const x = flipped ? 7 - file : file;
    const y = flipped ? rank : 7 - rank;
    const name = lichess
      ? piece ? `${piece.color === "w" ? "white" : "black"} ${typeClass[piece.type]}` : "last-move"
      : `${piece ? `piece ${piece.color}${piece.type}` : "highlight"} square-${file + 1}${rank + 1}`;
    return {
      getAttribute: (key) => key === "style" ? `translate(${x * 64}px, ${y * 64}px)` : name,
      getClientRects: () => [{}],
    };
  }

  return {
    isConnected: true,
    parentElement: { querySelector: (selector) => selector.includes("kibitz") ? {} : null },
    getBoundingClientRect: () => ({ width: 512, height: 512 }),
    classList: { contains: (name) => !lichess && name === "flipped" && flipped },
    closest: (selector) => lichess && selector === ".cg-wrap"
      ? { classList: { contains: (name) => name === "orientation-black" && flipped } } : null,
    querySelector(selector) {
      if (selector === (lichess ? "piece.dragging" : ".piece.dragging")) return dragging;
      if (!lichess && selector === ".coordinates text" && coordinatesRank) return { textContent: coordinatesRank };
      return null;
    },
    querySelectorAll(selector) {
      if (selector === (lichess ? "piece" : ".piece")) {
        return new Chess(boardFen(placement, "w")).board().flat().filter(Boolean).map((piece) => element(piece.square, piece));
      }
      if (selector === (lichess ? "square.last-move" : ".highlight")) return lastMove.map((square) => element(square));
      return [];
    },
    setPlacement(next) { placement = next; },
    setLastMove(squares) { lastMove = squares; },
    setDragging(square) { dragging = square; },
  };
}

function makePage(site, path = SITES[site].live) {
  const lichess = site === "lichess";
  const moveSelector = lichess ? "move" : ".play-controller-moveList .node.main-line-ply, .move-list .node.main-line-ply";
  const location = new URL(path, "https://example.test");
  let board;
  let moves = [];
  let notify;
  let now = 1000;
  const env = {
    location, URL, URLSearchParams,
    Date: { now: () => now },
    document: {
      body: {}, addEventListener() {}, getElementById: () => ({}), querySelector: () => null,
      querySelectorAll(selector) {
        if (selector === (lichess ? "cg-board" : "wc-chess-board, chess-board")) return board ? [board] : [];
        return selector === moveSelector ? moves : [];
      },
    },
    MutationObserver: class {
      constructor(callback) { notify = callback; }
      observe() {}
    },
    getComputedStyle: () => ({ display: "block" }),
    setInterval() {},
  };
  runInNewContext(SITES[site].script, env);
  return {
    overlay: env.__kibitzOverlay,
    document: env.document,
    replace(next) {
      if (board) board.isConnected = false;
      board = next;
    },
    navigate(next) { location.pathname = next; },
    setMoves(list, activeIndex = -1) {
      moves = list.map((textContent, index) => ({
        textContent,
        classList: { contains: (name) => name === "active" && index === activeIndex },
        querySelector: () => null,
      }));
    },
    advance(ms) { now += ms; },
    notifyMutation() {
      const selector = lichess ? "cg-board" : "wc-chess-board";
      notify([{ target: { nodeType: 1, closest: (query) => query.includes(selector) ? board : null } }]);
    },
  };
}

function open(site, placement, options = {}) {
  const page = makePage(site, options.path);
  const board = makeBoard(site, placement, options);
  page.replace(board);
  return { page, board, overlay: page.overlay };
}

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR";
const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR";
const AFTER_NF3 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R";
const AFTER_NF6 = "rnbqkb1r/pppppppp/5n2/8/4P3/8/PPPP1PPP/RNBQKBNR";
const AFTER_E5_NF6 = "rnbqkb1r/pppp1ppp/5n2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R";
const D4_NF6 = "rnbqkb1r/pppppppp/5n2/8/3P4/8/PPP1PPPP/RNBQKBNR";
const BISHOP_PIN = "r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R";
const CASTLED = "r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQ1RK1";
const NAJDORF = "rnbqkb1r/1p2pppp/p2p1n2/8/3NP3/2N5/PPP2PPP/R1BQKB1R";
const EP_AFTER_D5 = "rnbqkbnr/1pp1pppp/p7/3pP3/8/8/PPPP1PPP/RNBQKBNR";

for (const site of Object.keys(SITES)) {
  test(`${site}: the optional bar follows the panel score through flips, mate and clearing`, () => {
    const { page, overlay } = open(site, AFTER_E4);
    const fill = { style: {} };
    const odds = { querySelector: (selector) => selector === ".kibitz-odds-bar span" ? fill : {} };
    const bar = { style: {}, firstElementChild: { style: {} } };
    page.document.querySelector = (selector) => {
      if (selector === ".kibitz-panel .kibitz-odds") return odds;
      if (selector === ".kibitz-eval-bar") return bar;
      return null;
    };
    const hint = { turn: "b", eval: { whitePovCp: 100 } };
    overlay.draw(hint);
    assert.equal(bar.hidden, true);
    overlay.configure({ showEvalBar: true });
    overlay.draw(hint);
    assert.equal(bar.hidden, false);
    assert.equal(bar.style.flexDirection, "column-reverse");
    assert.equal(fill.style.width, "59.1%");
    assert.equal(bar.firstElementChild.style.height, fill.style.width);

    page.replace(makeBoard(site, AFTER_E4, { flipped: true }));
    overlay.draw(hint);
    assert.equal(bar.style.flexDirection, "column");
    assert.equal(bar.firstElementChild.style.height, fill.style.width);
    for (const mate of [2, -1]) {
      overlay.draw({ eval: { whitePovMate: mate } });
      assert.equal(bar.firstElementChild.style.height, mate > 0 ? "100.0%" : "0.0%");
    }
    overlay.draw({ eval: null });
    assert.equal(bar.hidden, true);
    overlay.draw(hint);
    overlay.clear();
    assert.equal(bar.hidden, true);
  });

  test(`${site}: reads a changed board and takes the turn from the last move`, () => {
    for (const [placement, lastMove, turn] of [
      [NAJDORF, ["a7", "a6"], "w"],
      [BISHOP_PIN, ["f1", "b5"], "b"],
      [CASTLED, ["e1", "f1", "g1", "h1"], "b"],
    ]) {
      const { overlay } = open(site, placement, { lastMove });
      assert.equal(overlay.position().boardFen, boardFen(placement, turn));
    }
  });

  test(`${site}: en passant follows the last double pawn move through a flip`, () => {
    for (const [placement, lastMove, flipped, turn, target] of [
      [AFTER_E4, ["e2", "e4"], false, "b", "e3"],
      [EP_AFTER_D5, ["d7", "d5"], true, "w", "d6"],
    ]) {
      const { overlay } = open(site, placement, { lastMove, flipped });
      assert.equal(overlay.position().boardFen, boardFen(placement, turn, target));
      assert.equal(overlay.orientation(), flipped);
    }
  });

  test(`${site}: a flipped board keeps the absolute read and coaches the bottom side`, () => {
    const { overlay } = open(site, AFTER_NF6, {
      lastMove: ["g8", "f6"],
      flipped: true,
    });
    assert.equal(overlay.position().boardFen, boardFen(AFTER_NF6, "w"));
    assert.equal(overlay.orientation(), true);
    assert.equal(overlay.coachedColor(), "b");
    assert.equal(overlay.myTurn("b"), true);
    assert.equal(overlay.myTurn("w"), false);

    if (site === "chess.com") {
      const alternate = open(site, AFTER_NF6, {
        lastMove: ["g8", "f6"],
        coordinatesRank: "1",
      });
      assert.equal(alternate.overlay.orientation(), true);
      assert.equal(alternate.overlay.coachedColor(), "b");
      assert.equal(alternate.overlay.position().boardFen, boardFen(AFTER_NF6, "w"));
    }
  });

  test(`${site}: a drag is transient and the settled position replaces the cache`, () => {
    const { page, board, overlay } = open(site, AFTER_E4, { lastMove: ["e2", "e4"] });
    const before = boardFen(AFTER_E4, "b", "e3");
    assert.equal(overlay.position().boardFen, before);

    board.setDragging("g8");
    assert.deepEqual({ ...overlay.position() }, { transient: true });

    board.setDragging(null);
    assert.equal(overlay.position().boardFen, before);

    board.setPlacement(AFTER_NF6);
    board.setLastMove(["g8", "f6"]);
    page.notifyMutation();
    assert.deepEqual({ ...overlay.position() }, { transient: true });

    page.advance(260);
    assert.equal(overlay.position().boardFen, boardFen(AFTER_NF6, "w"));
  });

  test(`${site}: route and board replacement invalidate the cached read`, () => {
    const { page, board, overlay } = open(site, AFTER_E4, { lastMove: ["e2", "e4"] });
    assert.equal(overlay.position().boardFen, boardFen(AFTER_E4, "b", "e3"));

    board.setPlacement(AFTER_NF6);
    board.setLastMove(["g8", "f6"]);
    page.navigate(SITES[site].review);
    assert.equal(overlay.position().boardFen, boardFen(AFTER_NF6, "w"));

    page.replace(makeBoard(site, D4_NF6, { lastMove: ["g8", "f6"] }));
    assert.equal(overlay.position().boardFen, boardFen(D4_NF6, "w"));
  });

  test(`${site}: the move list supplies the turn when no last-move marker is shown`, () => {
    const { page, overlay } = open(site, AFTER_NF3);
    page.setMoves(["e4", "e5", "Nf3"]);
    const result = overlay.position();
    assert.equal(result.boardFen, boardFen(AFTER_NF3, "b"));
    assert.deepEqual([...result.moves], ["e4", "e5", "Nf3"]);
  });

  if (site === "lichess") {
    const obfuscatedMoves = (list, activeIndex) => list.map((san, index) => ({
      textContent: san,
      classList: { contains: (name) => name === "bfCf" && index === activeIndex },
      querySelector: () => null,
    }));

    test("lichess: reads the obfuscated live move list and its active ply", () => {
      const { page, overlay } = open(site, AFTER_NF3, { lastMove: ["g1", "f3"] });
      let moves = obfuscatedMoves(["e4", "e5", "Nf3", "Nf6"], 2);
      const original = page.document.querySelectorAll;
      page.document.querySelectorAll = (selector) => {
        if (selector === "DV2X aux8") return moves;
        if (selector === "aux8, move") return [];
        return original(selector);
      };
      const before = overlay.position();
      assert.equal(before.boardFen, boardFen(AFTER_NF3, "b"));
      assert.deepEqual([...before.moves], ["e4", "e5", "Nf3"]);
      const clock = {
        textContent: "0:07",
        classList: { contains: (name) => name === "rclock-white" },
      };
      const query = page.document.querySelector;
      page.document.querySelector = (selector) =>
        selector === ".rclock.running" ? clock : query.call(page.document, selector);
      assert.equal(overlay.runningClock(), null);

      moves = obfuscatedMoves(["e4", "e5", "Nf3", "Nf6"], 3);
      page.replace(makeBoard(site, AFTER_NF6, { lastMove: ["g8", "f6"] }));
      const after = overlay.position();
      assert.equal(after.boardFen, boardFen(AFTER_NF6, "w"));
      assert.deepEqual([...after.moves], ["e4", "e5", "Nf3", "Nf6"]);
      assert.equal(overlay.runningClock(), clock);
    });

    test("lichess: browsing an earlier move disables the live clock turn", () => {
      const { page, overlay } = open(site, AFTER_NF3, { lastMove: ["g1", "f3"] });
      const clock = {
        textContent: "0:07",
        classList: { contains: (name) => name === "rclock-white" },
      };
      const query = page.document.querySelector;
      page.document.querySelector = (selector) =>
        selector === ".rclock.running" ? clock : query.call(page.document, selector);

      page.setMoves(["e4", "e5", "Nf3", "Nf6"], 2);
      assert.equal(overlay.position().boardFen, boardFen(AFTER_NF3, "b"));
      assert.equal(overlay.runningClock(), null);

      const live = open(site, AFTER_NF6, { lastMove: ["g8", "f6"] });
      const liveQuery = live.page.document.querySelector;
      live.page.document.querySelector = (selector) =>
        selector === ".rclock.running" ? clock : liveQuery.call(live.page.document, selector);
      live.page.setMoves(["e4", "e5", "Nf3", "Nf6"], 3);
      assert.equal(live.overlay.position().boardFen, boardFen(AFTER_NF6, "w"));
      assert.equal(live.overlay.runningClock(), clock);
    });

    test("lichess: returning to the initial position disabled the live clock turn", () => {
      const { page, overlay } = open(site, START);
      const clock = {
        textContent: "0:07",
        classList: { contains: (name) => name === "rclock-white" },
      };
      const query = page.document.querySelector;
      page.document.querySelector = (selector) =>
        selector === ".rclock.running" ? clock : query.call(page.document, selector);
      page.setMoves(["e4", "e5"]);
      assert.equal(overlay.position().boardFen, boardFen(START, "w"));
      assert.equal(overlay.runningClock(), null);
    });
  }

  test(`${site}: review boards do not infer the turn from a disagreeing history`, () => {
    const { page, overlay } = open(site, AFTER_E5_NF6, {
      path: SITES[site].review,
      lastMove: ["g8", "f6"],
    });
    page.setMoves(["e4"]);
    const result = overlay.position();
    assert.equal(result.boardFen, boardFen(AFTER_E5_NF6, "w"));
    assert.deepEqual([...result.moves], ["e4"]);
  });

  test(`${site}: an untouched review board ignores the old move list`, () => {
    const { page, overlay } = open(site, START, { path: SITES[site].review });
    page.setMoves(["e4", "e5"]);
    const result = overlay.position();
    assert.equal(result.boardFen, boardFen(START, "w"));
    assert.deepEqual([...result.moves], []);
  });
}
