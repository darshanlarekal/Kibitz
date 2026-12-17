import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { Chess } from "chess.js";

const guideSource = await readFile(new URL("../extension/opening-guide.js", import.meta.url), "utf8");
const overlayScripts = {
  lichess: await readFile(new URL("../overlay.js", import.meta.url), "utf8"),
  "chess.com": await readFile(new URL("../extension/chesscom-overlay.js", import.meta.url), "utf8"),
};

const BOOK_TSV = [
  "B00\tKing's Pawn Game\te4\tposition-start-b w KQkq -\te2e4",
  "A40\tQueen's Pawn Game\td4\tposition-start-d w KQkq -\td2d4",
  "C50\tItalian Game\te4 e5 Nf3 Nc6 Bc4\tposition-one w KQkq -\te2e4 e7e5 g1f3 b8c6 f1c4",
  "C50\tItalian Game: Giuoco Piano\te4 e5 Nf3 Nc6 Bc4 Bc5\tposition-two w KQkq -\te2e4 e7e5 g1f3 b8c6 f1c4 f8c5",
  "C55\tItalian Game: Two Knights Defense\te4 e5 Nf3 Nc6 Bc4 Nf6\tposition-three w KQkq -\te2e4 e7e5 g1f3 b8c6 f1c4 g8f6",
  "B20\tSicilian Defense\te4 c5\tposition-four b KQkq -\te2e4 c7c5",
  "B27\tSicilian Defense\te4 c5 Nf3\tposition-five b KQkq -\te2e4 c7c5 g1f3",
  "B01\tScandinavian Defense\te4 d5\tposition-six b KQkq -\te2e4 d7d5",
  "B01\tScandinavian Defense: Mieses-Kotrč Variation\te4 d5 exd5 Qxd5\tposition-seven w KQkq -\te2e4 d7d5 e4d5 d8d5",
].join("\n");

const ITALIAN = {
  name: "Italian Game",
  eco: "C50",
  moves: ["e4", "e5", "Nf3", "Nc6", "Bc4"],
  ucis: ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4"],
};
const TYPE_CLASS = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve));
};

class Element extends EventTarget {
  children = [];
  style = {};
  dataset = {};
  attributes = new Map();
  classList = { toggle() {} };
  parent = null;
  id = "";
  className = "";
  textContent = "";
  hidden = false;
  value = "";
  title = "";
  href = "";
  styleText = "";

  constructor(tagName = "div") {
    super();
    this.tagName = tagName;
  }

  setAttribute(name, value) {
    const text = String(value);
    this.attributes.set(name, text);
    if (name === "class") this.className = text;
    else if (name === "style") this.styleText = text;
    else if (name === "id") this.id = text;
    else if (name === "href") this.href = text;
  }

  getAttribute(name) {
    if (name === "class") return this.className;
    if (name === "style") return this.styleText;
    if (name === "id") return this.id || null;
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  append(...children) {
    for (const child of children) {
      if (child && typeof child === "object") child.parent = this;
      this.children.push(child);
    }
  }

  appendChild(child) {
    this.append(child);
    return child;
  }

  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index !== -1) this.children.splice(index, 1);
    if (child) child.parent = null;
    return child;
  }

  remove() {
    this.parent?.removeChild(this);
  }

  get firstChild() { return this.children[0]; }
  get options() { return this.children.filter((child) => child?.tagName === "option"); }
  add(option) { this.append(option); }
  replaceChildren(...children) {
    for (const child of this.children) if (child && typeof child === "object") child.parent = null;
    this.children = [];
    this.append(...children);
  }

  querySelectorAll(selector) {
    if (selector.startsWith(":scope > ")) {
      const rest = selector.slice(9);
      return this.children.filter((child) => child && matchesSelector(child, rest));
    }
    const parts = selector.trim().split(/\s+/);
    const nodes = [];
    const walk = (node) => {
      for (const child of node.children || []) {
        if (matchesPath(child, parts)) nodes.push(child);
        if (child && child.children) walk(child);
      }
    };
    walk(this);
    return nodes;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class Option extends Element {
  constructor(text, value) {
    super("option");
    this.textContent = text;
    this.value = value;
  }
}

function matchesSelector(node, selector) {
  if (!node || typeof node !== "object") return false;
  if (selector.startsWith("#")) return node.id === selector.slice(1);
  if (selector.includes("[")) {
    const match = /^([a-z]+)?\[value="(.*)"\]$/.exec(selector);
    return Boolean(match) && (!match[1] || node.tagName === match[1]) && node.value === match[2];
  }
  if (selector.startsWith(".")) {
    return String(node.className || "").split(/\s+/).includes(selector.slice(1));
  }
  if (selector.includes(".")) {
    const [tag, cls] = selector.split(".");
    return node.tagName === tag && String(node.className || "").split(/\s+/).includes(cls);
  }
  return node.tagName === selector;
}

function matchesPath(node, parts) {
  if (!matchesSelector(node, parts[parts.length - 1])) return false;
  let index = parts.length - 2;
  let current = node.parent;
  while (index >= 0 && current) {
    if (matchesSelector(current, parts[index])) index--;
    current = current.parent;
  }
  return index < 0;
}

function makePiece(site, piece) {
  const file = piece.square.charCodeAt(0) - 97;
  const rank = Number(piece.square[1]) - 1;
  const element = new Element("piece");
  if (site === "lichess") {
    element.className = `${piece.color === "w" ? "white" : "black"} ${TYPE_CLASS[piece.type]}`;
    element.setAttribute("style", `translate(${file * 64}px, ${(7 - rank) * 64}px)`);
  } else {
    element.className = `piece ${piece.color}${piece.type} square-${file + 1}${rank + 1}`;
  }
  return element;
}

function makePage(site, { fen, moves, openingFocus }) {
  const lichess = site === "lichess";
  const body = new Element("body");
  const head = new Element("head");
  const chess = new Chess(fen);
  const pieces = chess.board().flat().filter(Boolean).map((piece) => makePiece(site, piece));
  const moveEls = moves.map((san) => {
    const element = new Element("move");
    element.textContent = san;
    element.classList = { contains: () => false };
    return element;
  });
  const board = {
    isConnected: true,
    parentElement: body,
    getBoundingClientRect: () => ({ width: 512, height: 512 }),
    classList: { contains: () => false },
    closest: (selector) => lichess && selector === ".cg-wrap"
      ? { classList: { contains: () => false } } : null,
    querySelector: () => null,
    querySelectorAll(selector) {
      if (selector === (lichess ? "piece" : ".piece")) return pieces;
      return [];
    },
  };
  const document = {
    body,
    head,
    addEventListener() {},
    createElement: (tag) => new Element(tag),
    createElementNS: (_namespace, tag) => new Element(tag),
    getElementById(id) {
      const find = (node) => {
        if (node.id === id) return node;
        for (const child of node.children || []) {
          const match = find(child);
          if (match) return match;
        }
        return null;
      };
      return find(head) || find(body);
    },
    querySelectorAll(selector) {
      if (selector === (lichess ? "cg-board" : "wc-chess-board, chess-board")) return [board];
      if (selector === "move" || selector.includes("main-line-ply")) return moveEls;
      return body.querySelectorAll(selector);
    },
    querySelector(selector) {
      if (selector.includes(",")) return null;
      return body.querySelector(selector);
    },
  };
  const listeners = [];
  const data = {
    "kibitz.config": { engine: "lite", depth: 12, multiPv: 1, openingFocus },
  };
  const storage = {
    local: {
      get(key, done) { done({ [key]: data[key] }); },
      set(values) {
        Object.assign(data, values);
        for (const listener of listeners) listener({ "kibitz.config": { newValue: data["kibitz.config"] } }, "local");
      },
    },
    onChanged: { addListener(listener) { listeners.push(listener); } },
  };
  const env = {
    location: new URL(lichess ? "https://lichess.org/board" : "https://www.chess.com/play/computer"),
    URL,
    URLSearchParams,
    chrome: { storage },
    document,
    localStorage: { getItem: () => null, setItem() {} },
    Option,
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ position: "relative", display: "block" }),
    setInterval: () => 0,
    clearInterval() {},
    __kibitzOpeningBookText: BOOK_TSV,
  };
  runInNewContext(guideSource, env);
  runInNewContext(overlayScripts[site], env);
  return { env, body, storage, data, board, document };
}

for (const site of ["lichess", "chess.com"]) {
  test(`${site}: opening focus shows an on-line guide and draws a book arrow`, async () => {
    const page = makePage(site, { fen: new Chess().fen(), moves: [], openingFocus: ITALIAN });
    await flush();
    const panel = page.body.querySelector(".kibitz-panel");
    const card = panel.querySelector(".kibitz-opening");
    assert.equal(card.hidden, false);
    assert.equal(panel.querySelector(".kibitz-opening-title").textContent, "C50 · Italian Game");
    assert.match(panel.querySelector(".kibitz-opening-warning").textContent, /Unrated games only/);
    assert.equal(panel.querySelector(".kibitz-opening-status").textContent, "On line · Play e4 (0/5)");
    assert.equal(panel.querySelector(".kibitz-opening-choices").children.length, 0);

    page.env.__kibitzOverlay.draw({ turn: "w", eval: null });
    const svg = page.body.querySelector("svg.kibitz-overlay");
    const bookPaths = svg.children.filter((child) => child.getAttribute("data-kibitz-book-arrow") === "1");
    assert.ok(bookPaths.length > 0);
    assert.ok(bookPaths.some((path) => String(path.getAttribute("stroke-dasharray")).includes("0.16 0.08")));

    page.env.__kibitzOverlay.draw({
      turn: "w",
      lines: [{ uci: "e2e4", san: "e4", text: "+0.3", rank: 1 }],
    });
    const hintIndex = svg.children.findIndex((child) => child.getAttribute("stroke") === "#94c74e");
    const bookIndex = svg.children.findIndex((child) => child.getAttribute("data-kibitz-book-arrow") === "1");
    assert.ok(hintIndex >= 0);
    assert.ok(bookIndex > hintIndex);
  });

  test(`${site}: opening focus lists directions after a deviation and applies a chosen direction`, async () => {
    const chess = new Chess();
    chess.move("e4");
    chess.move("c5");
    const page = makePage(site, { fen: chess.fen(), moves: ["e4", "c5"], openingFocus: ITALIAN });
    await flush();
    const panel = page.body.querySelector(".kibitz-panel");
    assert.equal(panel.querySelector(".kibitz-opening-title").textContent, "C50 · Italian Game");
    assert.equal(panel.querySelector(".kibitz-opening-status").textContent,
      "Opponent left the line · B20 · Sicilian Defense");
    const choices = panel.querySelector(".kibitz-opening-choices");
    assert.ok(choices.children.length > 0);
    const nf3 = choices.children.find((button) => button.textContent.startsWith("Nf3 · B27"));
    assert.ok(nf3);
    nf3.dispatchEvent(new Event("click"));
    await flush();

    const saved = page.data["kibitz.config"];
    assert.equal(saved.openingFocus.name, "Sicilian Defense");
    assert.equal(saved.openingFocus.eco, "B27");
    assert.deepEqual(JSON.parse(JSON.stringify(saved.openingFocus.moves)), ["e4", "c5", "Nf3"]);
    assert.deepEqual(JSON.parse(JSON.stringify(saved.openingFocus.ucis)), ["e2e4", "c7c5", "g1f3"]);
    assert.equal(panel.querySelector(".kibitz-opening-title").textContent, "B27 · Sicilian Defense");
    assert.equal(panel.querySelector(".kibitz-opening-status").textContent, "On line · Play Nf3 (2/3)");

    panel.querySelector(".kibitz-opening-clear").dispatchEvent(new Event("click"));
    await flush();
    assert.equal(page.data["kibitz.config"].openingFocus, null);
    const cleared = panel.querySelector(".kibitz-opening");
    assert.equal(cleared.hidden, false);
    assert.equal(panel.querySelector(".kibitz-opening-title").textContent, "B20 · Sicilian Defense");
    assert.equal(panel.querySelector(".kibitz-opening-status").textContent,
      "Choose an opening compatible with your moves:");
    assert.equal(panel.querySelector(".kibitz-opening-clear").hidden, true);
    assert.ok(panel.querySelector(".kibitz-opening-choices").children.some((button) =>
      button.textContent.startsWith("B27 · Sicilian Defense")
    ));
  });

  test(`${site}: without a focus, the overlay lists named openings from the current position`, async () => {
    const page = makePage(site, { fen: new Chess().fen(), moves: [], openingFocus: null });
    await flush();
    const panel = page.body.querySelector(".kibitz-panel");
    const card = panel.querySelector(".kibitz-opening");
    assert.equal(card.hidden, false);
    assert.equal(panel.querySelector(".kibitz-opening-title").textContent, "Openings");
    assert.match(panel.querySelector(".kibitz-opening-warning").textContent, /Unrated games only/);
    assert.equal(panel.querySelector(".kibitz-opening-status").textContent,
      "Choose an opening compatible with your moves:");
    assert.equal(panel.querySelector(".kibitz-opening-clear").hidden, true);
    const choices = panel.querySelector(".kibitz-opening-choices");
    const names = choices.children.map((button) => button.textContent);
    assert.ok(names.some((text) => text.includes("B00 · King's Pawn Game — e4")));
    assert.ok(names.some((text) => text.includes("A40 · Queen's Pawn Game — d4")));
    const search = panel.querySelector(".kibitz-opening-search");
    assert.equal(search.hidden, false);
    choices.children.find((button) => button.textContent.startsWith("B00 · King's Pawn Game"))
      .dispatchEvent(new Event("click"));
    await flush();
    const saved = page.data["kibitz.config"];
    assert.equal(saved.openingFocus.eco, "B00");
    assert.deepEqual(JSON.parse(JSON.stringify(saved.openingFocus.moves)), ["e4"]);
    assert.equal(panel.querySelector(".kibitz-opening-title").textContent, "B00 · King's Pawn Game");
    assert.equal(panel.querySelector(".kibitz-opening-clear").hidden, false);
    assert.equal(search.hidden, true);
  });

  test(`${site}: the in-game chooser lists continuations from the current position`, async () => {
    const chess = new Chess();
    chess.move("e4");
    chess.move("c5");
    const page = makePage(site, { fen: chess.fen(), moves: ["e4", "c5"], openingFocus: null });
    await flush();
    const panel = page.body.querySelector(".kibitz-panel");
    assert.equal(panel.querySelector(".kibitz-opening-title").textContent, "B20 · Sicilian Defense");
    assert.equal(panel.querySelector(".kibitz-opening-status").textContent,
      "Choose an opening compatible with your moves:");
    page.env.__kibitzOverlay.draw({ turn: "w", eval: null });
    const choices = panel.querySelector(".kibitz-opening-choices");
    assert.ok(choices.children.some((button) =>
      button.textContent === "B27 · Sicilian Defense — e4 c5 Nf3"));
    choices.children.find((button) => button.textContent.startsWith("B27 · Sicilian Defense"))
      .dispatchEvent(new Event("click"));
    await flush();
    assert.equal(page.data["kibitz.config"].openingFocus.eco, "B27");
    assert.equal(panel.querySelector(".kibitz-opening-title").textContent, "B27 · Sicilian Defense");
    assert.equal(panel.querySelector(".kibitz-opening-status").textContent, "On line · Play Nf3 (2/3)");
    const bookPaths = page.body.querySelector("svg.kibitz-overlay").children
      .filter((child) => child.getAttribute("data-kibitz-book-arrow") === "1");
    assert.ok(bookPaths.length > 0);
  });

  test(`${site}: a continuation named only deeper in the book is selectable`, async () => {
    const chess = new Chess();
    chess.move("e4");
    chess.move("d5");
    const page = makePage(site, { fen: chess.fen(), moves: ["e4", "d5"], openingFocus: null });
    await flush();
    const panel = page.body.querySelector(".kibitz-panel");
    assert.equal(panel.querySelector(".kibitz-opening-title").textContent, "B01 · Scandinavian Defense");
    assert.equal(panel.querySelector(".kibitz-opening-status").textContent,
      "Choose an opening compatible with your moves:");
    const choices = panel.querySelector(".kibitz-opening-choices");
    const names = choices.children.map((button) => button.textContent);
    assert.ok(names.some((text) => text === "B01 · Scandinavian Defense — e4 d5"));
    const mainLine = choices.children.find((button) =>
      button.textContent.startsWith("B01 · Scandinavian Defense: Mieses-Kotrč Variation"));
    assert.ok(mainLine);
    assert.match(mainLine.textContent, /e4 d5 exd5 Qxd5$/);
    mainLine.dispatchEvent(new Event("click"));
    await flush();
    const saved = page.data["kibitz.config"].openingFocus;
    assert.equal(saved.eco, "B01");
    assert.equal(saved.name, "Scandinavian Defense: Mieses-Kotrč Variation");
    assert.deepEqual(JSON.parse(JSON.stringify(saved.moves)), ["e4", "d5", "exd5", "Qxd5"]);
    assert.deepEqual(JSON.parse(JSON.stringify(saved.ucis)), ["e2e4", "d7d5", "e4d5", "d8d5"]);
    assert.equal(panel.querySelector(".kibitz-opening-status").textContent, "On line · Play exd5 (2/4)");
    page.env.__kibitzOverlay.draw({ turn: "w", eval: null });
    const bookPaths = page.body.querySelector("svg.kibitz-overlay").children
      .filter((child) => child.getAttribute("data-kibitz-book-arrow") === "1");
    assert.ok(bookPaths.length > 0);
  });

  test(`${site}: a player can choose an opening line while the opponent is to move`, async () => {
    const chess = new Chess();
    chess.move("e4");
    const page = makePage(site, { fen: chess.fen(), moves: ["e4"], openingFocus: null });
    await flush();
    const panel = page.body.querySelector(".kibitz-panel");
    assert.equal(panel.querySelector(".kibitz-opening-title").textContent, "B00 · King's Pawn Game");
    assert.equal(panel.querySelector(".kibitz-opening-status").textContent,
      "Opponent to move · choose an opening plan:");
    const choices = panel.querySelector(".kibitz-opening-choices");
    const names = choices.children.map((button) => button.textContent);
    assert.ok(names.every((text) => / — e4\b/.test(text)));
    const sicilian = choices.children.find((button) => button.textContent.startsWith("B20 · Sicilian Defense"));
    assert.ok(sicilian);
    sicilian.dispatchEvent(new Event("click"));
    await flush();
    const saved = page.data["kibitz.config"];
    assert.equal(saved.openingFocus.eco, "B20");
    assert.equal(saved.openingFocus.name, "Sicilian Defense");
    assert.deepEqual(JSON.parse(JSON.stringify(saved.openingFocus.moves)), ["e4", "c5"]);
    assert.equal(panel.querySelector(".kibitz-opening-title").textContent, "B20 · Sicilian Defense");
    assert.equal(panel.querySelector(".kibitz-opening-status").textContent, "On line · Wait for c5 (1/2)");
    assert.equal(panel.querySelector(".kibitz-opening-choices").children.length, 0);

    chess.move("c5");
    const after = makePage(site, { fen: chess.fen(), moves: ["e4", "c5"], openingFocus: saved.openingFocus });
    await flush();
    const afterPanel = after.body.querySelector(".kibitz-panel");
    assert.equal(afterPanel.querySelector(".kibitz-opening-title").textContent, "B20 · Sicilian Defense");
    assert.equal(afterPanel.querySelector(".kibitz-opening-status").textContent,
      "Line complete · B20 · Sicilian Defense");
    assert.ok(afterPanel.querySelector(".kibitz-opening-choices").children.some((button) =>
      button.textContent.startsWith("Nf3 · B27")
    ));
  });

  test(`${site}: opening search filters plans compatible with the played moves`, async () => {
    const chess = new Chess();
    chess.move("e4");
    chess.move("c5");
    const page = makePage(site, { fen: chess.fen(), moves: ["e4", "c5"], openingFocus: null });
    await flush();
    const panel = page.body.querySelector(".kibitz-panel");
    const search = panel.querySelector(".kibitz-opening-search");
    const choices = panel.querySelector(".kibitz-opening-choices");
    assert.equal(search.hidden, false);
    assert.ok(choices.children.length >= 2);
    assert.ok(choices.children.every((button) => button.textContent.includes("Sicilian Defense")));
    assert.ok(choices.children.every((button) => !button.textContent.startsWith("A40")));

    search.value = "italian";
    search.dispatchEvent(new Event("input"));
    await flush();
    assert.equal(choices.children.length, 0);
    assert.match(panel.querySelector(".kibitz-opening-note").textContent,
      /No compatible openings match that search/);

    search.value = "B27";
    search.dispatchEvent(new Event("input"));
    await flush();
    assert.equal(choices.children.length, 1);
    assert.match(choices.children[0].textContent, /^B27 · Sicilian Defense — e4 c5 Nf3$/);
    choices.children[0].dispatchEvent(new Event("click"));
    await flush();
    assert.equal(search.value, "");
    assert.equal(search.hidden, true);
    assert.equal(page.data["kibitz.config"].openingFocus.eco, "B27");
  });
}
