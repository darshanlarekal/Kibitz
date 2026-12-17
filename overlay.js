// Passive coach overlay for the lichess board.
// It reads the shown position and draws the hints that are pushed in;
// the Stockfish search happens outside the page (the local Kibitz server,
// or the extension's built-in engine when the server is offline).
(() => {
  const NS = "http://www.w3.org/2000/svg";
  const CONFIG_KEY = "kibitz.overlay.config";
  const CONFIG_STORAGE_KEY = "kibitz.config";
  const BUILD = "1.0.0";

  globalThis.__kibitzOverlay?.destroy();

  const defaults = { multiPv: 3, palette: "classic", showOpponent: false, showEvalBar: false, myColor: "auto", depth: 12, uiPos: null, engine: "lite", maia3Elo: 1500, maia3Temp: 0, maia3TopP: 1, paused: false, openingFocus: null };
  let config = { ...defaults };
  let storageListener = null;
  let uiHidden = false;
  let arrowsHidden = false;
  const OPENING_LIST_PAGE = 40;
  let openingBook = null;
  let openingBookLoading = false;
  let openingBookFailed = false;
  let openingQuery = "";
  let openingListLimit = OPENING_LIST_PAGE;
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
  const boardFenCache = { revision: -1, board: null, position: null };

  const VARIANTS = new Set(["antichess", "atomic", "chess960", "crazyhouse", "horde", "kingofthehill", "racingkings", "threecheck"]);

  function unsupportedVariant(board) {
    const route = /^\/(?:analysis|variant)\/([a-z0-9]+)(?:\/|$)/i.exec(location.pathname)?.[1];
    const declared = board?.closest("[data-variant]")?.dataset.variant;
    if (VARIANTS.has(route?.toLowerCase()) || VARIANTS.has(declared?.toLowerCase())) return true;
    return [...document.querySelectorAll('.game__meta .setup a[href^="/variant/"]')]
      .some((link) => VARIANTS.has(link.pathname.split("/")[2]?.toLowerCase()));
  }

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
    if (element?.closest?.(".kibitz-overlay, .kibitz-toggle, .kibitz-panel, .kibitz-announcement, .kibitz-eval-bar")) return false;
    if (element?.closest?.("cg-board, .cg-wrap, .tview2")) return true;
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

  function moveElements() {
    const tree = document.querySelector(".tview2");
    if (tree) {
      const treeMoves = [...tree.querySelectorAll("move")];
      if (treeMoves.length) return treeMoves;
    }
    // Lichess obfuscates the live round move list tags and active class.
    const live = [...document.querySelectorAll("DV2X aux8")];
    if (live.length) return live;
    const legacy = [...document.querySelectorAll("move")];
    if (legacy.length) return legacy;
    return [...document.querySelectorAll("aux8")];
  }

  function isActiveMove(move) {
    return Boolean(move.classList?.contains?.("active") || move.classList?.contains?.("bfCf"));
  }

  function viewingHistory() {
    const moves = moveElements();
    if (!moves.length) return false;
    const active = moves.filter(isActiveMove).pop();
    if (active) return moves.indexOf(active) !== moves.length - 1;
    // On a live game returning to the initial position leaves no active move,
    // but the move list is non-empty and the board is back at the setup.
    const observed = boardFenCache.position;
    return Boolean(
      observed?.moves?.length === 0 &&
      observed.boardFen.startsWith("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w")
    );
  }

  function runningClock() {
    // Review can leave the last clock marked running even after navigating to a different ply.
    if (
      /^\/(?:analysis|study)(?:\/|$)/.test(location.pathname) ||
      document.querySelector(".tview2 move") ||
      viewingHistory()
    ) return null;
    return document.querySelector(".rclock.running");
  }

  function clockSeconds(turn) {
    const clock = runningClock();
    if (!clock?.classList.contains(turn === "w" ? "rclock-white" : "rclock-black")) return null;
    const text = clock.textContent.trim();
    if (!/^(?:\d+:){0,2}\d+(?:\.\d+)?$/.test(text)) return null;
    return text.split(":").reduce((seconds, part) => seconds * 60 + Number(part), 0);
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

  function webBoardUrl(fen) {
    const base = "https://darshanlarekal.github.io/Kibitz/";
    return fen ? `${base}#?fen=${encodeURIComponent(fen)}` : base;
  }

  function openingGuideInfo() {
    const guide = globalThis.__kibitzOpening;
    if (!guide) return null;
    const focus = guide.focusFromOpening?.(config.openingFocus) ?? null;
    const pos = position();
    if (!pos || pos.transient || pos.unsupported) return focus ? { focus, pending: true } : null;
    const fen = pos.fen || pos.boardFen || "";
    let played;
    if (Array.isArray(pos.moves)) played = guide.normalizeMoves(pos.moves);
    else if (fen.startsWith(`${guide.START_PLACEMENT} w`)) played = [];
    else return { focus, unknown: true };
    const board = findBoard();
    const playerColor = board ? myColor(board) : "w";
    const progress = focus ? guide.openingProgress(focus, played, playerColor) : null;
    const turn = fen.split(" ")[1];
    const sideToMove = turn === "w" || turn === "b" ? turn : (played.length % 2 ? "b" : "w");
    const info = { focus, pos, played, playerColor, sideToMove, progress, current: null, suggestedUci: null };
    if (progress?.status === "on-line" && progress.suggestedColor === playerColor) {
      const uci = focus.ucis?.[played.length];
      if (typeof uci === "string" && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) info.suggestedUci = uci;
    }
    if (openingBook) info.current = guide.bookPosition(openingBook, played, fen);
    else if (!openingBookLoading && !openingBookFailed) loadOpeningBook();
    return info;
  }

  function loadOpeningBook() {
    const guide = globalThis.__kibitzOpening;
    if (!guide?.getBook || openingBookLoading || openingBookFailed) return;
    openingBookLoading = true;
    guide.getBook().then((book) => {
      openingBook = book;
      openingBookLoading = false;
      openingBookFailed = false;
      syncPanel();
    }, () => {
      openingBookLoading = false;
      openingBookFailed = true;
      syncPanel();
    });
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
    svg.setAttribute("focusable", "false");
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

  // Dark badges need light numbers; on the dark move chip use a lighter
  // shade of the same hue. Width and numbering never depend on the palette.
  const RANKS = [
    { width: 0.16, classic: "#94c74e", high: "#ffe600", cb: "#e69f00", opacity: 0.9 },
    { width: 0.125, classic: "#7bb03f", high: "#00e5ff", cb: "#56b4e9", opacity: 0.72 },
    { width: 0.1, classic: "#649433", high: "#ff4fd8", cb: "#cc79a7", opacity: 0.58 },
    { width: 0.085, classic: "#527a29", high: "#ffffff", cb: "#f0e442", opacity: 0.48 },
    { width: 0.07, classic: "#446620", high: "#ff8a00", cb: "#0072b2", opacity: 0.4 },
  ];
  const CHIP_COLORS = { "#527a29": "#accc7e", "#446620": "#90ad68", "#0072b2": "#8dcfff" };
  const PALETTES = { classic: "Classic", high: "High contrast", cb: "Color-blind safe" };
  const OUTLINE_COLOR = "#14110c";
  let lastData = null;

  function activePalette() {
    return Object.hasOwn(PALETTES, config.palette) ? config.palette : "classic";
  }

  function drawArrow(svg, uci, black, rank, palette) {
    const style = RANKS[rank - 1];
    const color = style[palette];
    const outline = palette !== "classic";
    const opacity = outline ? 1 : style.opacity;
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
    if (outline) {
      const halo = document.createElementNS(NS, "path");
      halo.setAttribute("d", shaftPath);
      halo.setAttribute("stroke", OUTLINE_COLOR);
      halo.setAttribute("stroke-width", String(style.width + 0.05));
      halo.setAttribute("stroke-linecap", "round");
      halo.setAttribute("fill", "none");
      halo.setAttribute("opacity", "0.85");
      svg.append(halo);
    }

    const shaft = document.createElementNS(NS, "path");
    shaft.setAttribute("d", shaftPath);
    shaft.setAttribute("stroke", color);
    shaft.setAttribute("stroke-width", String(style.width));
    shaft.setAttribute("stroke-linecap", "round");
    shaft.setAttribute("fill", "none");
    shaft.setAttribute("opacity", String(opacity));

    const tip = document.createElementNS(NS, "path");
    tip.setAttribute(
      "d",
      `M ${tx} ${ty} L ${ex + px * half} ${ey + py * half} L ${ex - px * half} ${ey - py * half} Z`
    );
    tip.setAttribute("fill", color);
    tip.setAttribute("opacity", String(opacity));
    if (outline) {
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
    disc.setAttribute("fill", color);
    disc.setAttribute("stroke", OUTLINE_COLOR);
    disc.setAttribute("stroke-width", outline ? "0.035" : "0.02");

    const num = document.createElementNS(NS, "text");
    num.setAttribute("x", String(bx));
    num.setAttribute("y", String(by));
    num.setAttribute("text-anchor", "middle");
    num.setAttribute("dominant-baseline", "central");
    num.setAttribute("font-family", "Instrument Sans, system-ui, sans-serif");
    num.setAttribute("font-size", String(radius * 1.15));
    num.setAttribute("font-weight", "700");
    num.setAttribute("fill", CHIP_COLORS[color] ? "#ffffff" : OUTLINE_COLOR);
    num.textContent = String(rank);

    svg.append(disc, num);
  }

  function drawBookArrow(svg, uci, black) {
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
    const head = Math.min(0.42, len * 0.45);
    const shaftEnd = Math.max(0, len - head);
    const ex = fx + ux * shaftEnd;
    const ey = fy + uy * shaftEnd;
    const half = head * 0.55;
    const px = -uy;
    const py = ux;
    const path = `M ${fx} ${fy} L ${ex} ${ey}`;
    const halo = document.createElementNS(NS, "path");
    halo.setAttribute("d", path);
    halo.setAttribute("stroke", OUTLINE_COLOR);
    halo.setAttribute("stroke-width", "0.18");
    halo.setAttribute("stroke-linecap", "round");
    halo.setAttribute("stroke-dasharray", "0.16 0.08");
    halo.setAttribute("fill", "none");
    halo.setAttribute("opacity", "0.88");
    halo.setAttribute("data-kibitz-book-arrow", "1");
    const shaft = document.createElementNS(NS, "path");
    shaft.setAttribute("d", path);
    shaft.setAttribute("stroke", "#f1e8d5");
    shaft.setAttribute("stroke-width", "0.11");
    shaft.setAttribute("stroke-linecap", "round");
    shaft.setAttribute("stroke-dasharray", "0.16 0.08");
    shaft.setAttribute("fill", "none");
    shaft.setAttribute("opacity", "0.96");
    const tip = document.createElementNS(NS, "path");
    tip.setAttribute(
      "d",
      `M ${tx} ${ty} L ${ex + px * half} ${ey + py * half} L ${ex - px * half} ${ey - py * half} Z`
    );
    tip.setAttribute("fill", "#f1e8d5");
    tip.setAttribute("stroke", OUTLINE_COLOR);
    tip.setAttribute("stroke-width", "0.03");
    tip.setAttribute("stroke-linejoin", "round");
    tip.setAttribute("opacity", "0.96");
    tip.setAttribute("data-kibitz-book-arrow", "1");
    svg.append(halo, shaft, tip);
  }

  function drawOpeningArrow(svg) {
    if (config.paused) return;
    const info = openingGuideInfo();
    if (!info || info.pending || info.unknown || !info.suggestedUci) return;
    if (info.sideToMove && info.progress?.suggestedColor &&
        info.sideToMove !== info.progress.suggestedColor) return;
    const board = findBoard();
    if (!board) return;
    drawBookArrow(svg, info.suggestedUci, isFlipped(board));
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
    rect.setAttribute("stroke", tone === "error" ? "#c96a5b" : "#463d2e");
    rect.setAttribute("stroke-width", "0.015");

    const label = document.createElementNS(NS, "text");
    label.setAttribute("x", "0.24");
    label.setAttribute("y", String(y + 0.215));
    label.setAttribute("font-family", "Instrument Sans, system-ui, sans-serif");
    label.setAttribute("font-size", "0.16");

    const numSpan = document.createElementNS(NS, "tspan");
    numSpan.setAttribute("fill", CHIP_COLORS[color] || color);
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
    const bar = document.querySelector(".kibitz-eval-bar");
    if (bar) bar.hidden = true;
  }

  function clearSvg() {
    lastData = null;
    const board = findBoard();
    hideOdds();
    if (!board) return;
    const svg = ensureSvg(board.parentElement);
    while (svg.firstChild) svg.removeChild(svg.firstChild);
  }

  function readFenInput(placement) {
    for (const input of document.querySelectorAll("input")) {
      const value = (input.value || "").trim();
      if (input.offsetParent === null) continue;
      if (!/^[rnbqkpRNBQKP1-8/]+ [wb] [KQkq-]+ (?:[a-h][36]|-) \d+ \d+$/.test(value)) continue;
      if (!placement || value.split(" ", 1)[0] === placement) return value;
    }
    return null;
  }

  function readMoves(atStart = false) {
    const moves = moveElements();
    if (!moves.length) return [];
    const active = moves.filter(isActiveMove).pop();
    if (atStart && !active) return [];
    const upto = active ? moves.indexOf(active) + 1 : moves.length;
    return moves
      .slice(0, upto)
      .map((move) => (move.querySelector("san")?.textContent || move.textContent || "")
        .trim()
        .replace(/\s*½\?$/, "")
        .replace(/[!?]+$/, ""))
      .filter(Boolean);
  }

  const TYPE_LETTER = { pawn: "p", knight: "n", bishop: "b", rook: "r", queen: "q", king: "k" };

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

  function readBoardPosition(board) {
    const size = board.getBoundingClientRect().width / 8;
    const pieces = [...board.querySelectorAll("piece")];
    if (!size || !pieces.length) return null;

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
      if (!square || square.rank < 0 || square.rank > 7 || square.file < 0 || square.file > 7) continue;
      const cls = el.getAttribute("class") || "";
      const type = cls.match(/pawn|knight|bishop|rook|queen|king/)?.[0];
      if (!type) continue;
      const letter = TYPE_LETTER[type];
      grid[square.rank][square.file] = cls.includes("white") ? letter.toUpperCase() : letter;
    }

    if (!plausibleLayout(grid)) return null;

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
    const moves = readMoves(placement === "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR" && !lastSquares.length);
    let turn = moves.length % 2 ? "b" : "w";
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

    // The visible layout alone cannot prove that a king or rook has never moved.
    return { boardFen: `${placement} ${turn} - ${enPassant} 0 1`, moves };
  }

  function position() {
    const board = findBoard();
    if (unsupportedVariant(board)) return { unsupported: true };
    if (board && (board.querySelector("piece.dragging") || Date.now() - lastBoardMutation < 260)) {
      return { transient: true };
    }
    const route = location.pathname;
    if (route !== lastRoute || boardFenCache.board !== board) {
      lastRoute = route;
      boardFenCache.board = board;
      boardFenCache.revision = -1;
      boardFenCache.position = null;
    }
    if (board && boardFenCache.revision !== boardRevision) {
      boardFenCache.position = readBoardPosition(board);
      if (boardFenCache.position) boardFenCache.revision = boardRevision;
    }
    const observed = boardFenCache.position;
    const fen = readFenInput(observed?.boardFen.split(" ", 1)[0]);
    if (fen) return { fen, moves: observed?.moves };
    if (observed) return observed;
    const moves = readMoves();
    return moves.length ? { moves } : null;
  }

  function draw(data) {
    const board = findBoard();
    if (!board) return false;
    lastData = data;
    const svg = ensureSvg(board.parentElement);
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    if (!data) {
      hideOdds();
      return true;
    }

    if (data.error) {
      hideOdds();
      drawChip(svg, { san: data.message || "coach offline" }, "error", 1, "#c96a5b");
      drawOpeningArrow(svg);
      return true;
    }

    // Win odds follow the position even on the opponent's turn. Arrows and
    // chips stay gated to the coached side unless Opponent hints is on.
    const turn = data.turn;
    const black = isFlipped(board);
    updateOdds(data, black);
    if (turn && !coachable(board, turn)) return true;

    const lines = (data.lines && data.lines.length ? data.lines : data.best ? [data.best] : []).filter(
      (line) => line?.uci
    );
    const shown = lines.slice(0, RANKS.length);
    const palette = activePalette();
    shown.forEach((line, index) => drawArrow(svg, line.uci, black, line.rank || index + 1, palette));
    drawOpeningArrow(svg);
    shown.forEach((line, index) => {
      const rank = line.rank || index + 1;
      drawChip(svg, line, "ok", rank, RANKS[rank - 1][palette]);
    });
    return true;
  }

  function configure(next) {
    const previous = config.palette;
    config = { ...config, ...next };
    if (previous !== config.palette && lastData) draw(lastData);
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
  let panelResize;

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
      .kibitz-panel { position:absolute; top:40px; right:8px; z-index:12; box-sizing:content-box; width:208px; padding:12px; border-radius:10px;
        border:1px solid #463d2e; background:rgba(20,17,12,.96); display:flex; flex-direction:column; gap:10px;
        max-height:calc(min(var(--kibitz-room, 100%), 100% - 48px) - 26px);
        overflow-y:auto; overscroll-behavior:contain; scrollbar-width:thin; color-scheme:dark;
        box-shadow:0 6px 20px rgba(0,0,0,.35); }
      .kibitz-panel[hidden] { display:none; }
      .kibitz-panel > * { flex:none; }
      .kibitz-panel :focus-visible { outline:2px solid #d9a84e; outline-offset:2px; }
      .kibitz-announcement { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); }
      .kibitz-row { display:flex; align-items:center; justify-content:space-between; gap:10px;
        font:500 12px/1.3 "Instrument Sans", system-ui, sans-serif; color:#f1e8d5; }
      .kibitz-row[hidden] { display:none; }
      .kibitz-seg { display:flex; gap:2px; }
      .kibitz-seg button { width:22px; height:22px; border-radius:4px; border:1px solid #463d2e; background:transparent;
        color:#a89c86; font:600 11px/1 system-ui; cursor:pointer; padding:0; }
      .kibitz-seg button.on { background:#d9a84e; border-color:#d9a84e; color:#14110c; }
      .kibitz-panel select { box-sizing:border-box; min-width:0; max-width:100%;
        background:#14110c; color:#f1e8d5; border:1px solid #463d2e; border-radius:4px;
        font:500 11px system-ui; padding:2px 4px; }
      .kibitz-panel select:disabled { opacity:.45; cursor:not-allowed; }
      .kibitz-panel input { accent-color:#d9a84e; margin:0; }
      .kibitz-odds { display:flex; flex-direction:column; gap:6px; padding:8px; border-radius:8px;
        background:rgba(217,168,78,.08); border:1px solid #463d2e; }
      .kibitz-odds[hidden] { display:none; }
      .kibitz-opening { display:flex; flex-direction:column; gap:6px; padding:8px; border-radius:8px;
        background:rgba(217,168,78,.08); border:1px solid #463d2e; }
      .kibitz-opening[hidden] { display:none; }
      .kibitz-opening-head { display:flex; align-items:center; justify-content:space-between; gap:6px; }
      .kibitz-opening-title { font:600 11px/1.3 system-ui, sans-serif; color:#d9a84e; overflow-wrap:anywhere; }
      .kibitz-opening-clear { padding:2px 6px; font-size:10px; }
      .kibitz-opening-clear[hidden] { display:none; }
      .kibitz-opening-warning { margin:0; font:600 10px/1.3 system-ui, sans-serif; color:#e0a880; }
      .kibitz-opening-status { margin:0; font:500 11px/1.35 system-ui, sans-serif; color:#f1e8d5; }
      .kibitz-opening-note { margin:0; font:500 10px/1.3 system-ui, sans-serif; color:#a89c86; }
      .kibitz-opening-search { box-sizing:border-box; width:100%; background:#14110c; color:#f1e8d5;
        border:1px solid #463d2e; border-radius:5px; padding:4px 6px; font:500 10.5px system-ui, sans-serif; }
      .kibitz-opening-search[hidden] { display:none; }
      .kibitz-opening-search::placeholder { color:#8d816c; }
      .kibitz-opening-choices { display:flex; flex-direction:column; gap:4px; max-height:210px; overflow-y:auto; scrollbar-width:thin; }
      .kibitz-opening-choice { text-align:left; padding:5px 6px; border-radius:5px; border:1px solid #463d2e;
        background:#1b1710; color:#f1e8d5; font:500 10.5px/1.3 system-ui, sans-serif; cursor:pointer; }
      .kibitz-opening-choice:hover { border-color:#d9a84e; color:#d9a84e; }
      .kibitz-compact .kibitz-opening-choice { min-height:44px; font-size:13px; }
      .kibitz-eval-bar { position:absolute; left:0; top:5%; bottom:5%; width:clamp(4px, .9%, 6px);
        z-index:9; pointer-events:none; overflow:hidden; border-radius:3px; background:#211e19;
        box-shadow:0 0 0 1px #463d2e; display:flex; }
      .kibitz-eval-bar[hidden] { display:none; }
      .kibitz-eval-bar span { width:100%; background:#f1e8d5; }
      .kibitz-odds-head { display:flex; justify-content:space-between; align-items:baseline;
        font:600 10px/1 system-ui, sans-serif; color:#a89c86; text-transform:uppercase; letter-spacing:.07em; }
      .kibitz-odds-score { color:#d9a84e; font-size:12px; letter-spacing:0; }
      .kibitz-odds-bar { position:relative; height:8px; border-radius:4px; background:#2a2318; overflow:hidden; }
      .kibitz-odds-bar span { position:absolute; top:0; bottom:0; left:0; width:50%; background:#f1e8d5;
        transition:width .25s ease; }
      .kibitz-odds-legend { display:flex; justify-content:space-between; font:500 11px/1 system-ui, sans-serif; color:#a89c86; }
      .kibitz-odds-legend b { color:#f1e8d5; font-weight:600; }
      .kibitz-actions { display:grid; grid-template-columns:1fr 1fr; gap:6px; }
      .kibitz-actions > a { grid-column:1 / -1; }
      .kibitz-actions .kibitz-btn:focus-visible { outline:2px solid #d9a84e; outline-offset:1px; }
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
      .kibitz-engine-status { margin:0; font:500 11px/1.3 system-ui, sans-serif; color:#d9a84e; }
      .kibitz-engine-status:empty { display:none; }
      .kibitz-engine-status[data-kibitz-engine-state="ready"] { color:#b9ad98; }
      .kibitz-keys { font:500 9px/1.3 system-ui, sans-serif; color:#8a806d; letter-spacing:.01em; }
      .kibitz-ui-hidden > .kibitz-announcement,
      .kibitz-arrows-hidden > .kibitz-announcement,
      .kibitz-ui-hidden > .kibitz-eval-bar,
      .kibitz-ui-hidden > .kibitz-toggle,
      .kibitz-ui-hidden > .kibitz-panel,
      .kibitz-ui-hidden > svg.kibitz-overlay,
      .kibitz-arrows-hidden > svg.kibitz-overlay { display:none !important; }
      .kibitz-touch-actions { display:none; }
      .kibitz-toggle.kibitz-compact { width:44px; height:44px; font-size:15px; opacity:.9; }
      .kibitz-panel.kibitz-compact { box-sizing:border-box; width:min(352px, 100% - 16px); padding:10px; gap:6px;
        max-height:min(var(--kibitz-room), 100vh - 72px); overflow-y:auto; overscroll-behavior:contain; color-scheme:dark; }
      .kibitz-compact > * { flex-shrink:0; }
      .kibitz-compact .kibitz-row { flex-wrap:wrap; gap:4px; font-size:13px; }
      .kibitz-compact .kibitz-row label { flex:1; display:flex; align-items:center; min-height:44px; }
      .kibitz-compact :is(select, .kibitz-btn, .kibitz-seg button) { min-height:44px; font-size:13px; }
      .kibitz-compact .kibitz-seg button { width:44px; }
      .kibitz-compact input[type=checkbox] { width:24px; height:24px; }
      .kibitz-compact .kibitz-touch-actions { display:flex; gap:6px; }
      .kibitz-touch-actions button { flex:1; }
      .kibitz-touch-actions button[hidden], .kibitz-compact .kibitz-keys { display:none; }
    `;
    document.head.appendChild(style);
  }

  function positionPanel(container, button, panel) {
    if (panel.hidden) return;
    const cw = container.getBoundingClientRect();
    const bw = button.getBoundingClientRect();
    // Reserve the edge inset and the gap on the roomier side of the draggable K.
    const room = Math.max(cw.bottom - bw.bottom, bw.top - cw.top) - 14;
    panel.style.setProperty("--kibitz-room", `${Math.max(0, Math.floor(room))}px`);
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
    if (!panel.hidden) panel.scrollTop = 0;
    syncPanel();
    applyUiPosition(container);
    const focus = panel.hidden ? button : panel.querySelector("#kibitz-pause");
    focus.focus({ preventScroll: true });
  }

  function toggleUiHidden() {
    uiHidden = !uiHidden;
    applyUiState(findBoard()?.parentElement);
    globalThis.__kibitzDriver?.syncStatus();
  }

  function toggleArrows() {
    arrowsHidden = !arrowsHidden;
    applyUiState(findBoard()?.parentElement);
    const button = document.querySelector("#kibitz-arrows");
    if (button) button.textContent = arrowsHidden ? "Show arrows" : "Hide arrows";
  }

  function canResample() {
    return String(config.engine || "").startsWith("maia3-") && Number(config.maia3Temp) > 0;
  }

  function resample() {
    globalThis.__kibitzDriver?.refresh?.({ resample: true });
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
    const dialog = active?.closest?.("dialog[open], [role='dialog']");
    if (dialog && !dialog.classList.contains("kibitz-panel")) return;
    const key = String(event.key || "").toLowerCase();
    if (dialog && key === "escape") {
      event.preventDefault();
      togglePanel(dialog.parentElement);
      return;
    }
    if (isTypingTarget(event.target) || isTypingTarget(active)) return;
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
    } else if (key === "r" && canResample()) {
      event.preventDefault();
      resample();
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

  function updateOdds(data, black) {
    const box = document.querySelector(".kibitz-panel .kibitz-odds");
    if (!box) return;
    const line = data?.eval;
    const white = line ? winChance(line.whitePovCp ?? null, line.whitePovMate ?? null) : null;
    if (white === null) return hideOdds();
    const share = `${white.toFixed(1)}%`;
    box.hidden = false;
    box.querySelector(".kibitz-odds-white").textContent = `${Math.round(white)}%`;
    box.querySelector(".kibitz-odds-black").textContent = `${Math.round(100 - white)}%`;
    box.querySelector(".kibitz-odds-bar span").style.width = share;
    box.querySelector(".kibitz-odds-score").textContent = line.text || "";

    const bar = document.querySelector(".kibitz-eval-bar");
    bar.style.flexDirection = black ? "column" : "column-reverse";
    bar.firstElementChild.style.height = share;
    bar.hidden = !config.showEvalBar;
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
    button.setAttribute("aria-haspopup", "dialog");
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

    const announcement = make("div", "kibitz-announcement");
    announcement.setAttribute("role", "status");
    announcement.setAttribute("aria-live", "polite");
    announcement.setAttribute("aria-atomic", "true");

    const panel = make("div", "kibitz-panel");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Kibitz coach settings");
    panel.hidden = true;

    const evalBar = make("div", "kibitz-eval-bar");
    evalBar.setAttribute("aria-hidden", "true");
    evalBar.hidden = true;
    evalBar.append(make("span"));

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

    const openingCard = make("div", "kibitz-opening");
    openingCard.hidden = true;
    const openingHead = make("div", "kibitz-opening-head");
    const openingTitle = make("span", "kibitz-opening-title");
    const openingClear = make("button", "kibitz-btn kibitz-opening-clear", "Clear");
    openingClear.type = "button";
    openingClear.addEventListener("click", () => {
      openingQuery = "";
      openingListLimit = OPENING_LIST_PAGE;
      applyConfig({ openingFocus: null });
    });
    openingHead.append(openingTitle, openingClear);
    const openingWarning = make("p", "kibitz-opening-warning", "Unrated games only · not for rated play");
    const openingStatus = make("p", "kibitz-opening-status");
    openingStatus.setAttribute("role", "status");
    const openingSearch = make("input", "kibitz-opening-search");
    openingSearch.type = "search";
    openingSearch.placeholder = "Search openings (name or ECO)";
    openingSearch.autocomplete = "off";
    openingSearch.setAttribute("aria-label", "Search openings compatible with this game");
    openingSearch.addEventListener("input", () => {
      openingQuery = openingSearch.value;
      openingListLimit = OPENING_LIST_PAGE;
      syncOpeningPanel(panel);
    });
    const openingChoices = make("div", "kibitz-opening-choices");
    openingChoices.setAttribute("role", "group");
    openingChoices.setAttribute("aria-label", "Opening choices");
    const openingNote = make("p", "kibitz-opening-note");
    openingNote.hidden = true;
    openingCard.append(openingHead, openingWarning, openingStatus, openingSearch, openingChoices, openingNote);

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
    for (const [value, label] of Object.entries(PALETTES)) paletteSelect.append(makeOption(value, label));
    paletteSelect.addEventListener("change", () => configure({ palette: paletteSelect.value }));

    const engineStatus = make("p", "kibitz-engine-status");
    engineStatus.id = "kibitz-engine-status";
    engineStatus.setAttribute("role", "status");
    engineStatus.setAttribute("aria-atomic", "true");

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

    const maia3TempSelect = make("select");
    maia3TempSelect.id = "kibitz-maia3-temp";
    maia3TempSelect.append(makeOption("0", "0 (best)"), makeOption("0.5", "0.5"), makeOption("1", "1.0"), makeOption("1.5", "1.5"));
    const maia3TempRow = makeRow("Temperature", maia3TempSelect.id, maia3TempSelect);
    maia3TempRow.id = "kibitz-maia3-temp-row";

    const maia3TopPSelect = make("select");
    maia3TopPSelect.id = "kibitz-maia3-topp";
    maia3TopPSelect.append(makeOption("1", "1.0 (all)"), makeOption("0.95", "0.95"), makeOption("0.9", "0.9"), makeOption("0.8", "0.8"));
    const maia3TopPRow = makeRow("Top P", maia3TopPSelect.id, maia3TopPSelect);
    maia3TopPRow.id = "kibitz-maia3-topp-row";

    const opponentInput = make("input");
    opponentInput.id = "kibitz-opp";
    opponentInput.type = "checkbox";

    const evalInput = make("input");
    evalInput.id = "kibitz-eval";
    evalInput.type = "checkbox";
    evalInput.addEventListener("change", () => configure({ showEvalBar: evalInput.checked }));

    const colorSelect = make("select");
    colorSelect.id = "kibitz-color";
    colorSelect.append(makeOption("auto", "Auto"), makeOption("white", "White"), makeOption("black", "Black"));

    const depthSelect = make("select");
    depthSelect.id = "kibitz-depth";

    const pauseButton = make("button", "kibitz-btn kibitz-pause-btn", "Active");
    pauseButton.type = "button";
    pauseButton.id = "kibitz-pause";

    const touchActions = make("div", "kibitz-touch-actions");
    const arrowsButton = make("button", "kibitz-btn", arrowsHidden ? "Show arrows" : "Hide arrows");
    arrowsButton.type = "button";
    arrowsButton.id = "kibitz-arrows";
    arrowsButton.addEventListener("click", toggleArrows);
    const resampleButton = make("button", "kibitz-btn", "Re-sample");
    resampleButton.type = "button";
    resampleButton.id = "kibitz-resample";
    resampleButton.addEventListener("click", resample);
    touchActions.append(arrowsButton, resampleButton);

    const clockNote = make("p", "kibitz-clock-note");
    clockNote.hidden = true;
    const keysNote = make("div", "kibitz-keys", "H hide · A arrows · P panel · X pause · R re-sample");

    const actions = make("div", "kibitz-actions");
    const copyFenButton = make("button", "kibitz-btn", "Copy FEN");
    copyFenButton.type = "button";
    copyFenButton.id = "kibitz-copy-fen";
    copyFenButton.setAttribute("aria-live", "polite");
    const analysisAnchor = make("a", "kibitz-btn", "Open analysis");
    analysisAnchor.id = "kibitz-open-analysis";
    analysisAnchor.href = "https://lichess.org/analysis";
    analysisAnchor.target = "_blank";
    analysisAnchor.rel = "noreferrer";
    const webAnchor = make("a", "kibitz-btn", "Open in Kibitz Web");
    webAnchor.id = "kibitz-open-web";
    webAnchor.href = "https://darshanlarekal.github.io/Kibitz/";
    webAnchor.target = "_blank";
    webAnchor.rel = "noreferrer";
    actions.append(copyFenButton, analysisAnchor, webAnchor);

    panel.append(
      odds,
      openingCard,
      makeRow("Hints", "kibitz-pause", pauseButton),
      movesRow,
      touchActions,
      makeRow("Arrow colors", "kibitz-palette", paletteSelect),
      makeRow("Engine", "kibitz-engine", engineSelect),
      engineStatus,
      maia3Row,
      maia3TempRow,
      maia3TopPRow,
      makeRow("Opponent hints", "kibitz-opp", opponentInput),
      makeRow("Coach", "kibitz-color", colorSelect),
      makeRow("Depth", "kibitz-depth", depthSelect),
      makeRow("Eval bar", "kibitz-eval", evalInput),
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
    maia3TempSelect.addEventListener("change", () => applyConfig({ maia3Temp: Number(maia3TempSelect.value) }));
    maia3TopPSelect.addEventListener("change", () => applyConfig({ maia3TopP: Number(maia3TopPSelect.value) }));
    let copyTimer = null;
    const copyFenBtn = panel.querySelector("#kibitz-copy-fen");
    const analysisLink = panel.querySelector("#kibitz-open-analysis");
    const webLink = panel.querySelector("#kibitz-open-web");
    const syncPositionActions = () => {
      const fen = globalThis.__kibitzDriver?.currentFen?.() || null;
      copyFenBtn.disabled = !fen;
      analysisLink.href = analysisUrl(fen);
      if (webLink) webLink.href = webBoardUrl(fen);
    };
    copyFenBtn.addEventListener("click", async () => {
      const fen = globalThis.__kibitzDriver?.currentFen?.();
      if (!fen || copyFenBtn.hasAttribute("aria-disabled")) return;
      copyFenBtn.setAttribute("aria-disabled", "true");
      try {
        await navigator.clipboard.writeText(fen);
        copyFenBtn.textContent = "Copied";
      } catch {
        copyFenBtn.textContent = "Copy failed";
      }
      copyFenBtn.removeAttribute("aria-disabled");
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => { copyFenBtn.textContent = "Copy FEN"; }, 1500);
    });
    analysisLink.addEventListener("pointerdown", syncPositionActions);
    analysisLink.addEventListener("focus", syncPositionActions);
    webLink?.addEventListener("pointerdown", syncPositionActions);
    webLink?.addEventListener("focus", syncPositionActions);

    container.append(button, panel, announcement, evalBar);
    applyUiPosition(container);
    applyUiState(container);
    syncPanel();

    panelResize?.disconnect();
    const pointer = matchMedia("(pointer: coarse)");
    panelResize = new ResizeObserver(([entry]) => {
      const compact = entry.contentRect.width <= 480 || pointer.matches;
      button.classList.toggle("kibitz-compact", compact);
      panel.classList.toggle("kibitz-compact", compact);
      applyUiPosition(container);
    });
    panelResize.observe(container);
  }

  function applyConfig(next) {
    const openingChanged = "openingFocus" in next &&
      JSON.stringify(next.openingFocus ?? null) !== JSON.stringify(config.openingFocus ?? null);
    if (openingChanged) openingBookFailed = false;
    configure(next);
    if (openingChanged && lastData) draw(lastData);
    if (next.engine) {
      const board = findBoard();
      if (board?.parentElement) applyUiPosition(board.parentElement);
    }
    globalThis.__kibitzCoach?.configure(next);
    globalThis.__kibitzDriver?.refresh?.();
  }

  function syncOpeningPanel(panel) {
    const card = panel?.querySelector?.(".kibitz-opening");
    if (!card) return;
    const focus = globalThis.__kibitzOpening?.focusFromOpening?.(config.openingFocus) ?? null;
    card.hidden = false;
    const title = panel.querySelector(".kibitz-opening-title");
    const clear = panel.querySelector(".kibitz-opening-clear");
    const search = panel.querySelector(".kibitz-opening-search");
    const status = panel.querySelector(".kibitz-opening-status");
    const choices = panel.querySelector(".kibitz-opening-choices");
    const note = panel.querySelector(".kibitz-opening-note");
    if (title) title.textContent = focus ? `${focus.eco} · ${focus.name}` : "Openings";
    if (clear) clear.hidden = !focus;
    if (search) {
      search.hidden = Boolean(focus);
      if (search.value !== openingQuery) search.value = openingQuery;
    }
    if (choices && typeof choices.replaceChildren === "function") choices.replaceChildren();
    if (note) {
      note.hidden = true;
      note.textContent = "";
    }
    const info = openingGuideInfo();
    if (!status) return;
    if (!info || info.pending) {
      status.textContent = "Waiting for a board position…";
      return;
    }
    if (info.unknown) {
      status.textContent = "Move history unavailable on this board.";
      return;
    }
    const currentLabel = info.current?.name
      ? `${info.current.exact ? "" : "Last known: "}${info.current.eco} · ${info.current.name}`
      : null;
    if (title && !focus && currentLabel) title.textContent = currentLabel;
    const progress = info.progress;
    if (focus) {
      if (progress?.status === "on-line") {
        status.textContent = progress.suggestedColor === info.playerColor
          ? `On line · Play ${progress.suggestedMove} (${progress.matched}/${progress.total})`
          : `On line · Wait for ${progress.suggestedMove} (${progress.matched}/${progress.total})`;
      } else if (progress?.status === "off-line") {
        const who = progress.deviation?.byPlayer ? "You" : "Opponent";
        status.textContent = `${who} left the line${currentLabel ? ` · ${currentLabel}` : ""}`;
      } else {
        status.textContent = `Line complete${currentLabel ? ` · ${currentLabel}` : ""}`;
      }
      if (progress?.status === "on-line") return;
    } else {
      status.textContent = info.sideToMove !== info.playerColor
        ? "Opponent to move · choose an opening plan:"
        : "Choose an opening compatible with your moves:";
    }
    if (!openingBook) {
      if (openingBookLoading) status.textContent = "Loading opening book…";
      if (openingBookFailed && note) {
        note.textContent = "Opening book unavailable. Reload the extension.";
        note.hidden = false;
      }
      return;
    }
    if (!focus) {
      const result = globalThis.__kibitzOpening.browseOpenings(openingBook, info.played, openingQuery, openingListLimit);
      if (note) {
        if (!result.total) {
          note.textContent = openingQuery.trim()
            ? "No compatible openings match that search."
            : "No openings match this game line; play normally.";
          note.hidden = false;
        } else {
          note.textContent = result.total > result.matches.length
            ? `Showing ${result.matches.length} of ${result.total} compatible openings — search or show more.`
            : `${result.total} compatible opening${result.total === 1 ? "" : "s"}.`;
          note.hidden = false;
        }
      }
      if (!choices) return;
      for (const opening of result.matches) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "kibitz-opening-choice";
        button.textContent = `${opening.eco} · ${opening.name} — ${opening.moves.join(" ")}`;
        button.title = `${opening.eco} · ${opening.name}: ${opening.moves.join(" ")}`;
        button.addEventListener("click", () => {
          const next = globalThis.__kibitzOpening.focusFromOpening(opening);
          if (!next) return;
          openingQuery = "";
          openingListLimit = OPENING_LIST_PAGE;
          applyConfig({ openingFocus: next });
        });
        choices.append(button);
      }
      if (result.total > result.matches.length) {
        const more = document.createElement("button");
        more.type = "button";
        more.className = "kibitz-opening-choice kibitz-opening-more";
        more.textContent = `Show ${Math.min(OPENING_LIST_PAGE, result.total - result.matches.length)} more`;
        more.addEventListener("click", () => {
          openingListLimit += OPENING_LIST_PAGE;
          syncOpeningPanel(panel);
        });
        choices.append(more);
      }
      return;
    }
    const list = globalThis.__kibitzOpening.directionChoices(info.current, 8);
    if (!list.length) {
      if (note) {
        note.textContent = info.current?.name
          ? "No named opening moves from here; play normally."
          : "Out of the opening book; play normally.";
        note.hidden = false;
      }
      return;
    }
    if (note && focus) {
      note.textContent = "Choose a direction:";
      note.hidden = false;
    }
    if (!choices) return;
    for (const choice of list) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "kibitz-opening-choice";
      button.textContent = `${choice.san} · ${choice.eco} ${choice.name}`;
      button.addEventListener("click", () => {
        const next = globalThis.__kibitzOpening.focusFromDirection(openingBook, info.played, choice);
        if (next) applyConfig({ openingFocus: next });
      });
      choices.append(button);
    }
  }

  function syncPanel() {
    const panel = document.querySelector(".kibitz-panel");
    if (!panel) return;
    const resampleButton = panel.querySelector("#kibitz-resample");
    resampleButton.hidden = !canResample();
    resampleButton.disabled = Boolean(config.paused);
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
    panel.querySelector("#kibitz-palette").value = activePalette();
    panel.querySelector("#kibitz-opp").checked = Boolean(config.showOpponent);
    panel.querySelector("#kibitz-eval").checked = Boolean(config.showEvalBar);
    document.querySelector(".kibitz-eval-bar").hidden = !config.showEvalBar || panel.querySelector(".kibitz-odds").hidden;
    const colorSelect = panel.querySelector("#kibitz-color");
    colorSelect.value = config.myColor;
    const autoOption = colorSelect.querySelector('option[value="auto"]');
    if (autoOption) {
      const board = findBoard();
      autoOption.textContent = `Auto (${board && isFlipped(board) ? "Black" : "White"})`;
    }
    panel.querySelector("#kibitz-engine").value = config.engine || "lite";
    const maia = String(config.engine || "").startsWith("maia");
    const maia3 = String(config.engine || "").startsWith("maia3-");
    const maia3Row = panel.querySelector("#kibitz-maia3-row");
    const maia3Elo = panel.querySelector("#kibitz-maia3-elo");
    if (maia3Row && maia3Elo) {
      maia3Row.hidden = !maia3;
      if (!maia3Elo.options.length) {
        for (let rating = 600; rating <= 2600; rating += 100) {
          maia3Elo.add(new Option(String(rating), String(rating)));
        }
      }
      maia3Elo.value = String(config.maia3Elo || 1500);
    }
    panel.querySelector("#kibitz-maia3-temp-row").hidden = !maia3;
    panel.querySelector("#kibitz-maia3-topp-row").hidden = !maia3;
    const temperature = Number(config.maia3Temp) || 0;
    panel.querySelector("#kibitz-maia3-temp").value = String(temperature);
    const topP = panel.querySelector("#kibitz-maia3-topp");
    topP.value = String(config.maia3TopP || 1);
    topP.disabled = temperature <= 0;
    topP.title = topP.disabled ? "Top P only applies when temperature is above 0." : "";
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
    const webLink = panel.querySelector("#kibitz-open-web");
    if (copyFenBtn && analysisLink) {
      const fen = globalThis.__kibitzDriver?.currentFen?.() || null;
      copyFenBtn.disabled = !fen;
      analysisLink.href = analysisUrl(fen);
      if (webLink) webLink.href = webBoardUrl(fen);
      globalThis.__kibitzDriver?.syncLineAction(copyFenBtn);
    }
    select.value = String(config.depth);
    void refreshEngineOptions();
    syncOpeningPanel(panel);
    globalThis.__kibitzDriver?.syncStatus();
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
    attributeFilter: ["style", "class", "data-variant", "href"],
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
    build: BUILD,
    position,
    draw,
    clear: clearSvg,
    isEmpty: () => {
      const svg = findBoard()?.parentElement?.querySelector(":scope > svg.kibitz-overlay");
      return !svg || svg.childElementCount === 0;
    },
    configure,
    refreshPanel: syncPanel,
    runningClock,
    lowTime,
    setLowTime,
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
      panelResize?.disconnect();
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
      document.querySelectorAll("svg.kibitz-overlay, .kibitz-toggle, .kibitz-panel, .kibitz-announcement, .kibitz-eval-bar").forEach((el) => el.remove());
      document.getElementById(STYLE_ID)?.remove();
      globalThis.__kibitzDriver?.syncStatus();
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
    const openingChanged = JSON.stringify(next.openingFocus ?? null) !== JSON.stringify(config.openingFocus ?? null);
    if (openingChanged) openingBookFailed = false;
    config = next;
    try {
      localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
    } catch {
      // storage denied
    }
    syncPanel();
    const board = findBoard();
    if (board?.parentElement) applyUiPosition(board.parentElement);
    // Repaint arrows and the book guide already shown when either changes.
    if ((paletteChanged || openingChanged) && lastData) draw(lastData);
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