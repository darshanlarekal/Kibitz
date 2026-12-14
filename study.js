import { Chess } from "chess.js";
import { playableFen } from "./hint.js";

export const QUALITY = {
  best: { label: "Best", glyph: "!", tone: "best" },
  good: { label: "Good", glyph: "✓", tone: "good" },
  inaccuracy: { label: "Inaccuracy", glyph: "?!", tone: "inaccuracy" },
  mistake: { label: "Mistake", glyph: "?", tone: "mistake" },
  blunder: { label: "Blunder", glyph: "??", tone: "blunder" },
};

export const PGN_RESULTS = Object.freeze(["1/2-1/2", "1-0", "0-1", "*"]);

export function boardResult(chess) {
  if (chess.isCheckmate()) return chess.turn() === "w" ? "0-1" : "1-0";
  if (chess.isDraw()) return "1/2-1/2";
  return null;
}

export class Study {
  log = [];
  ply = 0;

  static fromLink(params) {
    const fen = params.get("fen")?.trim() || undefined;
    let chess;
    try {
      // Check rights and en passant before chess.js normalizes the position.
      if (fen && !playableFen(fen)) throw new Error("invalid position");
      chess = new Chess(fen);
    } catch {
      return { study: new Study(new Chess()), error: "Invalid ?fen= parameter in URL; loaded starting position." };
    }

    const study = new Study(chess);
    const moves = params.get("moves");
    if (moves) {
      for (const san of moves.split(",")) {
        try {
          if (chess.isGameOver()) throw new Error("game over");
          study.play(san.trim(), { strict: true });
          // Even strict chess.js permits a null move for analysis.
          if (study.current.san === "--") throw new Error("skipped turn");
        } catch {
          return { study: new Study(new Chess(fen)), error: "Invalid move list in URL; loaded the starting position." };
        }
      }
    }
    return { study, error: null };
  }

  constructor(chess) {
    this.chess = chess;
  }

  get current() {
    return this.log[this.ply - 1];
  }

  play(input, options) {
    const number = this.chess.moveNumber();
    const { from, to, promotion, lan, san, before, color } = this.chess.move(input, options);
    // Validate first. An illegal move or replaying the same move must not erase the continuation.
    if (this.log[this.ply]?.lan !== lan) {
      // A resignation or agreed draw belongs only to the original end of the line.
      if (this.current?.result) delete this.current.result;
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

  gradeCurrent(before, after) {
    const record = this.current;
    const sign = record.color === "w" ? 1 : -1;
    record.enginePick = record.lan === before.bestUci;

    // Forced results outrank every centipawn score. Mate distance isn't a pawn loss.
    const winnerBefore = Math.sign(before.whiteMate ?? 0);
    const winnerAfter = after.whiteResult ?? Math.sign(after.whiteMate ?? 0);
    if (winnerBefore || winnerAfter) {
      record.loss = null;
      if (record.enginePick || after.whiteResult) {
        record.quality = "best";
      } else if (winnerBefore !== winnerAfter) {
        record.quality = (winnerBefore - winnerAfter) * sign > 0 ? "blunder" : "best";
      } else {
        const delay = (after.whiteMate - before.whiteMate) * sign;
        record.quality = delay > 2 ? "blunder" : delay > 0 ? "mistake" : "best";
      }
      return;
    }

    const loss = Math.max(0, (before.whiteCp - (after.whiteCp ?? 0)) * sign);
    record.loss = loss / 100;
    if (record.enginePick || loss < 15) record.quality = "best";
    else if (loss < 45) record.quality = "good";
    else if (loss < 90) record.quality = "inaccuracy";
    else if (loss < 220) record.quality = "mistake";
    else record.quality = "blunder";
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
  const result = boardResult(game) ?? (ply === log.length ? log.at(-1)?.result : null);
  if (result) game.setHeader("Result", result);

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
