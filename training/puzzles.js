import { Chess } from "chess.js";
import { playableFen } from "../hint.js";

// The saved line starts at the player's turn and must end on their move.
function solutionFor(item) {
  if (!item) throw new Error("Missing puzzle item.");
  try {
    if (!playableFen(item.before)) throw new Error();
  } catch {
    throw new Error("Invalid puzzle position.");
  }
  const board = new Chess(item.before);
  if (item.color !== board.turn()) throw new Error("Position has the wrong side to move.");
  const moves = board.moves({ verbose: true });
  const played = moves.find(move => move.san === item.san && move.lan === item.lan);
  if (!played) throw new Error("Invalid played move.");
  const best = moves.find(move => move.san === item.bestSan);
  if (!best) throw new Error("Illegal alternative move.");
  if (best.lan !== item.bestUci) throw new Error("Alternative does not match the engine move.");
  if (best === played) throw new Error("The alternative is the played move.");
  if (!Array.isArray(item.pv) || item.pv[0] !== best.san) throw new Error("Missing or inconsistent engine line.");
  const line = item.pv.slice(0, 5);
  try {
    for (const san of line) {
      if (typeof san !== "string" || board.move(san, { strict: true }).san === "--") throw new Error();
    }
  } catch {
    throw new Error("Illegal move in engine line.");
  }
  if (line.length % 2 === 0) line.pop();
  return line;
}

export class Puzzle {
  constructor(item) {
    this.solution = solutionFor(item);
    this.initialFen = item.before;
    this.chess = new Chess(this.initialFen);
    this.index = 0;
    this.revealed = false;
  }

  get done() { return this.index === this.solution.length; }

  play(input) {
    const wrong = { correct: false, reply: null, done: this.done };
    if (this.done) return wrong;
    let attempt;
    try {
      if (typeof input === "string") input = input.trim().replaceAll("0", "O").replace(/\+\+$/, "#");
      else if (input?.promotion) input = { ...input, promotion: input.promotion.toLowerCase() };
      attempt = this.chess.move(input);
    } catch {
      return wrong;
    }
    const expected = this.solution[this.index];
    if (attempt.san !== expected && !(expected.endsWith("#") && this.chess.isCheckmate())) {
      this.chess.undo();
      return wrong;
    }
    this.index++;
    const reply = this.done ? null : this.chess.move(this.solution[this.index++]).san;
    return { correct: true, reply, done: this.done };
  }

  reset() {
    this.chess.load(this.initialFen);
    this.index = 0;
    this.revealed = false;
  }

  reveal() {
    if (this.done) return [];
    const remaining = this.solution.slice(this.index);
    for (const san of remaining) this.chess.move(san);
    this.index = this.solution.length;
    this.revealed = true;
    return remaining;
  }
}

const priority = { tried: 0, revealed: 1, solved: 2 };
const severity = { blunder: 2, mistake: 1 };

export function puzzleQueue(entries) {
  if (!Array.isArray(entries)) throw new TypeError("Puzzle history must be an array.");
  const candidates = [];
  for (const { id, color, report, practice } of entries) {
    for (const item of report.items) {
      if (item.color !== color || item.enginePick || (!severity[item.quality] && !item.missed)) continue;
      // A damaged saved line must not make the remaining games unplayable.
      try { solutionFor(item); } catch { continue; }
      candidates.push({ id, item, status: practice?.[item.ply] ?? null });
    }
  }
  const rank = candidate => priority[candidate.status] ?? 0;
  const loss = item => item.loss ?? Infinity;
  candidates.sort((a, b) => rank(a) - rank(b) ||
    (severity[b.item.quality] ?? 0) - (severity[a.item.quality] ?? 0) || loss(b.item) - loss(a.item));
  const positions = new Set();
  const slots = new Set();
  return candidates.filter(({ id, item }) => {
    const key = `${item.before.split(" ", 4).join(" ")}|${item.bestUci}`;
    const slot = `${id}:${item.ply}`;
    if (positions.has(key) || slots.has(slot)) return false;
    positions.add(key);
    slots.add(slot);
    return true;
  });
}
