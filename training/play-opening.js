// Opening-focus state for Play. Keeps the selected book line and the
// player's chosen deviation direction independent from engine analysis.
export const MAX_DIRECTIONS = 8;

function sanOf(record) {
  return typeof record === "string" ? record : record?.san;
}

function cleanText(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function focusFromOpening(opening) {
  if (!opening || typeof opening !== "object") return null;
  const name = cleanText(opening.name);
  const eco = cleanText(opening.eco);
  if (!name || !eco || !Array.isArray(opening.moves) || opening.moves.length === 0) return null;
  if (!opening.moves.every(san => typeof san === "string" && san.trim())) return null;
  return { name, eco, moves: opening.moves.map(san => san.trim()) };
}

export function openingProgress(focus, log, playerColor) {
  if (!focus || !Array.isArray(focus.moves) || focus.moves.length === 0) return null;
  const moves = focus.moves;
  const played = Array.isArray(log) ? log.map(sanOf) : [];
  const limit = Math.min(played.length, moves.length);
  let matched = 0;
  while (matched < limit && played[matched] === moves[matched]) matched++;

  if (matched < limit) {
    const color = matched % 2 === 0 ? "w" : "b";
    return {
      status: "off-line",
      matched,
      total: moves.length,
      suggestedMove: null,
      suggestedColor: null,
      deviation: {
        index: matched,
        expected: moves[matched],
        played: played[matched],
        color,
        byPlayer: color === playerColor,
      },
    };
  }

  if (played.length < moves.length) {
    const index = played.length;
    const color = index % 2 === 0 ? "w" : "b";
    return {
      status: "on-line",
      matched,
      total: moves.length,
      suggestedMove: moves[index],
      suggestedColor: color,
      deviation: null,
    };
  }

  return {
    status: "reached",
    matched: moves.length,
    total: moves.length,
    suggestedMove: null,
    suggestedColor: null,
    deviation: null,
  };
}

export function directionChoices(opening, limit = MAX_DIRECTIONS) {
  if (!opening || !Array.isArray(opening.continuations)) return [];
  const max = Number.isInteger(limit) && limit > 0 ? limit : MAX_DIRECTIONS;
  const seen = new Set();
  const choices = [];
  for (const continuation of opening.continuations) {
    if (!continuation || typeof continuation !== "object") continue;
    const san = cleanText(continuation.san);
    const name = cleanText(continuation.name);
    const eco = cleanText(continuation.eco);
    if (!san || !name || !eco || seen.has(san)) continue;
    seen.add(san);
    choices.push({ san, name, eco });
    if (choices.length >= max) break;
  }
  return choices;
}

export function focusFromDirection(log, choice) {
  if (!choice || typeof choice !== "object") return null;
  const san = cleanText(choice.san);
  const name = cleanText(choice.name);
  const eco = cleanText(choice.eco);
  if (!san || !name || !eco) return null;
  const played = Array.isArray(log) ? log.map(sanOf).filter(Boolean) : [];
  return { name, eco, moves: [...played, san] };
}

export function legalMoveBySan(chess, san) {
  if (!chess || typeof san !== "string" || !san.trim()) return null;
  const wanted = san.trim();
  return chess.moves({ verbose: true }).find(move => move.san === wanted) ?? null;
}
