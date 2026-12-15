import { Chess } from "chess.js";
import { Chessboard, COLOR, INPUT_EVENT_TYPE } from "cm-chessboard";
import { Markers, MARKER_TYPE } from "cm-chessboard/markers";
import { Arrows, ARROW_TYPE } from "cm-chessboard/arrows";
import { PromotionDialog, PROMOTION_DIALOG_RESULT_TYPE } from "cm-chessboard/promotion";
import { Engine } from "./engine.js";
import { QUALITY, Study, studyPgn } from "./study.js";
import { createDesk } from "./training/desk.js";
import { attachReview } from "./training/review-panel.js";
import { whiteChance } from "./training/review.js";
import { attachOpenings } from "./training/openings-panel.js";
import { attachProgress } from "./training/progress-panel.js";
import { attachPuzzles } from "./training/puzzle-panel.js";
import { attachMentor } from "./training/mentor-panel.js";
import { attachPlay } from "./training/play-panel.js";

const $ = (id) => document.getElementById(id);

const ENGINE_URL = new URL("./node_modules/stockfish/bin/stockfish-19-lite-single.js", import.meta.url);

// Generated study links keep the position out of the hosting server's request URL.
const params = location.hash.startsWith("#?") ? location.hash.slice(2) : location.search;
let { study, error } = Study.fromLink(new URLSearchParams(params));
let chess = study.chess;
let drill;
let playControl = null;
const engine = new Engine(ENGINE_URL);

// fen -> { whiteCp | whiteMate, bestUci }
const analysis = new Map();

const state = {
  depth: 12,
  hints: true,
  token: 0,
  status: "loading",
  everAnalyzed: false,
  pending: null,
  linkError: error,
};

const board = new Chessboard($("board"), {
  position: chess.fen(),
  orientation: COLOR.white,
  responsive: true,
  assetsUrl: "./node_modules/cm-chessboard/assets/",
  style: {
    cssClass: "kibitz",
    borderType: "none",
    showCoordinates: true,
    animationDuration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 180,
  },
  extensions: [
    { class: Markers, props: { autoMarkers: null } },
    { class: Arrows, props: {} },
    { class: PromotionDialog, props: {} },
  ],
});

/* Move input */

board.enableMoveInput((event) => {
  switch (event.type) {
    case INPUT_EVENT_TYPE.moveInputStarted: {
      if (!canPlay()) return false;
      const moves = chess.moves({ square: event.squareFrom, verbose: true });
      if (moves.length) board.addLegalMovesMarkers(moves);
      return true;
    }
    case INPUT_EVENT_TYPE.validateMoveInput: {
      if (!canPlay()) return false;
      const candidates = chess
        .moves({ square: event.squareFrom, verbose: true })
        .filter((move) => move.to === event.squareTo);
      if (!candidates.length) return false;
      if (candidates.some((move) => move.promotion)) {
        board.showPromotionDialog(event.squareTo, chess.turn(), (result) => {
          if (result.type === PROMOTION_DIALOG_RESULT_TYPE.pieceSelected) {
            playMove(event.squareFrom, event.squareTo, result.piece.charAt(1));
          }
        });
        return false;
      }
      return true;
    }
    case INPUT_EVENT_TYPE.moveInputFinished: {
      board.removeLegalMovesMarkers();
      if (event.legalMove && event.squareFrom && event.squareTo && !board.isPromotionDialogShown()) {
        playMove(event.squareFrom, event.squareTo);
      }
      return true;
    }
    case INPUT_EVENT_TYPE.moveInputCanceled: {
      board.removeLegalMovesMarkers();
      return true;
    }
  }
  return true;
}, null);

const moveInput = $("move");

function clearMoveError() {
  moveInput.removeAttribute("aria-invalid");
  $("move-error").textContent = "";
}

moveInput.addEventListener("input", clearMoveError);
$("move-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!canPlay() || board.isPromotionDialogShown()) return;
  const text = moveInput.value.trim().replaceAll("0", "O");
  const coordinate = text.toLowerCase();
  const move = chess.moves({ verbose: true }).find(({ san, lan }) =>
    lan === coordinate || san === text || san.replace(/[+#]$/, "") === text
  );
  if (!move) {
    moveInput.setAttribute("aria-invalid", "true");
    $("move-error").textContent = "Illegal move. Enter a legal move such as e4 or e2e4.";
    moveInput.focus();
    moveInput.select();
    return;
  }
  playMove(move.from, move.to, move.promotion);
  if (!moveInput.disabled) moveInput.focus();
});

/* Game flow */

function canPlay() {
  if (playControl && !playControl.canMove?.()) return false;
  return desk.playable && (drill ? drill.puzzle && !drill.puzzle.done : !chess.isGameOver());
}

function playMove(from, to, promotion) {
  if (!canPlay()) return;
  if (drill) {
    drill.attempt({ from, to, promotion });
    return;
  }
  study.play({ from, to, promotion });
  showPosition(true);
  playControl?.afterMove?.();
}

function showPosition(animate) {
  state.pending = study.pendingAt(state.depth);
  syncBoard(animate);
  render();
  desk.update();
  analyzePosition();
}

async function evaluate(fen, depth, token) {
  const cached = analysis.get(fen);
  if (cached?.depth === depth) return cached;
  const result = await engine.analyze(fen, depth);
  if (token !== state.token) return null;
  if (!result) throw new Error("Engine returned no move");
  const entry = { ...evalEntry(result.info, fen), bestUci: result.bestMove, pv: result.info?.pv?.slice(0, 8) ?? [], depth };
  if (analysis.size >= 1024) analysis.delete(analysis.keys().next().value);
  analysis.set(fen, entry);
  return entry;
}

function cachedEntry(fen, depth = state.depth) {
  const cached = analysis.get(fen);
  return cached?.depth === depth ? cached : null;
}

async function analyzePosition() {
  const token = ++state.token;
  const fen = chess.fen();
  const depth = state.depth;
  const terminal = chess.isGameOver();
  const pending = state.pending;
  if (terminal && !pending) {
    setStatus("finished");
    playControl?.afterAnalysis?.({ fen, entry: cachedEntry(fen, depth), gameOver: true });
    if (token !== state.token) return;
    render();
    return;
  }
  setStatus(state.everAnalyzed ? "thinking" : "loading");
  try {
    const after = terminal
      ? { whiteResult: chess.isCheckmate() ? (chess.turn() === "w" ? -1 : 1) : 0 }
      : await evaluate(fen, depth, token);
    if (token !== state.token) return;
    if (pending) {
      const before = await evaluate(pending.before, depth, token);
      if (token !== state.token) return;
      pending.bestSan = before.bestUci ? sanForUci(pending.before, before.bestUci) : null;
      study.gradeCurrent(before, after);
      state.pending = null;
    }
    state.everAnalyzed = true;
    setStatus(terminal ? "finished" : "ready");
    playControl?.afterAnalysis?.({
      fen,
      entry: terminal ? cachedEntry(fen, depth) : after,
      gameOver: terminal,
    });
    if (token !== state.token) return;
  } catch {
    if (token !== state.token) return;
    state.pending = null;
    setStatus("error");
    playControl?.onEngineError?.();
  }
  render();
}

function review(ply) {
  if (playControl || drill || desk.busy || board.isPromotionDialogShown() || !study.seek(ply)) return;
  const focus = document.activeElement;
  board.cancelMoveInput();
  showPosition(false);
  if (focus === $("undo") && focus.disabled) $("redo").focus();
  if (focus === $("redo") && focus.disabled) $("undo").focus();
}

function undo() {
  if (playControl?.undo) {
    playControl.undo();
    return;
  }
  review(study.ply - 1);
}

function newGame() {
  if (board.isPromotionDialogShown()) return;
  if (playControl?.newGame) {
    playControl.newGame();
    return;
  }
  desk.show("board");
  board.cancelMoveInput();
  study.reset();
  state.linkError = null;
  orient(COLOR.white);
  showPosition(true);
}

let orientation = COLOR.white;
let turning = false;

async function orient(color) {
  orientation = color;
  if (turning) return;
  // cm-chessboard ignores a second turn mid-redraw. Apply the latest request
  // after the current one, including when leaving a puzzle immediately.
  turning = true;
  try {
    while (board.getOrientation() !== orientation) await board.setOrientation(orientation);
  } finally {
    turning = false;
  }
}

function flip() {
  orient(orientation === COLOR.white ? COLOR.black : COLOR.white);
}

function syncBoard(animate) {
  board.setPosition(chess.fen(), animate);
  moveInput.value = "";
  clearMoveError();
  describeBoard();
}

const pieceNames = { k: "king", q: "queen", r: "rook", b: "bishop", n: "knight", p: "pawn" };

function describeBoard() {
  const pieces = { w: [], b: [] };
  for (const rank of chess.board()) {
    for (const piece of rank) {
      if (piece) pieces[piece.color].push(`${pieceNames[piece.type]} ${piece.square}`);
    }
  }
  $("position-description").textContent = `White: ${pieces.w.join(", ")}. Black: ${pieces.b.join(", ")}.`;
}

/* Engine values */

function evalEntry(info, fen) {
  const whiteToMove = fen.split(" ")[1] === "w";
  const sign = whiteToMove ? 1 : -1;
  const entry = {};
  if (info?.mate !== undefined) entry.whiteMate = info.mate * sign;
  else entry.whiteCp = (info?.cp ?? 0) * sign;
  return entry;
}

function evalText(entry) {
  if (!entry) return "·";
  if (entry.whiteMate !== undefined) {
    return `${entry.whiteMate > 0 ? "" : "-"}M${Math.abs(entry.whiteMate)}`;
  }
  const pawns = entry.whiteCp / 100;
  return `${pawns >= 0 ? "+" : "−"}${Math.abs(pawns).toFixed(1)}`;
}

function sanForUci(fen, uci) {
  try {
    const probe = new Chess(fen);
    const move = probe.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    return move ? move.san : uci;
  } catch {
    return uci;
  }
}

/* Rendering */

function setStatus(status) {
  state.status = status;
  $("status-dot").className = `status-dot ${status}`;
  const texts = {
    loading: "Waking the engine…",
    thinking: "Reading the position…",
    ready: `Stockfish 19 · depth ${state.depth}`,
    finished: "Game over",
    error: "Stockfish unavailable",
  };
  $("status-text").textContent = texts[status];
}

function render() {
  if (drill) {
    board.removeArrows();
    board.removeMarkers(MARKER_TYPE.frame);
    moveInput.disabled = $("play").disabled = !canPlay();
    $("turn-dot").className = `turn-dot ${chess.turn() === "w" ? "white" : "black"}`;
    $("turn-label").textContent = !drill.puzzle ? "Choose a game to practice" :
      drill.puzzle.done ? "Line complete" : `${chess.turn() === "w" ? "White" : "Black"} to move`;
    return;
  }
  const entry = cachedEntry(chess.fen());
  const gameOver = chess.isGameOver();

  $("turn-dot").className = "turn-dot" + (gameOver ? " none" : chess.turn() === "b" ? " black" : "");
  const turn = gameOver ? gameOverText() : `${chess.turn() === "w" ? "White" : "Black"} to move`;
  if ($("turn-label").textContent !== turn) $("turn-label").textContent = turn;
  moveInput.disabled = $("play").disabled = !canPlay();

  if (gameOver) {
    const checkmate = chess.isCheckmate();
    $("eval-fill").style.height = checkmate ? (chess.turn() === "w" ? "0%" : "100%") : "50%";
    $("eval-text").textContent = checkmate ? (chess.turn() === "w" ? "0-1" : "1-0") : "½-½";
  } else {
    $("eval-fill").style.height = `${entry ? whiteChance(entry) : 50}%`;
    $("eval-text").textContent = evalText(entry);
  }

  $("save-pgn").disabled = $("copy-pgn").disabled = study.ply === 0;
  const canUndo = playControl ? Boolean(playControl.canUndo?.()) : study.ply > 0;
  $("undo").disabled = desk.busy || !canUndo;
  $("review-note").hidden = study.ply === study.log.length;
  $("redo").disabled = desk.busy || Boolean(playControl) || study.ply === study.log.length;
  $("review-board").textContent = study.log.length ? "Review this game" : "Try an example game";

  syncCopyPgn();
  renderHint(entry, gameOver);
  renderFeedback();
  renderMoves();
  renderMarkers(entry);
}

function renderHint(entry, gameOver) {
  const card = $("hint-card");
  if (gameOver) {
    card.innerHTML = `
      <div class="hint-top"><span>Game over</span></div>
      <div class="hint-move">${gameOverTitle()}</div>
      <p class="hint-note">${gameOverNote()}</p>`;
    return;
  }

  const side = chess.turn() === "w" ? "White" : "Black";

  if (!state.hints) {
    card.innerHTML = `
      <div class="hint-top"><span>Best for ${side}</span></div>
      <p class="hint-note quiet">Hints are hidden. Flip the switch to see the engine's pick.</p>`;
    return;
  }

  if (state.status === "error") {
    card.innerHTML = `
      <div class="hint-top"><span>Analysis unavailable</span></div>
      <p class="hint-note">Stockfish stopped. Reload the page to restart it.</p>`;
    return;
  }

  if (!entry) {
    card.innerHTML = `
      <div class="hint-top"><span>Best for ${side}</span></div>
      <p class="hint-note">Reading the position…</p>`;
    return;
  }

  const san = entry.bestUci ? sanForUci(chess.fen(), entry.bestUci) : "…";
  card.innerHTML = `
    <div class="hint-top"><span>Best for ${side}</span><span class="hint-eval">${evalText(entry)}</span></div>
    <div class="hint-move">${san}</div>
    <p class="hint-note">Stockfish at depth ${state.depth}</p>`;
}

function renderFeedback() {
  const box = $("feedback");
  if (state.pending) {
    box.innerHTML = `<p class="thinking">Checking ${state.pending.san}…</p>`;
    return;
  }

  const last = study.current;
  if (!last) {
    box.innerHTML = state.linkError
      ? `<p class="hint-note">${state.linkError}</p>`
      : `<p>Make a move and the coach will compare it with the engine's pick.</p>`;
    return;
  }
  if (!last.quality) {
    box.innerHTML = `<p>You played <strong>${last.san}</strong>.</p>`;
    return;
  }

  const quality = QUALITY[last.quality];
  const loss = last.loss !== null && last.loss >= 0.05 ? `−${last.loss.toFixed(2)}` : "";

  if (last.quality === "best") {
    box.innerHTML = `
      <p>You played <strong>${last.san}</strong>${last.enginePick ? ", the engine's pick" : ""}.</p>
      <div class="feedback-meta"><span class="quality ${quality.tone}">${quality.label}</span></div>`;
    return;
  }

  box.innerHTML = `
    <p>You played <strong>${last.san}</strong>.</p>
    <div class="feedback-meta">
      <span class="quality ${quality.tone}">${quality.label}</span>
      ${loss ? `<span class="loss">${loss}</span>` : ""}
    </div>`;
  if (last.bestSan) {
    const best = document.createElement("strong");
    best.textContent = last.bestSan;
    box.firstElementChild.append(" Best was ", best, ".");
  }
}

const moves = $("moves");
let listedEnd;

function appendMove(record, ply) {
  if (record.color === "w" || !moves.lastElementChild) {
    const row = document.createElement("li");
    row.value = record.number;
    const number = document.createElement("span");
    number.className = "move-num";
    number.textContent = `${record.number}${record.color === "w" ? "." : "..."}`;
    row.append(number);
    if (record.color === "b") row.append(document.createElement("span"));
    moves.append(row);
  }
  const button = document.createElement("button");
  button.type = "button";
  button.className = "move-cell";
  button.dataset.ply = ply;
  renderMove(button, record);
  moves.lastElementChild.append(button);
}

function renderMove(button, record) {
  button.textContent = record.san;
  const label = `${record.number}. ${record.color === "w" ? "White" : "Black"} ${record.san}`;
  const quality = QUALITY[record.quality];
  button.setAttribute("aria-label", quality ? `${label}, ${quality.label}` : label);
  if (!quality) return;
  const glyph = document.createElement("span");
  glyph.className = `move-glyph ${quality.tone}`;
  glyph.textContent = quality.glyph;
  button.append(glyph);
}

function renderMoves() {
  const { log, ply, current } = study;
  // Only a branch or reset invalidates earlier rows. Navigation and grades keep keyboard focus.
  if (listedEnd !== log.at(-1)) {
    if (log.length && listedEnd === log.at(-2)) {
      appendMove(log.at(-1), log.length);
    } else {
      moves.replaceChildren();
      log.forEach((record, i) => appendMove(record, i + 1));
    }
    listedEnd = log.at(-1);
    $("moves-empty").hidden = log.length > 0;
  }

  const previous = moves.querySelector("[aria-current]");
  const selected = moves.querySelector(`[data-ply="${ply}"]`);
  if (previous !== selected) {
    previous?.removeAttribute("aria-current");
    selected?.setAttribute("aria-current", "step");
    const row = selected?.parentElement;
    if (!row) moves.scrollTop = 0;
    else if (row.offsetTop < moves.scrollTop) moves.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > moves.scrollTop + moves.clientHeight) {
      moves.scrollTop = row.offsetTop + row.offsetHeight - moves.clientHeight;
    }
  }
  if (current) renderMove(selected, current);
}

function renderMarkers(entry) {
  board.removeArrows();
  board.removeMarkers(MARKER_TYPE.frame);
  if (study.current) {
    board.addMarker(MARKER_TYPE.frame, study.current.from);
    board.addMarker(MARKER_TYPE.frame, study.current.to);
  }
  const playTurn = desk.active === "play" && Boolean(playControl?.canMove?.());
  if ((desk.active === "board" || playTurn) && state.hints && entry?.bestUci && !chess.isGameOver()) {
    board.addArrow(ARROW_TYPE.default, entry.bestUci.slice(0, 2), entry.bestUci.slice(2, 4));
  }
}

function gameOverTitle() {
  if (chess.isCheckmate()) return "Checkmate";
  if (chess.isStalemate()) return "Stalemate";
  return "Draw";
}

function gameOverText() {
  if (chess.isCheckmate()) return `${chess.turn() === "w" ? "Black" : "White"} wins`;
  if (chess.isStalemate()) return "Stalemate";
  return "Draw";
}

function gameOverNote() {
  if (chess.isCheckmate()) {
    return `${chess.turn() === "w" ? "Black" : "White"} wins. Start a new game when you're ready.`;
  }
  if (chess.isStalemate()) return "No legal moves, and the king is not in check.";
  if (chess.isThreefoldRepetition()) return "Threefold repetition.";
  if (chess.isInsufficientMaterial()) return "Neither side has enough material to mate.";
  if (chess.isDrawByFiftyMoves?.()) return "Fifty moves without a pawn move or capture.";
  return "The game is drawn.";
}

/* Controls */

$("new-game").addEventListener("click", newGame);
$("undo").addEventListener("click", undo);
$("redo").addEventListener("click", () => review(study.ply + 1));
$("flip").addEventListener("click", flip);

moves.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-ply]");
  if (button) review(Number(button.dataset.ply));
});

moves.addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  const ply = Number(event.target.dataset.ply);
  if (!ply) return;
  const destination = { ArrowLeft: ply - 1, ArrowRight: ply + 1, Home: 1, End: study.log.length }[event.key];
  if (destination === undefined) return;
  event.preventDefault();
  const target = moves.querySelector(`[data-ply="${destination}"]`);
  if (target) {
    review(destination);
    target.focus();
  }
});

$("save-pgn").addEventListener("click", () => download(study.ply));

/* Clipboard copy with visible and live-region feedback */

const COPY_FEEDBACK_MS = 1500;
const copyButtons = {
  "copy-pgn": { label: "Copy PGN", status: "copy-pgn-status" },
  "copy-link": { label: "Copy position link", status: "copy-link-status" },
};
const copyTimers = new Map();
const copyRuns = new Map();
let copiedStudyKey = null;

function studyKey() {
  return `${study.ply}|${study.log.map((record) => record.lan).join(",")}|${study.log.at(-1)?.result ?? ""}`;
}

function resetCopyButton(id) {
  const { label, status } = copyButtons[id];
  clearTimeout(copyTimers.get(id));
  copyTimers.delete(id);
  copyRuns.set(id, (copyRuns.get(id) ?? 0) + 1);
  $(id).textContent = label;
  $(status).textContent = "";
  if (id === "copy-pgn") copiedStudyKey = null;
}

function syncCopyPgn() {
  if (copiedStudyKey === null) return;
  if ($("copy-pgn").disabled || copiedStudyKey !== studyKey()) resetCopyButton("copy-pgn");
}

async function copyText(id, text, messages) {
  const button = $(id);
  const { label, status } = copyButtons[id];
  const run = (copyRuns.get(id) ?? 0) + 1;
  copyRuns.set(id, run);
  clearTimeout(copyTimers.get(id));
  copyTimers.delete(id);
  button.textContent = label;
  $(status).textContent = "";
  let copied = false;
  try {
    await navigator.clipboard.writeText(text);
    copied = true;
  } catch {
    copied = false;
  }
  if (copyRuns.get(id) !== run) return;
  button.textContent = copied ? "Copied" : "Copy failed";
  $(status).textContent = copied ? messages.ok : messages.fail;
  copyTimers.set(id, setTimeout(() => {
    copyTimers.delete(id);
    if (copyRuns.get(id) !== run) return;
    button.textContent = label;
    $(status).textContent = "";
    if (id === "copy-pgn") copiedStudyKey = null;
  }, COPY_FEEDBACK_MS));
}

$("copy-pgn").addEventListener("click", () => {
  const pgn = studyPgn(study.chess.getHeaders().FEN, study.log, study.ply);
  copiedStudyKey = studyKey();
  copyText("copy-pgn", pgn, {
    ok: "Study PGN copied to clipboard.",
    fail: "Could not copy the study PGN. Clipboard access failed.",
  });
});

$("copy-link").addEventListener("click", () => {
  const url = `${location.origin}${location.pathname}#?fen=${encodeURIComponent(chess.fen())}`;
  copyText("copy-link", url, {
    ok: "Position link copied to clipboard.",
    fail: "Could not copy the position link. Clipboard access failed.",
  });
});

function download(ply) {
  const pgn = studyPgn(study.chess.getHeaders().FEN, study.log, ply);
  const url = URL.createObjectURL(new Blob([pgn], { type: "application/x-chess-pgn" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "kibitz-study.pgn";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function setHints(enabled) {
  state.hints = Boolean(enabled);
  const toggle = $("hints-toggle");
  if (toggle.checked !== state.hints) toggle.checked = state.hints;
  render();
  desk.update();
}

$("hints-toggle").addEventListener("change", (event) => setHints(event.target.checked));

$("depth").addEventListener("change", (event) => {
  state.depth = Number(event.target.value);
  state.pending = study.pendingAt(state.depth);
  render();
  analyzePosition();
});

engine.onError = () => {
  state.pending = null;
  setStatus("error");
  playControl?.onEngineError?.();
  render();
};

/* Start */

function stopAnalysis() {
  state.token++;
  state.pending = null;
  engine.stop();
}

function syncDepthSelect(depth) {
  const value = String(depth);
  const labels = { 4: "4 · gentle", 8: "8 · quick", 12: "12 · standard", 16: "16 · deep" };
  for (const id of ["depth", "review-depth"]) {
    const select = $(id);
    if (!select) continue;
    if (![...select.options].some(option => option.value === value)) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = labels[value] || value;
      select.append(option);
    }
    select.value = value;
  }
}

const desk = createDesk({
  get study() { return study; },
  get depth() { return state.depth; },
  get hints() { return state.hints; },
  setHints,
  setOrientation(color) {
    return orient(color === COLOR.black || color === "b" ? COLOR.black : COLOR.white);
  },
  setPlayControl(control) {
    playControl = control ?? null;
  },
  canSwitch: () => !board.isPromotionDialogShown(),
  cancelInput: () => board.cancelMoveInput(),
  render,
  seek: review,
  download,
  practice(puzzle, attempt, color) {
    if (!drill) {
      stopAnalysis();
      drill = { orientation };
    }
    board.cancelMoveInput();
    drill.puzzle = puzzle;
    drill.attempt = attempt;
    if (color) orient(color === "w" ? COLOR.white : COLOR.black);
    chess = puzzle?.chess ?? study.chess;
    syncBoard(false);
    render();
  },
  endPractice() {
    orient(drill.orientation);
    drill = null;
    chess = study.chess;
    showPosition(false);
  },
  play(san) {
    study.play(san, { strict: true });
    showPosition(true);
  },
  load(next, depth = state.depth) {
    stopAnalysis();
    board.cancelMoveInput();
    study = next;
    chess = next.chess;
    state.linkError = null;
    state.depth = depth;
    syncDepthSelect(depth);
    listedEnd = null;
    syncBoard(false);
  },
  startBatch(depth) {
    stopAnalysis();
    const token = state.token;
    state.depth = depth;
    syncDepthSelect(depth);
    setStatus("thinking");
    render();
    return (fen) => evaluate(fen, depth, token);
  },
  refresh() {
    listedEnd = null;
    showPosition(false);
  },
  stopAnalysis,
});
const reviews = attachReview(desk);
attachOpenings(desk);
const progress = attachProgress(desk, reviews);
attachPuzzles(desk, progress);
attachMentor(desk, progress);
attachPlay(desk);

const boardImage = $("board").querySelector('svg[role="img"]');
boardImage.setAttribute("aria-label", "Chess position");
boardImage.setAttribute("aria-describedby", "turn-label position-description");
showPosition(false);
desk.show(location.hash.slice(1));

// Handy for poking at the app from the console or an automated browser.
window.kibitz = {
  get chess() { return chess; }, get study() { return study; },
  get play() { return playControl; },
  board, playMove, undo, newGame, state,
};
