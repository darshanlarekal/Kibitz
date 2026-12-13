import { Chess } from "chess.js";

export const QUALITY = {
  best: { label: "Best", glyph: "!", tone: "best" },
  good: { label: "Good", glyph: "✓", tone: "good" },
  inaccuracy: { label: "Inaccuracy", glyph: "?!", tone: "inaccuracy" },
  mistake: { label: "Mistake", glyph: "?", tone: "mistake" },
  blunder: { label: "Blunder", glyph: "??", tone: "blunder" },
};

export function studyPgn(startFen, log) {
  // Keep comments and result tags off the live board, especially across undo.
  const game = new Chess(startFen);
  for (const { san, quality, bestSan } of log) {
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
  const [headers, moves] = game.pgn().split("\n\n");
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
