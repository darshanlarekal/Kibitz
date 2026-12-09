// Passive coach overlay for the lichess board.
// It reads the shown position and draws the hints that are pushed in;
// the Stockfish search happens outside the page (the local Kibitz server).
(() => {
  const NS = "http://www.w3.org/2000/svg";
  const CONFIG_KEY = "kibitz.overlay.config";
  const CONFIG_STORAGE_KEY = "kibitz.config";
  const BUILD = "0.9.2";

  globalThis.__kibitzOverlay?.destroy();

  const defaults = { multiPv: 3, showOpponent: false, myColor: "auto", depth: 12, uiPos: null, engine: "lite", maia3Elo: 1500, maia3Temp: 0, maia3TopP: 1, paused: false, palette: "classic" };
  let config = { ...defaults };
  let storageListener = null;
  let uiHidden = false;
  let arrowsHidden = false;
  try {
    config = { ...config, ...JSON.parse(localStorage.getItem(CONFIG_KEY) || "{}") };
  } catch {
    // a broken stored config falls back to the defaults
  }

  function sharedStorage() {
    try {
      return globalThis.chrome?.storage?.local ?? null;
    } catch {
      return null;
    }
  }

  // Firefox blocks localhost requests from content scripts because they use
  // the site's principal. The extension background owns the local server
  // request; direct fetch stays as the no-extension fallback.
  function kibitzFetch(path, options = {}) {
    const runtime = globalThis.chrome?.runtime;
    if (runtime?.sendMessage) {
      return new Promise((resolve, reject) => {
        try {
          runtime.sendMessage(
            {
              type: "kibitz:fetch",
              path,
              client: options.client,
              seq: options.seq,
              timeout: options.timeout,
            },
            (response) => {
              if (runtime.lastError) {
                reject(new Error(runtime.lastError.message));
                return;
              }
              resolve(response || { ok: false, status: 0, error: "empty response" });
            }
          );
        } catch (error) {
          reject(error);
        }
      });
    }
    const headers = {};
    if (options.client) headers["x-kibitz-client"] = String(options.client);
    if (options.seq) headers["x-kibitz-seq"] = String(options.seq);
    return fetch(`http://localhost:4173${path}`, {
      cache: "no-store",
      headers,
      signal: AbortSignal.timeout(options.timeout || 30000),
    }).then(async (response) => ({
      ok: response.ok,
      status: response.status,
      body: await response.text(),
    }));
  }
  globalThis.__kibitzFetch = kibitzFetch;

  function kibitzAbort(client) {
    const runtime = globalThis.chrome?.runtime;
    if (!runtime?.sendMessage || !client) return;
    try {
      runtime.sendMessage({ type: "kibitz:abort", client }, () => {
        void runtime.lastError;
      });
    } catch {
      // background unavailable
    }
  }
  globalThis.__kibitzAbort = kibitzAbort;

  // chrome.storage is callback-based in Firefox and promise-based in newer
  // Chromium. Wrapping the callback form keeps both paths on one code path.
  function storageGet(area, key) {
    return new Promise((resolve) => {
      if (!area?.get) {
        resolve(undefined);
        return;
      }
      try {
        area.get(key, (data) => {
          void chrome.runtime?.lastError;
          resolve(data);
        });
      } catch {
        resolve(undefined);
      }
    });
  }

  function storageSet(area, value) {
    if (!area?.set) return;
    try {
      area.set(value, () => {
        void chrome.runtime?.lastError;
      });
    } catch {
      // storage unavailable
    }
  }

  let observer = null;
  let boardEl = null;
  let boardRevision = 0;
  let lastBoardMutation = 0;
  let lastRoute = location.pathname;
  let upkeepTimer = null;
  let lastData = null;
  const boardFenCache = { revision: -1, fen: null, transient: false };

  function findBoard() {
    if (boardEl?.isConnected) return boardEl;
    const boards = [...document.querySelectorAll("cg-board")];
    if (!boards.length) {
      boardEl = null;
      return null;
    }
    boards.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return rb.width * rb.height - ra.width * ra.height;
    });
    boardEl = boards[0];
    return boardEl;
  }

  // Lichess mutates the page constantly (clocks, chat, ratings), so only
  // board-related changes are worth reacting to.
  function boardMutation(record) {
    const target = record.target;
    const element = target.nodeType === 1 ? target : target.parentElement;
    if (element?.closest?.(".kibitz-overlay, .kibitz-toggle, .kibitz-panel")) return false;
    if (element?.closest?.("cg-board, .cg-wrap")) return true;
    if (element === document.body || element?.id === "main-wrap") return true;
    for (const node of record.addedNodes || []) {
      if (node.nodeType === 1 && (node.matches?.("cg-board, .cg-wrap") || node.querySelector?.("cg-board"))) return true;
    }
    return false;
  }

  function isFlipped(board) {
    return board.closest(".cg-wrap")?.classList.contains("orientation-black") ?? false;
  }

  // Auto follows the side at the bottom of the board. Recompute it on every
  // call: a first paint before lichess applies the player's orientation used
  // to be latched per game and could coach the wrong side for the whole game.
  // Set Coach to White or Black to pin a side when flipping the board.
  function myColor(board) {
    if (config.myColor === "white" || config.myColor === "w") return "w";
    if (config.myColor === "black" || config.myColor === "b") return "b";
    return isFlipped(board) ? "b" : "w";
  }

  // Coach one side at a time. Analysis and review pages have no clock, so
  // Auto takes the side from the board orientation. Opponent hints lifts it.
  function coachable(board, turn) {
    return turn === myColor(board) || Boolean(config.showOpponent);
  }

  function parseClockSeconds(text) {
    const parts = String(text || "").trim().split(":").map((part) => Number(part));
    if (!parts.length || parts.some((part) => !Number.isFinite(part))) return null;
    if (parts.length === 1) return parts[0];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return null;
  }

  function clockSeconds(turn) {
    const color = turn === "w" ? "white" : "black";
    const clock = document.querySelector(`.rclock.rclock-${color}.running`);
    if (!clock) return null;
    return parseClockSeconds(clock.textContent);
  }

  function clockLabel(seconds) {
    const total = Math.max(0, Math.floor(seconds));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
  }

  function lowTime(turn) {
    if (String(config.engine || "").startsWith("maia")) return null;
    const board = findBoard();
    if (!board || turn !== myColor(board)) return null;
    const seconds = clockSeconds(turn);
    if (seconds === null || seconds >= 20) return null;
    return {
      seconds,
      depth: Math.min(Number(config.depth) || 12, 8),
      multiPv: seconds < 10 ? 1 : Number(config.multiPv) || 3,
      mode: seconds < 10 ? "top1" : "depth8",
    };
  }

  function analysisUrl(fen) {
    const board = findBoard();
    const color = board ? myColor(board) : "w";
    const query = `?color=${color === "b" ? "black" : "white"}`;
    return fen
      ? `https://lichess.org/analysis/${fen.replace(/ /g, "_")}${query}`
      : `https://lichess.org/analysis${query}`;
  }

  function ensureSvg(container) {
    let svg = container.querySelector(":scope > svg.kibitz-overlay");
    if (svg) return svg;
    if (getComputedStyle(container).position === "static") {
      container.style.position = "relative";
    }
    svg = document.createElementNS(NS, "svg");
    svg.setAttribute("class", "kibitz-overlay");
    svg.setAttribute("viewBox", "0 0 8 8");
    svg.setAttribute("aria-hidden", "true");
    svg.style.cssText =
      "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:10;overflow:visible";
    container.appendChild(svg);
    return svg;
  }

  function squareIndex(square, black) {
    const file = square.charCodeAt(0) - 97;
    const rank = Number(square[1]) - 1;
    return black ? { x: 7 - file, y: rank } : { x: file, y: 7 - rank };
  }

  // Arrow palettes. Rank 1 is the strongest line, so it gets the boldest
  // arrow in every palette. Width and opacity step down with rank, and each
  // arrow carries a numbered badge, so ranks never depend on color alone.
  // `ink` is the badge number color, `outline` adds a dark halo so arrows
  // stay readable on light, dark and colored board themes.
  //
  //   classic  the original green ramp (default).
  //   high     saturated, widely spaced hues with a dark halo.
  //   cb       Okabe-Ito colors, safe for the common color-vision
  //            deficiencies, with a dark halo.
  const WIDTHS = [0.16, 0.125, 0.1, 0.085, 0.07];
  const DARK_INK = "#14110c";
  const LIGHT_INK = "#f1e8d5";
  const PALETTES = {
    classic: {
      label: "Classic",
      outline: false,
      lines: [
        { color: "#94c74e", width: WIDTHS[0], opacity: 0.9, ink: DARK_INK },
        { color: "#7bb03f", width: WIDTHS[1], opacity: 0.72, ink: DARK_INK },
        { color: "#649433", width: WIDTHS[2], opacity: 0.58, ink: DARK_INK },
        { color: "#527a29", width: WIDTHS[3], opacity: 0.48, ink: DARK_INK },
        { color: "#446620", width: WIDTHS[4], opacity: 0.4, ink: DARK_INK },
      ],
    },
    high: {
      label: "High contrast",
      outline: true,
      lines: [
        { color: "#ffe600", width: WIDTHS[0], opacity: 0.96, ink: DARK_INK },
        { color: "#00e5ff", width: WIDTHS[1], opacity: 0.94, ink: DARK_INK },
        { color: "#ff4fd8", width: WIDTHS[2], opacity: 0.92, ink: DARK_INK },
        { color: "#ffffff", width: WIDTHS[3], opacity: 0.9, ink: DARK_INK },
        { color: "#ff8a00", width: WIDTHS[4], opacity: 0.9, ink: DARK_INK },
      ],
    },
    cb: {
      label: "Color-blind safe",
      outline: true,
      lines: [
        { color: "#e69f00", width: WIDTHS[0], opacity: 0.96, ink: DARK_INK },
        { color: "#56b4e9", width: WIDTHS[1], opacity: 0.94, ink: DARK_INK },
        { color: "#cc79a7", width: WIDTHS[2], opacity: 0.92, ink: DARK_INK },
        { color: "#f0e442", width: WIDTHS[3], opacity: 0.9, ink: DARK_INK },
        { color: "#0072b2", width: WIDTHS[4], opacity: 0.9, ink: LIGHT_INK },
      ],
    },
  };
  const OUTLINE_COLOR = "#14110c";

  function activePalette() {
    return PALETTES[config.palette] || PALETTES.classic;
  }

  function lineStyle(rank) {
    const lines = activePalette().lines;
    return lines[rank - 1] || lines[lines.length - 1];
  }

  function drawArrow(svg, uci, black, rank) {
    const palette = activePalette();
    const style = lineStyle(rank);
    const from = squareIndex(uci.slice(0, 2), black);
    const to = squareIndex(uci.slice(2, 4), black);
    const fx = from.x + 0.5;
    const fy = from.y + 0.5;
    const tx = to.x + 0.5;
    const ty = to.y + 0.5;
    const dx = tx - fx;
    const dy = ty - fy;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const head = Math.min(0.5, len * 0.45);
    const shaftEnd = Math.max(0, len - head);
    const ex = fx + ux * shaftEnd;
    const ey = fy + uy * shaftEnd;
    const half = head * 0.55;
    const px = -uy;
    const py = ux;

    const shaftPath = `M ${fx} ${fy} L ${ex} ${ey}`;

    // Dark halo under the arrow so it reads on any board theme.
    if (palette.outline) {
      const halo = document.createElementNS(NS, "path");
      halo.setAttribute("d", shaftPath);
      halo.setAttribute("stroke", OUTLINE_COLOR);
      halo.setAttribute("stroke-width", String(style.width + 0.05));
      halo.setAttribute("stroke-linecap", "round");
      halo.setAttribute("fill", "none");
      halo.setAttribute("opacity", String(Math.min(0.85, style.opacity)));
      svg.append(halo);
    }

    const shaft = document.createElementNS(NS, "path");
    shaft.setAttribute("d", shaftPath);
    shaft.setAttribute("stroke", style.color);
    shaft.setAttribute("stroke-width", String(style.width));
    shaft.setAttribute("stroke-linecap", "round");
    shaft.setAttribute("fill", "none");
    shaft.setAttribute("opacity", String(style.opacity));

    const tip = document.createElementNS(NS, "path");
    tip.setAttribute(
      "d",
      `M ${tx} ${ty} L ${ex + px * half} ${ey + py * half} L ${ex - px * half} ${ey - py * half} Z`
    );
    tip.setAttribute("fill", style.color);
    tip.setAttribute("opacity", String(style.opacity));
    if (palette.outline) {
      tip.setAttribute("stroke", OUTLINE_COLOR);
      tip.setAttribute("stroke-width", "0.03");
      tip.setAttribute("stroke-linejoin", "round");
    }

    svg.append(shaft, tip);

    // Rank badge past the arrowhead, so "which one is best" has an answer.
    const bx = Math.min(7.72, Math.max(0.28, tx + ux * 0.42));
    const by = Math.min(7.72, Math.max(0.28, ty + uy * 0.42));
    const radius = 0.19 - rank * 0.012;

    const disc = document.createElementNS(NS, "circle");
    disc.setAttribute("cx", String(bx));
    disc.setAttribute("cy", String(by));
    disc.setAttribute("r", String(radius));
    disc.setAttribute("fill", style.color);
    disc.setAttribute("stroke", OUTLINE_COLOR);
    disc.setAttribute("stroke-width", palette.outline ? "0.035" : "0.02");
    disc.setAttribute("opacity", "0.95");

    const num = document.createElementNS(NS, "text");
    num.setAttribute("x", String(bx));
    num.setAttribute("y", String(by));
    num.setAttribute("text-anchor", "middle");
    num.setAttribute("dominant-baseline", "central");
    num.setAttribute("font-family", "Instrument Sans, system-ui, sans-serif");
    num.setAttribute("font-size", String(radius * 1.15));
    num.setAttribute("font-weight", "700");
    num.setAttribute("fill", style.ink || DARK_INK);
    num.textContent = String(rank);

    svg.append(disc, num);
  }

  function drawChip(svg, parts, tone, rank, color) {
    const number = String(rank ?? 1);
    const san = parts?.san ?? "";
    const value = parts?.text ?? "";
    const full = `${number} ${san} ${value}`.trim();
    if (!full) return;
    const y = 0.12 + (rank - 1) * 0.36;
    const width = 0.26 + full.length * 0.092;

    const group = document.createElementNS(NS, "g");
    const rect = document.createElementNS(NS, "rect");
    rect.setAttribute("x", "0.12");
    rect.setAttribute("y", String(y));
    rect.setAttribute("width", String(width));
    rect.setAttribute("height", "0.32");
    rect.setAttribute("rx", "0.06");
    rect.setAttribute("fill", "#14110c");
    rect.setAttribute("opacity", "0.88");
    rect.setAttribute("stroke", tone === "error" ? "#c96a5b" : "#463d2e");
    rect.setAttribute("stroke-width", "0.015");

    const label = document.createElementNS(NS, "text");
    label.setAttribute("x", "0.24");
    label.setAttribute("y", String(y + 0.215));
    label.setAttribute("font-family", "Instrument Sans, system-ui, sans-serif");
    label.setAttribute("font-size", "0.16");

    const numSpan = document.createElementNS(NS, "tspan");
    numSpan.setAttribute("fill", tone === "error" ? "#c96a5b" : color || "#d9a84e");
    numSpan.setAttribute("font-weight", "700");
    numSpan.textContent = number;

    const sanSpan = document.createElementNS(NS, "tspan");
    sanSpan.setAttribute("fill", "#f1e8d5");
    sanSpan.setAttribute("font-weight", "600");
    sanSpan.textContent = san ? ` ${san}` : "";

    const evalSpan = document.createElementNS(NS, "tspan");
    evalSpan.setAttribute("fill", "#a89c86");
    evalSpan.textContent = value ? ` ${value}` : "";

    label.append(numSpan, sanSpan, evalSpan);
    group.append(rect, label);
    svg.append(group);
  }

  function hideOdds() {
    const box = document.querySelector(".kibitz-panel .kibitz-odds");
    if (box) box.hidden = true;
  }

  function clearSvg() {
    lastData = null;
    const board = findBoard();
    hideOdds();
    if (!board) return;
    const svg = ensureSvg(board.parentElement);
    while (svg.firstChild) svg.removeChild(svg.firstChild);
  }

  function readFenInput() {
    for (const input of document.querySelectorAll("input")) {
      const value = (input.value || "").trim();
      if (input.offsetParent === null) continue;
      if (/^[rnbqkpRNBQKP1-8/]+ [wb] [KQkqA-Ha-h-]+ /i.test(value)) return value;
    }
    return null;
  }

  function readMoves() {
    const scope = document.querySelector(".tview2") || document;
    const moves = [...scope.querySelectorAll("move")];
    if (!moves.length) return [];
    const active = moves.filter((move) => move.classList.contains("active")).pop();
    const upto = active ? moves.indexOf(active) + 1 : moves.length;
    return moves
      .slice(0, upto)
      .map((move) => (move.querySelector("san")?.textContent || move.textContent).trim().replace(/[!?]+$/, ""))
      .filter(Boolean);
  }

  const TYPE_LETTER = { pawn: "p", knight: "n", bishop: "b", rook: "r", queen: "q", king: "k" };

  // Last board layout accepted from the DOM, so drags and animations do not
  // get analyzed as if they were positions.
  const stablePosition = { board: null, lastMove: null, fen: null };
  let transientRead = false;

  // A board position cannot tell a rook that never moved from one that moved
  // and came back home. Keep a monotonic per-game record of lost rights and
  // merge it with every stable read. Session storage keeps the record across
  // reloads in the same tab.
  const CASTLING_KEY = "kibitz.castling.";
  const castlingLost = { K: false, Q: false, k: false, q: false };
  let castlingGameId = null;

  function gameIdFromPath() {
    const match = location.pathname.match(/^\/(?:game\/)?([A-Za-z0-9]{8}(?:[A-Za-z0-9]{4})?)(?:\/|$)/);
    if (!match) return null;
    return ["analysis", "training", "practice"].includes(match[1]) ? null : match[1];
  }

  function resetCastlingState() {
    const id = gameIdFromPath();
    if (id === castlingGameId) return;
    castlingGameId = id;
    for (const key of Object.keys(castlingLost)) castlingLost[key] = false;
    if (!id) return;
    try {
      const stored = JSON.parse(sessionStorage.getItem(CASTLING_KEY + id) || "null");
      if (stored && typeof stored === "object") {
        for (const key of Object.keys(castlingLost)) castlingLost[key] = stored[key] === true;
      }
    } catch {
      // storage unavailable: start from the current board
    }
  }

  function saveCastlingState() {
    if (!castlingGameId) return;
    try {
      sessionStorage.setItem(CASTLING_KEY + castlingGameId, JSON.stringify(castlingLost));
    } catch {
      // storage unavailable
    }
  }

  // Rights only ever go from available to lost. A transient or mid-drag
  // layout never reaches this; readBoardFen calls it after a plausible read.
  function syncCastlingLost(grid) {
    let changed = false;
    const lose = (key) => {
      if (castlingLost[key]) return;
      castlingLost[key] = true;
      changed = true;
    };
    if (grid[0][4] !== "K") {
      lose("K");
      lose("Q");
    }
    if (grid[7][4] !== "k") {
      lose("k");
      lose("q");
    }
    if (grid[0][7] !== "R") lose("K");
    if (grid[0][0] !== "R") lose("Q");
    if (grid[7][7] !== "r") lose("k");
    if (grid[7][0] !== "r") lose("q");
    return changed;
  }

  function castlingField(grid) {
    let castling = "";
    if (!castlingLost.K && grid[0][4] === "K" && grid[0][7] === "R") castling += "K";
    if (!castlingLost.Q && grid[0][4] === "K" && grid[0][0] === "R") castling += "Q";
    if (!castlingLost.k && grid[7][4] === "k" && grid[7][7] === "r") castling += "k";
    if (!castlingLost.q && grid[7][4] === "k" && grid[7][0] === "r") castling += "q";
    return castling;
  }

  function resetPositionState(board) {
    resetCastlingState();
    stablePosition.board = board;
    stablePosition.lastMove = null;
    stablePosition.fen = null;
    boardFenCache.revision = -1;
    boardFenCache.fen = null;
    lastRoute = location.pathname;
  }

  function plausibleLayout(grid) {
    let whiteKings = 0;
    let blackKings = 0;
    for (let rank = 0; rank < 8; rank++) {
      for (let file = 0; file < 8; file++) {
        const piece = grid[rank][file];
        if (!piece) continue;
        if (piece === "K") whiteKings++;
        else if (piece === "k") blackKings++;
        else if ((piece === "P" || piece === "p") && (rank === 0 || rank === 7)) return false;
      }
    }
    return whiteKings === 1 && blackKings === 1;
  }

  // Game pages hide their move list behind obfuscated tags, so rebuild the
  // position from the board itself: pieces for the layout, last-move squares
  // for the side to move and en passant, home squares for castling.
  function readBoardFen(board) {
    const size = board.getBoundingClientRect().width / 8;
    const pieces = [...board.querySelectorAll("piece")];
    if (!size || !pieces.length) return null;

    // Chessground marks the piece being dragged. Never read a position while
    // a piece is in the air; keep the last stable one instead.
    if (board.querySelector("piece.dragging")) {
      transientRead = true;
      return stablePosition.fen ?? null;
    }

    // Moves animate the pieces. A read in the middle of that animation can
    // latch a half-moved layout that then looks stable forever. Wait until
    // the board has been quiet for a moment, then read it once.
    if (lastBoardMutation && Date.now() - lastBoardMutation < 260) {
      transientRead = true;
      return stablePosition.fen ?? null;
    }

    const black = isFlipped(board);
    const squareOf = (el) => {
      const match = /translate\(\s*(-?[\d.]+)px(?:,\s*(-?[\d.]+)px)?\s*\)/.exec(el.getAttribute("style") || "");
      if (!match) return null;
      const col = Math.round(Number(match[1]) / size);
      const row = Math.round(Number(match[2] ?? 0) / size);
      return black ? { file: 7 - col, rank: row } : { file: col, rank: 7 - row };
    };

    const grid = Array.from({ length: 8 }, () => Array(8).fill(null));
    for (const el of pieces) {
      const square = squareOf(el);
      if (!square) continue;
      const cls = el.getAttribute("class") || "";
      const type = cls.match(/pawn|knight|bishop|rook|queen|king/)?.[0];
      if (!type) continue;
      const letter = TYPE_LETTER[type];
      grid[square.rank][square.file] = cls.includes("white") ? letter.toUpperCase() : letter;
    }

    let placement = "";
    for (let rank = 7; rank >= 0; rank--) {
      let empty = 0;
      for (let file = 0; file < 8; file++) {
        const piece = grid[rank][file];
        if (piece) {
          if (empty) {
            placement += empty;
            empty = 0;
          }
          placement += piece;
        } else {
          empty++;
        }
      }
      if (empty) placement += empty;
      if (rank) placement += "/";
    }

    const lastSquares = [...board.querySelectorAll("square.last-move")]
      .filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).display !== "none")
      .map(squareOf)
      .filter(Boolean);
    let turn = "w";
    let enPassant = "-";
    const occupied = lastSquares.filter((square) => grid[square.rank][square.file]);
    // Castling marks four squares. The king's destination square is still
    // occupied, so prefer the king and derive the side to move from it.
    const destination =
      occupied.find((square) => grid[square.rank][square.file].toLowerCase() === "k") || occupied[0] || null;
    const mover = destination ? grid[destination.rank][destination.file] : null;
    if (mover) {
      turn = mover === mover.toUpperCase() ? "b" : "w";
      if (mover.toLowerCase() === "p" && lastSquares.length === 2) {
        const origin = lastSquares.find((square) => square !== destination);
        if (origin && Math.abs(destination.rank - origin.rank) === 2) {
          enPassant = "abcdefgh"[origin.file] + (origin.rank + (destination.rank > origin.rank ? 1 : -1) + 1);
        }
      }
    }

    const lastMoveKey = `${placement}|${lastSquares
      .map((square) => `${square.file},${square.rank},${grid[square.rank][square.file] || ""}`)
      .sort()
      .join("|")}`;

    if (stablePosition.fen && lastMoveKey === stablePosition.lastMove) {
      // No completed move since the last read. If the layout changed anyway,
      // a piece is mid-drag or mid-animation: keep the stable position and
      // let the caller recheck once it settles. Never infer rights here.
      const fen = `${placement} ${turn} ${castlingField(grid) || "-"} ${enPassant} 0 1`;
      transientRead = fen !== stablePosition.fen;
      return stablePosition.fen;
    }
    if (!plausibleLayout(grid)) {
      transientRead = true;
      return stablePosition.fen ?? null;
    }

    if (syncCastlingLost(grid)) saveCastlingState();
    const fen = `${placement} ${turn} ${castlingField(grid) || "-"} ${enPassant} 0 1`;
    transientRead = false;
    stablePosition.lastMove = lastMoveKey;
    stablePosition.fen = fen;
    return fen;
  }

  function position() {
    const board = findBoard();
    const route = location.pathname;
    if (route !== lastRoute || (board && stablePosition.board !== board)) {
      // New game, new analysis route, or a rebuilt board: never carry the
      // previous position over.
      resetPositionState(board);
    }
    const fen = readFenInput();
    if (fen) return { fen };
    if (board) {
      if (boardFenCache.revision !== boardRevision) {
        const fresh = readBoardFen(board);
        boardFenCache.fen = fresh;
        boardFenCache.transient = transientRead;
        // Never cache a miss or a mid-drag/mid-animation fallback: nothing
        // will invalidate it afterwards, so it would hide the real position
        // until the next move or a reload.
        boardFenCache.revision = fresh && !transientRead ? boardRevision : -1;
      }
      if (boardFenCache.fen) {
        return boardFenCache.transient ? { fen: boardFenCache.fen, transient: true } : { fen: boardFenCache.fen };
      }
    }
    const moves = readMoves();
    if (moves.length) return { moves };
    return null;
  }

  function draw(data) {
    const board = findBoard();
    if (!board) return false;
    // Remember what is on the board so a palette change can repaint it
    // without waiting for a new analysis.
    lastData = data || null;
    const svg = ensureSvg(board.parentElement);
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    if (!data) {
      hideOdds();
      return true;
    }

    if (data.error) {
      hideOdds();
      drawChip(svg, { san: data.message || "coach offline" }, "error", 1, "#c96a5b");
      return true;
    }

    // Win odds follow the position even on the opponent's turn. Arrows and
    // chips stay gated to the coached side unless Opponent hints is on.
    const turn = data.turn;
    updateOdds(data);
    if (turn && !coachable(board, turn)) return true;

    const black = isFlipped(board);
    const lines = (data.lines && data.lines.length ? data.lines : data.best ? [data.best] : []).filter(
      (line) => line?.uci
    );
    const shown = lines.slice(0, 5);
    for (const line of shown) {
      drawArrow(svg, line.uci, black, line.rank || 1);
    }
    shown.forEach((line, index) => {
      const rank = line.rank || index + 1;
      drawChip(svg, line, "ok", rank, lineStyle(rank).color);
    });
    return true;
  }

  function configure(next) {
    config = { ...config, ...next };
    try {
      localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
    } catch {
      // private mode or storage denied: keep the in-memory config
    }
    const shared = sharedStorage();
    if (shared) {
      try {
        shared.set({ [CONFIG_STORAGE_KEY]: config });
      } catch {
        // storage unavailable
      }
    }
    syncPanel();
    return config;
  }

  const STYLE_ID = "kibitz-overlay-style";

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .kibitz-toggle { position:absolute; top:8px; right:8px; z-index:12; width:26px; height:26px; border-radius:50%;
        border:1px solid #463d2e; background:rgba(20,17,12,.85); color:#d9a84e; font:700 12px/1 system-ui;
        cursor:grab; display:grid; place-items:center; padding:0; opacity:.6; transition:opacity .15s; touch-action:none; }
      .kibitz-toggle:hover, .kibitz-toggle:focus-visible { opacity:1; outline:2px solid #d9a84e; outline-offset:1px; }
      .kibitz-toggle.dragging { cursor:grabbing; opacity:1; }
      .kibitz-panel { position:absolute; top:40px; right:8px; z-index:12; width:208px; padding:12px; border-radius:10px;
        border:1px solid #463d2e; background:rgba(20,17,12,.96); display:flex; flex-direction:column; gap:10px;
        box-shadow:0 6px 20px rgba(0,0,0,.35); }
      .kibitz-panel[hidden] { display:none; }
      .kibitz-row { display:flex; align-items:center; justify-content:space-between; gap:10px;
        font:500 12px/1.3 "Instrument Sans", system-ui, sans-serif; color:#f1e8d5; }
      .kibitz-row[hidden] { display:none; }
      .kibitz-seg { display:flex; gap:2px; }
      .kibitz-seg button { width:22px; height:22px; border-radius:4px; border:1px solid #463d2e; background:transparent;
        color:#a89c86; font:600 11px/1 system-ui; cursor:pointer; padding:0; }
      .kibitz-seg button.on { background:#d9a84e; border-color:#d9a84e; color:#14110c; }
      .kibitz-panel select { background:#14110c; color:#f1e8d5; border:1px solid #463d2e; border-radius:4px;
        font:500 11px system-ui; padding:2px 4px; }
      .kibitz-panel input { accent-color:#d9a84e; margin:0; }
      .kibitz-odds { display:flex; flex-direction:column; gap:6px; padding:8px; border-radius:8px;
        background:rgba(217,168,78,.08); border:1px solid #463d2e; }
      .kibitz-odds[hidden] { display:none; }
      .kibitz-odds-head { display:flex; justify-content:space-between; align-items:baseline;
        font:600 10px/1 system-ui, sans-serif; color:#a89c86; text-transform:uppercase; letter-spacing:.07em; }
      .kibitz-odds-score { color:#d9a84e; font-size:12px; letter-spacing:0; }
      .kibitz-odds-bar { position:relative; height:8px; border-radius:4px; background:#2a2318; overflow:hidden; }
      .kibitz-odds-bar span { position:absolute; top:0; bottom:0; left:0; width:50%; background:#f1e8d5;
        transition:width .25s ease; }
      .kibitz-odds-legend { display:flex; justify-content:space-between; font:500 11px/1 system-ui, sans-serif; color:#a89c86; }
      .kibitz-odds-legend b { color:#f1e8d5; font-weight:600; }
      .kibitz-actions { display:grid; grid-template-columns:1fr 1fr; gap:6px; }
      .kibitz-btn { display:inline-flex; align-items:center; justify-content:center; padding:5px 6px; border-radius:5px;
        border:1px solid #463d2e; background:#1b1710; color:#f1e8d5; font:500 11px/1.2 system-ui, sans-serif;
        text-decoration:none; cursor:pointer; }
      .kibitz-btn:hover { border-color:#d9a84e; color:#d9a84e; }
      .kibitz-btn:disabled { opacity:.45; cursor:not-allowed; }
      .kibitz-pause-btn { min-width:64px; }
      .kibitz-pause-btn.paused { border-color:#d9a84e; background:rgba(217,168,78,.16); color:#d9a84e; }
      .kibitz-build { font:500 10px/1.2 system-ui, sans-serif; color:#a89c86; text-align:right; letter-spacing:.02em; }
      .kibitz-clock-note { margin:0; font:600 10px/1.3 system-ui, sans-serif; color:#d9a84e; }
      .kibitz-clock-note[hidden] { display:none; }
      .kibitz-keys { font:500 9px/1.3 system-ui, sans-serif; color:#8a806d; letter-spacing:.01em; }
      .kibitz-ui-hidden > .kibitz-toggle,
      .kibitz-ui-hidden > .kibitz-panel,
      .kibitz-ui-hidden > svg.kibitz-overlay,
      .kibitz-arrows-hidden > svg.kibitz-overlay { display:none !important; }
    `;
    document.head.appendChild(style);
  }

  function positionPanel(container, button, panel) {
    const cw = container.getBoundingClientRect();
    const bw = button.getBoundingClientRect();
    const panelWidth = panel.offsetWidth || 208;
    const panelHeight = panel.offsetHeight || 260;
    let left = bw.left - cw.left;
    let top = bw.top - cw.top + bw.height + 6;
    left = Math.min(Math.max(8, left), Math.max(8, cw.width - panelWidth - 8));
    if (top + panelHeight > cw.height - 8) {
      top = Math.max(8, bw.top - cw.top - panelHeight - 6);
    }
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
    panel.style.right = "auto";
  }

  function applyUiPosition(container) {
    const button = container.querySelector(":scope > .kibitz-toggle");
    const panel = container.querySelector(":scope > .kibitz-panel");
    if (!button || !panel) return;
    if (config.uiPos) {
      const size = button.offsetWidth || 26;
      const cw = container.getBoundingClientRect();
      button.style.left = `${Math.round(config.uiPos.fx * Math.max(0, cw.width - size))}px`;
      button.style.top = `${Math.round(config.uiPos.fy * Math.max(0, cw.height - size))}px`;
      button.style.right = "auto";
    } else {
      button.style.left = "";
      button.style.top = "";
      button.style.right = "";
    }
    positionPanel(container, button, panel);
  }

  function applyUiState(container) {
    if (!container) return;
    container.classList.toggle("kibitz-ui-hidden", uiHidden);
    container.classList.toggle("kibitz-arrows-hidden", arrowsHidden);
  }

  function togglePanel(container = findBoard()?.parentElement) {
    if (!container) return;
    const button = container.querySelector(":scope > .kibitz-toggle");
    const panel = container.querySelector(":scope > .kibitz-panel");
    if (!button || !panel) return;
    panel.hidden = !panel.hidden;
    button.setAttribute("aria-expanded", String(!panel.hidden));
    syncPanel();
    applyUiPosition(container);
  }

  function toggleUiHidden() {
    uiHidden = !uiHidden;
    applyUiState(findBoard()?.parentElement);
  }

  function toggleArrows() {
    arrowsHidden = !arrowsHidden;
    applyUiState(findBoard()?.parentElement);
  }

  function togglePaused() {
    applyConfig({ paused: !config.paused });
  }

  function isTypingTarget(node) {
    return (
      node instanceof Element &&
      (Boolean(node.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']")) ||
        Boolean(node.isContentEditable))
    );
  }

  function onKeyDown(event) {
    if (event.defaultPrevented || event.repeat || event.isComposing) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const active = document.activeElement;
    if (isTypingTarget(event.target) || isTypingTarget(active)) return;
    if (active?.closest?.("dialog[open], [role='dialog']")) return;
    const key = String(event.key || "").toLowerCase();
    if (key === "h") {
      event.preventDefault();
      toggleUiHidden();
    } else if (key === "a") {
      event.preventDefault();
      toggleArrows();
    } else if (key === "p") {
      event.preventDefault();
      togglePanel();
    } else if (key === "x") {
      event.preventDefault();
      togglePaused();
    } else if (key === "r") {
      if (String(config.engine || "").startsWith("maia3") && (Number(config.maia3Temp) || 0) > 0) {
        event.preventDefault();
        globalThis.__kibitzDriver?.refresh?.();
      }
    }
  }

  // The settings button can be dragged anywhere on the board; the panel
  // follows it and the spot is remembered per browser.
  function attachDrag(container, button, panel, onDragEnd, onDragStart) {
    let drag = null;
    button.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      onDragStart?.();
      const rect = container.getBoundingClientRect();
      const box = button.getBoundingClientRect();
      drag = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        offsetX: event.clientX - box.left,
        offsetY: event.clientY - box.top,
        moved: false,
        rect,
      };
      try {
        button.setPointerCapture?.(event.pointerId);
      } catch {
        // synthetic or already-released pointers cannot be captured
      }
      event.preventDefault();
    });
    button.addEventListener("pointermove", (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 4) return;
      drag.moved = true;
      button.classList.add("dragging");
      const size = button.offsetWidth || 26;
      const left = Math.min(Math.max(0, event.clientX - drag.offsetX - drag.rect.left), Math.max(0, drag.rect.width - size));
      const top = Math.min(Math.max(0, event.clientY - drag.offsetY - drag.rect.top), Math.max(0, drag.rect.height - size));
      button.style.left = `${left}px`;
      button.style.top = `${top}px`;
      button.style.right = "auto";
      positionPanel(container, button, panel);
    });
    const endDrag = (event) => {
      if (!drag) return;
      if (event?.pointerId !== undefined && event.pointerId !== drag.id) return;
      const moved = drag.moved;
      const pointerId = drag.id;
      drag = null;
      button.classList.remove("dragging");
      try {
        button.releasePointerCapture?.(pointerId);
      } catch {
        // capture may already be gone
      }
      if (!moved) return;
      onDragEnd?.();
      const rect = container.getBoundingClientRect();
      const box = button.getBoundingClientRect();
      const maxLeft = Math.max(1, rect.width - box.width);
      const maxTop = Math.max(1, rect.height - box.height);
      configure({
        uiPos: {
          fx: Math.min(1, Math.max(0, (box.left - rect.left) / maxLeft)),
          fy: Math.min(1, Math.max(0, (box.top - rect.top) / maxTop)),
        },
      });
    };
    button.addEventListener("pointerup", endDrag);
    button.addEventListener("pointercancel", endDrag);
    button.addEventListener("lostpointercapture", endDrag);
  }

  // Lichess's winning-chances curve, so "odds" match what lichess shows.
  function winChance(cp, mate) {
    if (typeof mate === "number") return mate > 0 ? 100 : 0;
    if (typeof cp !== "number") return null;
    return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
  }

  function updateOdds(data) {
    const box = document.querySelector(".kibitz-panel .kibitz-odds");
    if (!box) return;
    const line = data && !data.error && !data.cancelled ? data.lines?.[0] || data.best : null;
    const white = line ? winChance(line.whitePovCp ?? null, line.whitePovMate ?? null) : null;
    if (white === null) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.querySelector(".kibitz-odds-white").textContent = `${Math.round(white)}%`;
    box.querySelector(".kibitz-odds-black").textContent = `${Math.round(100 - white)}%`;
    box.querySelector(".kibitz-odds-bar span").style.width = `${white.toFixed(1)}%`;
    box.querySelector(".kibitz-odds-score").textContent = line.text || "";
  }

  function ensureUi(container) {
    ensureStyle();
    if (container.querySelector(":scope > .kibitz-toggle")) return;
    const button = document.createElement("button");
    button.className = "kibitz-toggle";
    button.type = "button";
    button.textContent = "K";
    button.title = "Kibitz coach settings (drag to move; H hide, A arrows, P panel, X pause, R re-sample)";
    button.setAttribute("aria-label", "Kibitz coach settings");
    button.setAttribute("aria-expanded", "false");

    const make = (tag, className, text) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    };
    const makeOption = (value, label) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      return option;
    };
    const makeRow = (labelText, id, control) => {
      const wrap = make("div", "kibitz-row");
      const label = make("label", "", labelText);
      label.htmlFor = id;
      wrap.append(label, control);
      return wrap;
    };

    const panel = make("div", "kibitz-panel");
    panel.hidden = true;

    const odds = make("div", "kibitz-odds");
    odds.hidden = true;
    const oddsHead = make("div", "kibitz-odds-head");
    oddsHead.append(make("span", "", "Win odds"), make("span", "kibitz-odds-score"));
    const oddsBar = make("div", "kibitz-odds-bar");
    oddsBar.append(make("span"));
    const oddsLegend = make("div", "kibitz-odds-legend");
    const oddsSide = (label, className) => {
      const side = make("span", "", `${label} `);
      side.append(make("b", className, "50%"));
      return side;
    };
    oddsLegend.append(oddsSide("White", "kibitz-odds-white"), oddsSide("Black", "kibitz-odds-black"));
    odds.append(oddsHead, oddsBar, oddsLegend);

    const movesRow = make("div", "kibitz-row");
    movesRow.append(make("span", "", "Top moves"));
    const movesSeg = make("div", "kibitz-seg");
    movesSeg.setAttribute("role", "group");
    movesSeg.setAttribute("aria-label", "Number of moves shown");
    for (const n of [1, 2, 3, 4, 5]) {
      const moveButton = make("button", "", String(n));
      moveButton.type = "button";
      moveButton.dataset.n = String(n);
      movesSeg.append(moveButton);
    }
    movesRow.append(movesSeg);

    const paletteSelect = make("select");
    paletteSelect.id = "kibitz-palette";
    for (const [id, palette] of Object.entries(PALETTES)) {
      paletteSelect.append(makeOption(id, palette.label));
    }

    const engineSelect = make("select");
    engineSelect.id = "kibitz-engine";
    engineSelect.append(makeOption("lite", "SF Lite"), makeOption("full", "SF Full"));
    const maiaGroup = make("optgroup");
    maiaGroup.label = "Maia";
    for (let rating = 1100; rating <= 1900; rating += 100) {
      maiaGroup.append(makeOption(`maia-${rating}`, `Maia ${rating}`));
    }
    engineSelect.append(maiaGroup);
    const maia3Group = make("optgroup");
    maia3Group.label = "Maia 3";
    for (const [id, label] of [
      ["maia3-5m", "Maia 3 5M"],
      ["maia3-23m", "Maia 3 23M"],
      ["maia3-79m", "Maia 3 79M"],
    ]) {
      maia3Group.append(makeOption(id, label));
    }
    engineSelect.append(maia3Group);

    const maia3EloSelect = make("select");
    maia3EloSelect.id = "kibitz-maia3-elo";
    const maia3Row = makeRow("Maia 3 Elo", "kibitz-maia3-elo", maia3EloSelect);
    maia3Row.id = "kibitz-maia3-row";

    const opponentInput = make("input");
    opponentInput.id = "kibitz-opp";
    opponentInput.type = "checkbox";

    const colorSelect = make("select");
    colorSelect.id = "kibitz-color";
    colorSelect.append(makeOption("auto", "Auto"), makeOption("white", "White"), makeOption("black", "Black"));

    const depthSelect = make("select");
    depthSelect.id = "kibitz-depth";

    const pauseButton = make("button", "kibitz-btn kibitz-pause-btn", "Active");
    pauseButton.type = "button";
    pauseButton.id = "kibitz-pause";

    const clockNote = make("p", "kibitz-clock-note");
    clockNote.hidden = true;
    const keysNote = make("div", "kibitz-keys", "H hide · A arrows · P panel · X pause · R re-sample");

    const actions = make("div", "kibitz-actions");
    const copyFenButton = make("button", "kibitz-btn", "Copy FEN");
    copyFenButton.type = "button";
    copyFenButton.id = "kibitz-copy-fen";
    const analysisAnchor = make("a", "kibitz-btn", "Open analysis");
    analysisAnchor.id = "kibitz-open-analysis";
    analysisAnchor.href = "https://lichess.org/analysis";
    analysisAnchor.target = "_blank";
    analysisAnchor.rel = "noreferrer";
    actions.append(copyFenButton, analysisAnchor);

    panel.append(
      odds,
      makeRow("Hints", "kibitz-pause", pauseButton),
      movesRow,
      makeRow("Arrow colors", "kibitz-palette", paletteSelect),
      makeRow("Engine", "kibitz-engine", engineSelect),
      maia3Row,
      makeRow("Opponent hints", "kibitz-opp", opponentInput),
      makeRow("Coach", "kibitz-color", colorSelect),
      makeRow("Depth", "kibitz-depth", depthSelect),
      clockNote,
      keysNote,
      actions,
      make("div", "kibitz-build", `Kibitz v${BUILD}`)
    );

    let suppressClick = false;
    attachDrag(
      container,
      button,
      panel,
      () => {
        suppressClick = true;
      },
      () => {
        suppressClick = false;
      }
    );

    button.addEventListener("click", () => {
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      togglePanel(container);
    });
    panel.querySelector("#kibitz-pause").addEventListener("click", () => {
      togglePaused();
    });
    panel.querySelector(".kibitz-seg").addEventListener("click", (event) => {
      const target = event.target.closest("button[data-n]");
      if (target) applyConfig({ multiPv: Number(target.dataset.n) });
    });
    panel.querySelector("#kibitz-palette").addEventListener("change", (event) => {
      const palette = event.target.value;
      if (PALETTES[palette]) applyConfig({ palette });
    });
    panel.querySelector("#kibitz-opp").addEventListener("change", (event) => {
      applyConfig({ showOpponent: event.target.checked });
    });
    panel.querySelector("#kibitz-color").addEventListener("change", (event) => {
      applyConfig({ myColor: event.target.value });
    });
    panel.querySelector("#kibitz-depth").addEventListener("change", (event) => {
      const depth = Number(event.target.value);
      if (Number.isFinite(depth) && depth >= 6) applyConfig({ depth });
    });
    panel.querySelector("#kibitz-engine").addEventListener("change", (event) => {
      applyConfig({ engine: event.target.value });
    });
    panel.querySelector("#kibitz-maia3-elo").addEventListener("change", (event) => {
      const elo = Number(event.target.value);
      if (Number.isFinite(elo) && elo >= 0) applyConfig({ maia3Elo: elo });
    });
    let copyTimer = null;
    const copyFenBtn = panel.querySelector("#kibitz-copy-fen");
    const analysisLink = panel.querySelector("#kibitz-open-analysis");
    const syncPositionActions = () => {
      const fen = globalThis.__kibitzDriver?.currentFen?.() || null;
      copyFenBtn.disabled = !fen;
      analysisLink.href = analysisUrl(fen);
    };
    copyFenBtn.addEventListener("click", () => {
      const fen = globalThis.__kibitzDriver?.currentFen?.();
      if (!fen) return;
      navigator.clipboard?.writeText(fen).then(() => {
        copyFenBtn.textContent = "Copied";
        clearTimeout(copyTimer);
        copyTimer = setTimeout(() => { copyFenBtn.textContent = "Copy FEN"; }, 1500);
      }).catch(() => {});
    });
    analysisLink.addEventListener("pointerdown", syncPositionActions);
    analysisLink.addEventListener("focus", syncPositionActions);

    container.append(button, panel);
    applyUiPosition(container);
    applyUiState(container);
    syncPanel();
  }

  function applyConfig(next) {
    configure(next);
    globalThis.__kibitzCoach?.configure(next);
    // Repaint the arrows already on the board so a palette change shows at once.
    if ("palette" in next && lastData) draw(lastData);
    globalThis.__kibitzDriver?.refresh?.();
  }

  function syncPanel() {
    const panel = document.querySelector(".kibitz-panel");
    if (!panel) return;
    const pauseBtn = panel.querySelector("#kibitz-pause");
    if (pauseBtn) {
      const paused = Boolean(config.paused);
      pauseBtn.textContent = paused ? "Paused" : "Active";
      pauseBtn.classList.toggle("paused", paused);
      pauseBtn.setAttribute("aria-pressed", String(paused));
      pauseBtn.title = paused ? "Resume hint requests (X)" : "Pause hint requests (X)";
    }
    for (const button of panel.querySelectorAll(".kibitz-seg button")) {
      button.classList.toggle("on", Number(button.dataset.n) === config.multiPv);
    }
    const paletteSelect = panel.querySelector("#kibitz-palette");
    if (paletteSelect) paletteSelect.value = PALETTES[config.palette] ? config.palette : "classic";
    panel.querySelector("#kibitz-opp").checked = Boolean(config.showOpponent);
    const colorSelect = panel.querySelector("#kibitz-color");
    colorSelect.value = config.myColor;
    const autoOption = colorSelect.querySelector('option[value="auto"]');
    if (autoOption) {
      const board = findBoard();
      autoOption.textContent = `Auto (${board && isFlipped(board) ? "Black" : "White"})`;
    }
    panel.querySelector("#kibitz-engine").value = config.engine || "lite";
    const maia = String(config.engine || "").startsWith("maia");
    const maia3Row = panel.querySelector("#kibitz-maia3-row");
    const maia3Elo = panel.querySelector("#kibitz-maia3-elo");
    if (maia3Row && maia3Elo) {
      maia3Row.hidden = !String(config.engine || "").startsWith("maia3-");
      if (!maia3Elo.options.length) {
        for (let rating = 600; rating <= 2600; rating += 100) {
          maia3Elo.add(new Option(String(rating), String(rating)));
        }
      }
      maia3Elo.value = String(config.maia3Elo || 1500);
    }
    const select = panel.querySelector("#kibitz-depth");
    select.disabled = maia;
    select.title = maia ? "Maia uses a fixed policy; depth does not apply" : "";
    const depths = [8, 10, 12, 14, 16, 18];
    if (!depths.includes(config.depth) && config.depth >= 6) depths.push(config.depth);
    depths.sort((a, b) => a - b);
    const wanted = depths.join(",");
    if ([...select.options].map((option) => option.value).join(",") !== wanted) {
      select.replaceChildren(...depths.map((depth) => new Option(String(depth), String(depth))));
    }
    const copyFenBtn = panel.querySelector("#kibitz-copy-fen");
    const analysisLink = panel.querySelector("#kibitz-open-analysis");
    if (copyFenBtn && analysisLink) {
      const fen = globalThis.__kibitzDriver?.currentFen?.() || null;
      copyFenBtn.disabled = !fen;
      analysisLink.href = analysisUrl(fen);
    }
    select.value = String(config.depth);
    void refreshEngineOptions();
  }

  function setLowTime(info) {
    const note = document.querySelector(".kibitz-panel .kibitz-clock-note");
    if (!note) return;
    note.hidden = !info;
    if (!info) {
      note.textContent = "";
      return;
    }
    const moves = info.multiPv === 1 ? " · 1 move" : "";
    note.textContent = `Low time ${clockLabel(info.seconds)} · depth ${info.depth}${moves}`;
  }

  let engineOptionsAt = 0;

  async function refreshEngineOptions() {
    const select = document.querySelector(".kibitz-panel #kibitz-engine");
    if (!select || Date.now() - engineOptionsAt < 5000) return;
    engineOptionsAt = Date.now();
    try {
      const response = await kibitzFetch("/api/engines", { timeout: 2500 });
      if (!response.ok) return;
      const data = JSON.parse(response.body);
      for (const item of data.engines || []) {
        const option = select.querySelector(`option[value="${item.id}"]`);
        if (!option) continue;
        if (!option.dataset.label) option.dataset.label = option.textContent;
        option.disabled = !item.available;
        option.textContent = item.available ? option.dataset.label : `${option.dataset.label} (not installed)`;
      }
    } catch {
      // server offline; leave the options usable
    }
  }

  observer = new MutationObserver((records) => {
    if (!records.some(boardMutation)) return;
    boardRevision++;
    lastBoardMutation = Date.now();
    const board = findBoard();
    if (!board) return;
    ensureSvg(board.parentElement);
    ensureUi(board.parentElement);
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["style", "class"],
  });

  // Safety net for SPA navigation: if the board was swapped without a
  // mutation we recognised, re-attach within a second.
  upkeepTimer = setInterval(() => {
    const board = findBoard();
    if (!board) return;
    if (
      !board.parentElement.querySelector(":scope > svg.kibitz-overlay") ||
      !board.parentElement.querySelector(":scope > .kibitz-toggle")
    ) {
      ensureSvg(board.parentElement);
      ensureUi(board.parentElement);
    }
    applyUiState(board.parentElement);
    if (config.uiPos) applyUiPosition(board.parentElement);
  }, 1000);

  const initialBoard = findBoard();
  if (initialBoard) {
    ensureSvg(initialBoard.parentElement);
    ensureUi(initialBoard.parentElement);
    applyUiState(initialBoard.parentElement);
  }
  document.addEventListener("keydown", onKeyDown);

  const api = {
    position,
    draw,
    clear: clearSvg,
    isEmpty: () => {
      const svg = document.querySelector("svg.kibitz-overlay");
      return !svg || svg.childElementCount === 0;
    },
    configure,
    refreshPanel: syncPanel,
    lowTime,
    setLowTime,
    palettes: PALETTES,
    myTurn: (turn) => {
      const board = findBoard();
      if (!board) return true;
      return coachable(board, turn);
    },
    coachedColor: () => {
      const board = findBoard();
      return board ? myColor(board) : "w";
    },
    orientation: () => {
      const board = findBoard();
      return board ? isFlipped(board) : false;
    },
    invalidate: () => {
      boardRevision++;
    },
    destroy: () => {
      observer?.disconnect();
      clearInterval(upkeepTimer);
      if (storageListener) {
        try {
          chrome.storage.onChanged.removeListener(storageListener);
        } catch {
          // listener already gone
        }
        storageListener = null;
      }
      boardEl = null;
      boardFenCache.revision = -1;
      document.removeEventListener("keydown", onKeyDown);
      document.querySelectorAll("svg.kibitz-overlay, .kibitz-toggle, .kibitz-panel").forEach((el) => el.remove());
      document.getElementById(STYLE_ID)?.remove();
      delete globalThis.__kibitzOverlay;
    },
  };
  Object.defineProperty(api, "config", { get: () => config });
  globalThis.__kibitzOverlay = api;

  // Shared settings with the toolbar popup and other tabs. The tab's
  // localStorage stays the fast local copy; chrome.storage is the sync bus.
  function applyRemoteConfig(remote) {
    if (!remote || typeof remote !== "object") return;
    const next = { ...config, ...remote };
    if (JSON.stringify(next) === JSON.stringify(config)) return;
    const paletteChanged = next.palette !== config.palette;
    config = next;
    try {
      localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
    } catch {
      // storage denied
    }
    syncPanel();
    const board = findBoard();
    if (board?.parentElement) applyUiPosition(board.parentElement);
    // Another tab changed the palette: repaint the arrows already shown.
    if (paletteChanged && lastData) draw(lastData);
    globalThis.__kibitzDriver?.refresh?.();
  }

  const shared = sharedStorage();
  if (shared && globalThis.chrome?.storage?.onChanged) {
    storageGet(shared, CONFIG_STORAGE_KEY).then((data) => {
      const remote = data?.[CONFIG_STORAGE_KEY];
      if (remote && typeof remote === "object") {
        applyRemoteConfig(remote);
      } else {
        // First run: move this tab's existing settings into shared storage.
        storageSet(shared, { [CONFIG_STORAGE_KEY]: config });
      }
    });
    storageListener = (changes, area) => {
      if (area !== "local" || !changes[CONFIG_STORAGE_KEY]) return;
      applyRemoteConfig(changes[CONFIG_STORAGE_KEY].newValue);
    };
    try {
      chrome.storage.onChanged.addListener(storageListener);
    } catch {
      // listener unavailable
    }
  }

  return "kibitz overlay ready";
})();