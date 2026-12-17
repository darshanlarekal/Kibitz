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

function normalizeSan(value) {
  if (typeof value !== "string") return "";
  return value
    .trim()
    .replace(/^\d+\.+\s*/, "")
    .replace(/[!?]+$/g, "")
    .replace(/[+#]+$/g, "")
    .replace(/\s*e\.p\.$/i, "")
    .replace(/0/g, "O");
}

// Prefix lookup for every position represented in the book. This lets a
// continuation inherit a name when the exact child position is only named
// deeper in a longer line (for example 2.exd5 after 1.e4 d5).
const prefixChildren = new Map();
for (const entry of entries) {
  const line = entry.moves.split(/\s+/).map(normalizeSan).filter(Boolean);
  for (let index = 0; index < line.length; index++) {
    const key = line.slice(0, index).join("\u0000");
    let next = prefixChildren.get(key);
    if (!next) {
      next = new Map();
      prefixChildren.set(key, next);
    }
    let info = next.get(line[index]);
    if (!info) {
      info = { count: 0, exact: null, shortest: null, shortestLength: Infinity };
      next.set(line[index], info);
    }
    info.count++;
    if (index === line.length - 1) {
      if (!info.exact) info.exact = entry;
    } else if (line.length < info.shortestLength) {
      info.shortest = entry;
      info.shortestLength = line.length;
    }
  }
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

function continuationFromMove(move, nextBook, baseName, baseEco) {
  const child = byPosition.get(move.after.split(" ").slice(0, 4).join(" "));
  if (child) return { san: move.san, name: child.name, eco: child.eco };
  if (!nextBook) return { san: move.san, name: null, eco: null };
  const info = nextBook.get(normalizeSan(move.san));
  if (!info) return { san: move.san, name: null, eco: null };
  if (info.exact) return { san: move.san, name: info.exact.name, eco: info.exact.eco };
  const name = baseName ?? info.shortest?.name ?? null;
  const eco = baseEco ?? info.shortest?.eco ?? null;
  return name && eco
    ? { san: move.san, name, eco }
    : { san: move.san, name: null, eco: null };
}

export function explore(fen, history = []) {
  const chess = new Chess(fen);
  const current = byPosition.get(positionKeyFromChess(chess));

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

  let prefix = null;
  if (current && typeof current.moves === "string") {
    prefix = current.moves.split(/\s+/).map(normalizeSan).filter(Boolean);
  } else if (Array.isArray(history) && history.length) {
    prefix = history
      .map((record) => (typeof record === "string" ? record : record?.san))
      .map(normalizeSan)
      .filter(Boolean);
  }
  const nextBook = prefix?.length ? prefixChildren.get(prefix.join("\u0000")) : null;
  const baseName = current?.name ?? parent?.name ?? null;
  const baseEco = current?.eco ?? parent?.eco ?? null;
  const continuations = chess.moves({ verbose: true })
    .map((move) => continuationFromMove(move, nextBook, baseName, baseEco));

  if (current) {
    return {
      name: current.name,
      eco: current.eco,
      exact: true,
      continuations,
    };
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
