import { Chess } from "chess.js";
import { OPENING_BOOK_TSV } from "./openings-data.js";

// Parse the compact bundled table once so lookups are synchronous and offline.
const entries = [];
const byPosition = new Map();
const replyCache = new Map();
for (const line of OPENING_BOOK_TSV.split("\n")) {
  if (!line) continue;
  const [eco, name, movesText, position] = line.split("\t");
  const entry = {
    eco,
    name,
    moves: movesText,
  };
  entries.push(entry);
  byPosition.set(position, entry);
}

function positionKeyFromChess(chess) {
  return chess.fen().split(" ").slice(0, 4).join(" ");
}

function positionKeyFromFen(fen) {
  const fields = fen.trim().split(/\s+/);
  if (fields.length < 4) return null;
  if (fields[3] !== "-") {
    // chess.js normalizes en passant to positions with a legal capture.
    try {
      const full = fields.length >= 6 ? fields.slice(0, 6).join(" ") : `${fields.slice(0, 4).join(" ")} 0 1`;
      return new Chess(full).fen().split(" ").slice(0, 4).join(" ");
    } catch {
      return null;
    }
  }
  return fields.slice(0, 4).join(" ");
}

function continuationFromMove(move) {
  const child = byPosition.get(move.after.split(" ").slice(0, 4).join(" "));
  return {
    san: move.san,
    name: child ? child.name : null,
    eco: child ? child.eco : null,
  };
}

export function explore(fen, history = []) {
  const chess = new Chess(fen);
  const current = byPosition.get(positionKeyFromChess(chess));
  const continuations = chess.moves({ verbose: true }).map(continuationFromMove);

  if (current) {
    return {
      name: current.name,
      eco: current.eco,
      exact: true,
      continuations,
    };
  }

  let parent = null;
  if (Array.isArray(history)) {
    for (let index = history.length - 1; index >= 0; index--) {
      const before = history[index]?.before;
      if (typeof before !== "string") continue;
      const key = positionKeyFromFen(before);
      if (!key) continue;
      const hit = byPosition.get(key);
      if (hit) {
        parent = hit;
        break;
      }
    }
  }

  return {
    name: parent ? parent.name : null,
    eco: parent ? parent.eco : null,
    exact: false,
    continuations,
  };
}

function fold(value) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

let searchRows = null;
function getSearchRows() {
  if (!searchRows) {
    // One representative line per ECO/name pair keeps search results distinct;
    // the shortest line loads the named position into a study with fewest moves.
    const unique = new Map();
    entries.forEach((entry, index) => {
      const key = `${entry.eco}\t${entry.name}`;
      const existing = unique.get(key);
      const length = entry.moves.split(" ").length;
      if (!existing || length < existing.length) {
        unique.set(key, {
          entry,
          index,
          length,
          name: fold(entry.name),
          eco: fold(entry.eco),
        });
      }
    });
    searchRows = [...unique.values()];
  }
  return searchRows;
}

function matchScore(row, query, tokens) {
  if (row.name === query) return 0;
  if (row.eco === query) return 1;
  if (row.name.startsWith(query)) return 2;
  if (/^[a-e]\d{0,2}$/.test(query) && row.eco.startsWith(query)) return 3;
  const words = `${row.eco} ${row.name}`.split(" ");
  if (tokens.every((token) => words.some((word) => word.startsWith(token)))) return 4;
  if (row.name.includes(query)) return 5;
  return 6;
}

// The most common next book move among lines that begin with the exact
// played SAN sequence. Used when the player asks the opponent to follow
// the opening book after selecting a direction.
export function bookReply(moves) {
  if (!Array.isArray(moves) || moves.length === 0 || !moves.every(san => typeof san === "string" && san)) {
    return null;
  }
  const key = moves.join("\u0000");
  if (replyCache.has(key)) return replyCache.get(key);
  const counts = new Map();
  let best = null;
  for (const entry of entries) {
    const line = entry.moves.split(" ");
    if (line.length <= moves.length) continue;
    let match = true;
    for (let i = 0; i < moves.length; i++) {
      if (line[i] !== moves[i]) {
        match = false;
        break;
      }
    }
    if (!match) continue;
    const next = line[moves.length];
    if (!next) continue;
    const count = (counts.get(next) ?? 0) + 1;
    counts.set(next, count);
    if (best === null || count > counts.get(best)) best = next;
  }
  replyCache.set(key, best);
  return best;
}

export function searchOpenings(query, limit = 10) {
  if (typeof query !== "string") return [];
  const folded = fold(query);
  if (!folded) return [];
  const max = Math.floor(Number(limit));
  if (!Number.isFinite(max) || max <= 0) return [];
  const tokens = folded.split(" ");
  const matches = [];
  for (const row of getSearchRows()) {
    const haystack = `${row.eco} ${row.name}`;
    if (!tokens.every((token) => haystack.includes(token))) continue;
    matches.push({ row, score: matchScore(row, folded, tokens) });
  }
  matches.sort(
    (a, b) =>
      a.score - b.score ||
      a.row.entry.name.length - b.row.entry.name.length ||
      a.row.length - b.row.length ||
      a.row.index - b.row.index,
  );
  return matches.slice(0, max).map(({ row: { entry } }) => ({
    name: entry.name,
    eco: entry.eco,
    moves: entry.moves.split(" "),
  }));
}
