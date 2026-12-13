import { Chess } from "chess.js";

function readBoard(params) {
  const fen = params.get("fen");
  const reference = fen || params.get("boardFen");
  const moves = params.get("moves");
  if (!moves) return new Chess(reference || undefined);

  const replay = new Chess();
  try {
    for (const san of moves.split(",")) {
      // chess.js accepts a pass in analysis, but standard games cannot skip a turn.
      if (replay.move(san).san === "--") throw new Error("invalid position");
    }
  } catch (error) {
    if (reference) return new Chess(reference);
    throw error;
  }
  if (!reference) return replay;

  const fallback = new Chess(reference);
  const expected = fallback.fen();
  const replayFen = replay.fen();
  // A DOM snapshot has no move history: verify its layout and turn before trusting a replay.
  const matches = fen
    ? replayFen === expected
    : replayFen.split(" ", 2).join(" ") === expected.split(" ", 2).join(" ");
  return matches ? replay : fallback;
}

function hasPiece(board, square, color, type) {
  const piece = board.get(square);
  return piece?.type === type && piece.color === color;
}

function castlingRightsPossible(board, rights) {
  if (rights === "-") return true;
  for (const right of rights) {
    if (!"KQkq".includes(right)) return false;
    const color = right === right.toUpperCase() ? "w" : "b";
    const rank = color === "w" ? 1 : 8;
    const file = right.toLowerCase() === "k" ? "h" : "a";
    if (!hasPiece(board, `e${rank}`, color, "k") || !hasPiece(board, `${file}${rank}`, color, "r")) return false;
  }
  return true;
}

function enPassantPossible(board, target) {
  if (target === "-") return true;
  const mover = board.turn();
  const white = mover === "w";
  const file = target[0];
  // FEN records the skipped square even when no legal capture is available.
  return /^[a-h][36]$/.test(target) && target[1] === (white ? "3" : "6") &&
    !board.get(target) && !board.get(`${file}${white ? 2 : 7}`) &&
    hasPiece(board, `${file}${white ? 4 : 5}`, mover, "p");
}

export function playableFen(fen) {
  const [placement, turn, castling = "-", target = "-"] = fen.trim().split(/\s+/);
  if (turn !== "w" && turn !== "b") return false;
  const pawns = { w: 0, b: 0 };
  const originals = { k: 1, q: 1, r: 2, n: 2, light: 1, dark: 1 };
  const remaining = { w: originals, b: { ...originals } };
  let rank = 8;
  let file = 0;
  for (const piece of placement) {
    if (piece === "/") {
      rank--;
      file = 0;
      continue;
    }
    if (piece >= "1" && piece <= "8") {
      file += Number(piece);
      continue;
    }
    const color = piece === piece.toUpperCase() ? "w" : "b";
    let type = piece.toLowerCase();
    if (type === "b") type = (rank + file) % 2 === 0 ? "light" : "dark";
    // Surviving pawns and promoted pieces draw from the same eight original pawns.
    if (type === "p" || --remaining[color][type] < 0) {
      if (++pawns[color] > 8) return false;
    }
    file++;
  }
  // The side that just moved cannot be in check, including from an adjacent king.
  const previous = new Chess(`${placement} ${turn === "w" ? "b" : "w"} - - 0 1`);
  return !previous.inCheck() && castlingRightsPossible(previous, castling) && enPassantPossible(previous, target);
}

export function hintPosition(params) {
  const reference = params.get("fen") || params.get("boardFen");
  // Check the supplied FEN before chess.js drops a stale target or manufactures a pawn for it.
  if (reference && !playableFen(reference)) throw new Error("invalid position");
  const board = readBoard(params);
  const fen = board.fen();
  if (!reference && !playableFen(fen)) throw new Error("invalid position");
  const terminal = board.isGameOver()
    ? board.isCheckmate() ? "checkmate" : board.isStalemate() ? "stalemate" : "draw"
    : null;
  return { fen, turn: board.turn(), terminal };
}

function evalText(whitePovCp, whitePovMate) {
  if (whitePovMate !== null) return `${whitePovMate > 0 ? "" : "-"}M${Math.abs(whitePovMate)}`;
  if (whitePovCp === null) return "·";
  return `${whitePovCp >= 0 ? "+" : "−"}${(Math.abs(whitePovCp) / 100).toFixed(1)}`;
}

function playUci(probe, uci) {
  try {
    return probe.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }).san;
  } catch {
    // An incomplete PV can still have a legal prefix.
    return null;
  }
}

function describeLine(slot, sign) {
  const uci = slot.pv?.[0];
  if (!uci) return null;
  const cp = slot.cp ?? null;
  const mate = slot.mate ?? null;
  const whitePovCp = cp === null ? null : cp * sign;
  const whitePovMate = mate === null ? null : mate * sign;
  return {
    rank: slot.rank,
    uci,
    san: null,
    cp,
    mate,
    whitePovCp,
    whitePovMate,
    text: evalText(whitePovCp, whitePovMate),
  };
}

export function formatHint(fen, turn, result, multipv, maia3) {
  const probe = new Chess(fen);
  const sign = turn === "w" ? 1 : -1;
  const slots = result.lines ?? [];
  const lines = slots.map((slot) => describeLine(slot, sign)).filter(Boolean);
  const scored = lines.find((line) => line.cp !== null || line.mate !== null);
  let evaluation = null;
  if (scored) {
    const { cp, mate, whitePovCp, whitePovMate, text } = scored;
    evaluation = { cp, mate, whitePovCp, whitePovMate, text };
  }
  if (result.uci && (maia3 || lines[0]?.uci !== result.uci)) {
    // A sampled bestmove must never inherit another move's score or continuation.
    const index = lines.findIndex((line) => line.uci === result.uci);
    if (index > 0) lines.unshift(...lines.splice(index, 1));
    else if (index === -1) lines.unshift(describeLine({ pv: [result.uci] }, sign));
    if (lines.length > multipv) lines.length = multipv;
    lines.forEach((line, rank) => { line.rank = rank + 1; });
  }

  // Name the alternatives first, then use the same board to walk only the displayed line.
  for (let i = 1; i < lines.length; i++) {
    lines[i].san = playUci(probe, lines[i].uci);
    if (lines[i].san) probe.undo();
  }
  const best = lines[0] ?? null;
  let variation = null;
  if (best) {
    best.san = playUci(probe, best.uci);
    variation = best.san;
    const pv = slots.find((slot) => slot.pv?.[0] === best.uci)?.pv;
    for (let i = 1; variation && i < (pv?.length ?? 0); i++) {
      const san = playUci(probe, pv[i]);
      if (!san) break;
      variation += ` ${san}`;
    }
  }
  return { best, lines, eval: evaluation, variation };
}
