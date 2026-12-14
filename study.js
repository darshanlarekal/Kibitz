import { Chess } from "chess.js";

export const QUALITY = {
  best: { label: "Best", glyph: "!", tone: "best" },
  good: { label: "Good", glyph: "✓", tone: "good" },
  inaccuracy: { label: "Inaccuracy", glyph: "?!", tone: "inaccuracy" },
  mistake: { label: "Mistake", glyph: "?", tone: "mistake" },
  blunder: { label: "Blunder", glyph: "??", tone: "blunder" },
};

export class Study {
  log = [];
  ply = 0;

  constructor(chess) {
    this.chess = chess;
  }

  get current() {
    return this.log[this.ply - 1];
  }

  play(input) {
    const number = this.chess.moveNumber();
    const { from, to, promotion, lan, san, before, color } = this.chess.move(input);
    // Validate first. An illegal move or replaying the same move must not erase the continuation.
    if (this.log[this.ply]?.lan !== lan) {
      this.log.length = this.ply;
      this.log.push({ number, from, to, promotion, lan, san, before, color, quality: null, loss: null, bestSan: null });
    }
    this.ply++;
  }

  pendingAt(depth) {
    const record = this.current;
    if (!record || (record.quality && record.depth === depth)) return null;
    record.depth = depth;
    record.quality = record.loss = record.bestSan = null;
    record.enginePick = false;
    return record;
  }

  seek(ply) {
    if (!Number.isInteger(ply) || ply < 0 || ply > this.log.length || ply === this.ply) return false;
    // Loading a FEN snapshot here would lose the game's repetition history.
    while (this.ply > ply) {
      this.chess.undo();
      this.ply--;
    }
    while (this.ply < ply) {
      this.chess.move(this.log[this.ply]);
      this.ply++;
    }
    return true;
  }

  reset() {
    this.chess.reset();
    this.log.length = this.ply = 0;
  }
}

export function studyPgn(startFen, log, ply = log.length) {
  // Keep comments and result tags off the live board, especially across undo.
  const game = new Chess(startFen);
  for (let i = 0; i < ply; i++) {
    const { san, quality, bestSan } = log[i];
    game.move(san, { strict: true });
    if (!quality) continue;
    const alternative = bestSan && bestSan !== san ? ` Engine pick: ${bestSan}.` : "";
    game.setComment(`${QUALITY[quality].label}.${alternative}`);
  }

  game.setHeader("Event", "Kibitz study");
  if (game.isCheckmate()) game.setHeader("Result", game.turn() === "w" ? "0-1" : "1-0");
  else if (game.isDraw()) game.setHeader("Result", "1/2-1/2");

  // chess.js 1.4's maxWidth can join a move to the next number ("Nc62.").
  // Wrap the unbroken token stream instead, keeping each coach comment together.
  // With no moves, chess.js separates the result from the tags with "\n " instead of "\n\n".
  const [headers, moves] = game.pgn().split(/\n\s+/, 2);
  const text = moves.replace(/^(\d+)\. \.\.\. /, "$1... ");
  let pgn = headers + "\n";
  let width = 0;
  for (const token of text.match(/\{[^}]*\}|\S+/g)) {
    const wrap = width === 0 || width + 1 + token.length > 79;
    pgn += (wrap ? "\n" : " ") + token;
    width = (wrap ? 0 : width + 1) + token.length;
  }
  return pgn + "\n";
}
