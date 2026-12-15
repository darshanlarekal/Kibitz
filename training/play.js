import { Chess } from "chess.js";
import { boardResult, PGN_RESULTS } from "../study.js";

export const PLAY_LEVELS = Object.freeze([
  Object.freeze({ id: "gentle", label: "Gentle", depth: 4 }),
  Object.freeze({ id: "club", label: "Club", depth: 8 }),
  Object.freeze({ id: "sharp", label: "Sharp", depth: 12 }),
  Object.freeze({ id: "master", label: "Master", depth: 16 }),
]);

export const DEFAULT_LEVEL_ID = "club";

export function levelFor(id) {
  if (typeof id === "string") {
    const key = id.trim().toLowerCase();
    const level = PLAY_LEVELS.find(candidate => candidate.id === key);
    if (level) return level;
  }
  const depth = typeof id === "number" || typeof id === "string" && id.trim() !== ""
    ? Number(id)
    : Number.NaN;
  if (Number.isFinite(depth)) {
    const min = PLAY_LEVELS[0].depth;
    const max = PLAY_LEVELS.at(-1).depth;
    const clamped = Math.min(max, Math.max(min, depth));
    return PLAY_LEVELS.reduce((best, level) => (
      Math.abs(level.depth - clamped) < Math.abs(best.depth - clamped) ? level : best
    ));
  }
  return PLAY_LEVELS.find(level => level.id === DEFAULT_LEVEL_ID);
}

export function engineColor(playerColor) {
  if (playerColor === "w") return "b";
  if (playerColor === "b") return "w";
  throw new TypeError(`Unknown color: ${playerColor}`);
}

export function resultFor(chess) {
  return boardResult(chess);
}

export function resignResult(playerColor) {
  if (playerColor === "w") return "0-1";
  if (playerColor === "b") return "1-0";
  throw new TypeError(`Unknown color: ${playerColor}`);
}

export function legalMoveForUci(chess, uci) {
  if (!chess || typeof uci !== "string") return null;
  const text = uci.trim().toLowerCase();
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(text)) return null;
  const from = text.slice(0, 2);
  const to = text.slice(2, 4);
  const promotion = text.length === 5 ? text[4] : undefined;
  const legal = chess.moves({ square: from, verbose: true }).some(move =>
    move.to === to && (promotion ? move.promotion === promotion : !move.promotion)
  );
  if (!legal) return null;
  const probe = new Chess(chess.fen());
  const move = probe.move({ from, to, promotion });
  if (!move) return null;
  return { from: move.from, to: move.to, promotion: move.promotion, san: move.san };
}

export function takebackPly(log, playerColor) {
  if (!Array.isArray(log) || (playerColor !== "w" && playerColor !== "b")) return null;
  for (let i = log.length - 1; i >= 0; i--) {
    if (log[i]?.color === playerColor) return i;
  }
  return null;
}

export function markResult(study, result) {
  const last = study?.log?.at(-1);
  if (result == null) {
    if (last?.result) delete last.result;
    return false;
  }
  if (!PGN_RESULTS.includes(result) || result === "*" || !last) return false;
  last.result = result;
  return true;
}

export function resultHeading(result, playerColor) {
  if (result === "1/2-1/2") return "Draw";
  if (result === "1-0") return playerColor === "w" ? "You win" : "Stockfish wins";
  if (result === "0-1") return playerColor === "b" ? "You win" : "Stockfish wins";
  return "";
}

export function gameOverDetail(chess) {
  if (chess.isCheckmate()) return "Checkmate";
  if (chess.isStalemate()) return "Stalemate";
  if (chess.isThreefoldRepetition?.()) return "Threefold repetition";
  if (chess.isInsufficientMaterial()) return "Insufficient material";
  if (chess.isDrawByFiftyMoves?.()) return "Fifty-move rule";
  return chess.isDraw() ? "Draw" : "";
}

export function evalLabel(entry) {
  if (!entry) return "·";
  if (entry.whiteMate !== undefined) {
    return `${entry.whiteMate > 0 ? "" : "-"}M${Math.abs(entry.whiteMate)}`;
  }
  const pawns = (entry.whiteCp ?? 0) / 100;
  return `${pawns >= 0 ? "+" : "−"}${Math.abs(pawns).toFixed(1)}`;
}
