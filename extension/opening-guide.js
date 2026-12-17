// Local opening-focus helpers shared by the popup and both site overlays.
// Uses the packaged Lichess opening book and never sends the position to a server.
(() => {
  const WARNING = "Unrated games and study only. Do not use opening guidance in rated games.";
  const MAX_DIRECTIONS = 8;
  const START_PLACEMENT = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR";
  const UCI_PATTERN = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
  let bookPromise = null;

  function cleanText(value) {
    return typeof value === "string" && value.trim() ? value.trim() : null;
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

  function normalizeMoves(moves) {
    if (!Array.isArray(moves)) return [];
    return moves.map(normalizeSan).filter(Boolean);
  }

  function positionKeyFromFen(fen) {
    if (typeof fen !== "string") return "";
    const fields = fen.trim().split(/\s+/);
    if (fields.length < 2) return "";
    return `${fields[0]} ${fields[1]} ${fields[2] ?? "-"} ${fields[3] ?? "-"}`;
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

  function parseBook(tsv) {
    if (typeof tsv !== "string" || !tsv.trim()) throw new Error("Opening book is empty.");
    const entries = [];
    const byPosition = new Map();
    const lineCounts = new Map();
    for (const line of tsv.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const columns = line.split("\t");
      if (columns.length < 4) continue;
      const eco = cleanText(columns[0]);
      const name = cleanText(columns[1]);
      const rawMoves = columns[2].trim().split(/\s+/);
      const moves = normalizeMoves(rawMoves);
      const position = columns[3].trim();
      if (!eco || !name || moves.length !== rawMoves.length || !moves.length || !position) continue;
      const rawUcis = columns[4] ? columns[4].trim().split(/\s+/) : [];
      const ucis = rawUcis.length === moves.length && rawUcis.every(uci => UCI_PATTERN.test(uci))
        ? rawUcis
        : [];
      const entry = { eco, name, moves, ucis, position };
      entries.push(entry);
      const key = positionKeyFromFen(position);
      if (key) byPosition.set(key, entry);
      for (let length = 1; length <= moves.length; length++) {
        const lineKey = moves.slice(0, length).join("\u0000");
        lineCounts.set(lineKey, (lineCounts.get(lineKey) || 0) + 1);
      }
    }
    if (!entries.length) throw new Error("Opening book has no entries.");
    return { entries, byPosition, searchRows: null, lineCounts };
  }

  function matchScore(row, query, tokens) {
    if (row.name === query) return 0;
    if (row.eco === query) return 1;
    if (row.name.startsWith(query)) return 2;
    if (/^[a-e]\d{0,2}$/.test(query) && row.eco.startsWith(query)) return 3;
    const words = `${row.eco} ${row.name}`.split(" ");
    if (tokens.every(token => words.some(word => word.startsWith(token)))) return 4;
    if (row.name.includes(query)) return 5;
    return 6;
  }

  function getPrefixRows(book, played) {
    const key = played.join("\u0000");
    if (!book.prefixRows) book.prefixRows = new Map();
    const cached = book.prefixRows.get(key);
    if (cached) return cached;
    const unique = new Map();
    book.entries.forEach((entry, index) => {
      if (entry.moves.length < played.length || !startsWith(entry.moves, played)) return;
      const nameKey = `${entry.eco}\t${entry.name}`;
      const existing = unique.get(nameKey);
      if (!existing || entry.moves.length < existing.length) {
        unique.set(nameKey, {
          entry,
          index,
          length: entry.moves.length,
          weight: book.lineCounts?.get(entry.moves.join("\u0000")) || 0,
          name: fold(entry.name),
          eco: fold(entry.eco),
        });
      }
    });
    const rows = [...unique.values()].sort((a, b) =>
      a.length - b.length || b.weight - a.weight || a.index - b.index
    );
    if (book.prefixRows.size >= 64) book.prefixRows.clear();
    book.prefixRows.set(key, rows);
    return rows;
  }

  function browseOpenings(book, played, query = "", limit = 40) {
    if (!book || !Array.isArray(book.entries)) return { total: 0, matches: [] };
    const prefix = normalizeMoves(played);
    const rows = getPrefixRows(book, prefix);
    let max = Math.floor(Number(limit));
    if (!Number.isFinite(max) || max <= 0) max = 40;
    const folded = fold(typeof query === "string" ? query : "");
    let selected;
    if (folded) {
      const tokens = folded.split(" ");
      const matches = [];
      for (const row of rows) {
        const haystack = `${row.eco} ${row.name}`;
        if (!tokens.every(token => haystack.includes(token))) continue;
        matches.push({ row, score: matchScore(row, folded, tokens) });
      }
      matches.sort((a, b) =>
        a.score - b.score ||
        a.row.length - b.row.length ||
        b.row.weight - a.row.weight ||
        a.row.index - b.row.index
      );
      selected = matches.map(({ row }) => row);
    } else {
      selected = rows;
    }
    return {
      total: selected.length,
      matches: selected.slice(0, max).map(({ entry }) => ({
        name: entry.name,
        eco: entry.eco,
        moves: entry.moves.slice(),
        ucis: entry.ucis.slice(),
      })),
    };
  }

  function getSearchRows(book) {
    if (book.searchRows) return book.searchRows;
    const unique = new Map();
    book.entries.forEach((entry, index) => {
      const key = `${entry.eco}\t${entry.name}`;
      const existing = unique.get(key);
      const length = entry.moves.length;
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
    book.searchRows = [...unique.values()];
    return book.searchRows;
  }

  function searchOpenings(book, query, limit = 10) {
    if (!book || !Array.isArray(book.entries) || typeof query !== "string") return [];
    const folded = fold(query);
    if (!folded) return [];
    const max = Math.floor(Number(limit));
    if (!Number.isFinite(max) || max <= 0) return [];
    const tokens = folded.split(" ");
    const matches = [];
    for (const row of getSearchRows(book)) {
      const haystack = `${row.eco} ${row.name}`;
      if (!tokens.every(token => haystack.includes(token))) continue;
      matches.push({ row, score: matchScore(row, folded, tokens) });
    }
    matches.sort((a, b) =>
      a.score - b.score ||
      a.row.entry.name.length - b.row.entry.name.length ||
      a.row.length - b.row.length ||
      a.row.index - b.row.index
    );
    return matches.slice(0, max).map(({ row: { entry } }) => ({
      name: entry.name,
      eco: entry.eco,
      moves: entry.moves.slice(),
      ucis: entry.ucis.slice(),
    }));
  }

  function focusFromOpening(opening) {
    if (!opening || typeof opening !== "object") return null;
    const name = cleanText(opening.name);
    const eco = cleanText(opening.eco);
    if (!name || !eco || !Array.isArray(opening.moves) || !opening.moves.length) return null;
    const moves = normalizeMoves(opening.moves);
    if (moves.length !== opening.moves.length) return null;
    let ucis = [];
    if (Array.isArray(opening.ucis) && opening.ucis.length === moves.length &&
        opening.ucis.every(uci => typeof uci === "string" && UCI_PATTERN.test(uci))) {
      ucis = opening.ucis.slice();
    }
    return { name, eco, moves, ...(ucis.length ? { ucis } : {}) };
  }

  function openingProgress(focus, log, playerColor) {
    if (!focus || !Array.isArray(focus.moves) || !focus.moves.length) return null;
    const moves = normalizeMoves(focus.moves);
    if (!moves.length) return null;
    const played = Array.isArray(log) ? log.map(normalizeSan).filter(Boolean) : [];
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

  function directionChoices(opening, limit = MAX_DIRECTIONS) {
    if (!opening || !Array.isArray(opening.continuations)) return [];
    const max = Number.isInteger(limit) && limit > 0 ? limit : MAX_DIRECTIONS;
    const seen = new Set();
    const choices = [];
    for (const continuation of opening.continuations) {
      if (!continuation || typeof continuation !== "object") continue;
      const san = cleanText(normalizeSan(continuation.san));
      const name = cleanText(continuation.name);
      const eco = cleanText(continuation.eco);
      if (!san || !name || !eco || seen.has(san)) continue;
      seen.add(san);
      choices.push({
        san,
        name,
        eco,
        uci: typeof continuation.uci === "string" && UCI_PATTERN.test(continuation.uci) ? continuation.uci : "",
      });
      if (choices.length >= max) break;
    }
    return choices;
  }

  function startsWith(line, prefix) {
    if (line.length < prefix.length) return false;
    for (let i = 0; i < prefix.length; i++) {
      if (line[i] !== prefix[i]) return false;
    }
    return true;
  }

  function bookPosition(book, moves, fen) {
    const empty = { name: null, eco: null, exact: false, continuations: [], prefixUcis: [] };
    if (!book || !Array.isArray(book.entries)) return empty;
    const played = normalizeMoves(moves);
    let exactEntry = null;
    let prefixEntry = null;
    const candidates = new Map();
    const nextLength = played.length + 1;
    for (const entry of book.entries) {
      if (entry.moves.length < played.length) continue;
      if (!startsWith(entry.moves, played)) continue;
      if (!prefixEntry) prefixEntry = entry;
      if (entry.moves.length === played.length) {
        if (!exactEntry) exactEntry = entry;
        continue;
      }
      const san = entry.moves[played.length];
      if (!san) continue;
      let candidate = candidates.get(san);
      if (!candidate) {
        candidate = {
          san,
          name: null,
          eco: null,
          uci: "",
          count: 0,
          order: candidates.size,
          fallbackName: null,
          fallbackEco: null,
          fallbackLength: Infinity,
        };
        candidates.set(san, candidate);
      }
      candidate.count++;
      if (!candidate.uci) candidate.uci = entry.ucis[played.length] || "";
      if (entry.moves.length === nextLength) {
        if (!candidate.name) {
          candidate.name = entry.name;
          candidate.eco = entry.eco;
        }
      } else if (entry.moves.length < candidate.fallbackLength) {
        candidate.fallbackLength = entry.moves.length;
        candidate.fallbackName = entry.name;
        candidate.fallbackEco = entry.eco;
      }
    }
    const continuations = [...candidates.values()]
      .map(({ san, name, eco, fallbackName, fallbackEco, uci, count, order }) => {
        // A continuation can be named only deeper in the book (for example
        // exd5 after 1.e4 d5). Keep it visible rather than dropping it.
        const resolvedName = name || exactEntry?.name || fallbackName;
        const resolvedEco = eco || exactEntry?.eco || fallbackEco;
        return resolvedName && resolvedEco
          ? { san, name: resolvedName, eco: resolvedEco, uci, count, order }
          : null;
      })
      .filter(Boolean)
      .sort((a, b) => b.count - a.count || a.order - b.order)
      .map(({ san, name, eco, uci }) => ({ san, name, eco, uci }));
    let current = exactEntry;
    if (!current && fen) {
      const key = positionKeyFromFen(fen);
      if (key) current = book.byPosition.get(key) ?? null;
    }
    return {
      name: current?.name ?? null,
      eco: current?.eco ?? null,
      exact: Boolean(current),
      continuations,
      prefixUcis: prefixEntry && prefixEntry.ucis.length === prefixEntry.moves.length
        ? prefixEntry.ucis.slice(0, played.length)
        : [],
    };
  }

  function focusFromDirection(book, moves, choice) {
    if (!choice || typeof choice !== "object") return null;
    const played = normalizeMoves(moves);
    const san = normalizeSan(choice.san);
    const name = cleanText(choice.name);
    const eco = cleanText(choice.eco);
    if (!san || !name || !eco) return null;
    const target = [...played, san];
    let ucis = [];
    if (book && Array.isArray(book.entries)) {
      // The target line may only exist as a prefix of a deeper named line.
      const entry = book.entries.find(candidate =>
        candidate.ucis.length === candidate.moves.length &&
        candidate.moves.length >= target.length &&
        startsWith(candidate.moves, target)
      );
      if (entry) ucis = entry.ucis.slice(0, target.length);
    }
    if (!ucis.length && played.length === 0 && typeof choice.uci === "string" && UCI_PATTERN.test(choice.uci)) {
      ucis = [choice.uci];
    }
    return { name, eco, moves: target, ...(ucis.length ? { ucis } : {}) };
  }

  function loadBookText() {
    return new Promise((resolve, reject) => {
      if (typeof globalThis.__kibitzOpeningBookText === "string") {
        resolve(globalThis.__kibitzOpeningBookText);
        return;
      }
      const runtime = globalThis.chrome?.runtime;
      if (runtime?.sendMessage) {
        try {
          runtime.sendMessage({ type: "kibitz:opening-book" }, (response) => {
            const error = runtime.lastError;
            if (error || !response?.ok || typeof response.text !== "string") {
              reject(new Error(error?.message || "Opening book unavailable."));
              return;
            }
            resolve(response.text);
          });
        } catch (error) {
          reject(error);
        }
        return;
      }
      if (runtime?.getURL && typeof globalThis.fetch === "function") {
        let url;
        try {
          url = runtime.getURL("openings-book.tsv");
        } catch (error) {
          reject(error);
          return;
        }
        globalThis.fetch(url).then((response) => {
          if (!response.ok) throw new Error(`Opening book ${response.status}`);
          return response.text();
        }).then(resolve, reject);
        return;
      }
      reject(new Error("Opening book unavailable."));
    });
  }

  function getBook() {
    if (!bookPromise) {
      bookPromise = loadBookText().then(parseBook).catch((error) => {
        bookPromise = null;
        throw error;
      });
    }
    return bookPromise;
  }

  function resetBookCache() {
    bookPromise = null;
  }

  globalThis.__kibitzOpening = {
    WARNING,
    MAX_DIRECTIONS,
    START_PLACEMENT,
    browseOpenings,
    normalizeSan,
    normalizeMoves,
    positionKeyFromFen,
    parseBook,
    searchOpenings,
    focusFromOpening,
    openingProgress,
    directionChoices,
    bookPosition,
    focusFromDirection,
    getBook,
    resetBookCache,
  };
})();
