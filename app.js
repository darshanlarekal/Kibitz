import { Chess } from "chess.js";
import { Chessboard, COLOR, INPUT_EVENT_TYPE } from "cm-chessboard";
import { Markers, MARKER_TYPE } from "cm-chessboard/markers";
import { Arrows, ARROW_TYPE } from "cm-chessboard/arrows";
import { PromotionDialog, PROMOTION_DIALOG_RESULT_TYPE } from "cm-chessboard/promotion";
import { Engine } from "./engine.js";
import { QUALITY, Study, studyPgn } from "./study.js";
import { playableFen } from "./hint.js";

const $ = (id) => document.getElementById(id);

const ENGINE_URL = "/node_modules/stockfish/bin/stockfish-19-lite-single.js";

const chess = new Chess();
const study = new Study(chess);
const engine = new Engine(ENGINE_URL);

// fen -> { whiteCp | whiteMate, bestUci }
const analysis = new Map();

const state = {
  depth: 12,
  hints: true,
  token: 0,
  status: "loading",
  everAnalyzed: false,
  pending: null, // the move waiting for the engine's verdict
  fenError: null,
};

const initialFen = new URLSearchParams(window.location.search).get("fen")?.trim();
if (initialFen) {
  try {
    // chess.js keeps impossible castling rights and can manufacture a pawn for a stale target.
    if (!playableFen(initialFen)) throw new Error("invalid position");
    chess.load(initialFen);
  } catch {
    chess.reset();
    state.fenError = "Invalid ?fen= parameter in URL; loaded starting position.";
  }
}

const board = new Chessboard($("board"), {
  position: chess.fen(),
  orientation: COLOR.white,
  responsive: true,
  assetsUrl: "/node_modules/cm-chessboard/assets/",
  style: {
    cssClass: "kibitz",
    borderType: "none",
    showCoordinates: true,
    animationDuration: 180,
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
      if (chess.isGameOver()) return false;
      const moves = chess.moves({ square: event.squareFrom, verbose: true });
      if (moves.length) board.addLegalMovesMarkers(moves);
      return true;
    }
    case INPUT_EVENT_TYPE.validateMoveInput: {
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
  if (chess.isGameOver() || board.isPromotionDialogShown()) return;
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

function playMove(from, to, promotion) {
  if (chess.isGameOver()) return;
  study.play({ from, to, promotion });
  showPosition(true);
}

function showPosition(animate) {
  const last = study.current;
  state.pending = last && !last.quality ? last : null;
  syncBoard(animate);
  render();
  analyzePosition();
}

async function evaluate(fen, depth, token) {
  const cached = analysis.get(fen);
  if (cached?.depth === depth) return cached;
  const result = await engine.analyze(fen, depth);
  if (token !== state.token) return null;
  if (!result) throw new Error("Engine returned no move");
  const entry = { ...evalEntry(result.info, fen), bestUci: result.bestMove, depth };
  analysis.set(fen, entry);
  return entry;
}

async function analyzePosition() {
  const token = ++state.token;
  const fen = chess.fen();
  const depth = state.depth;
  const terminal = chess.isGameOver();
  const pending = state.pending;
  if (terminal && !pending) {
    setStatus("finished");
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
      classifyMove(pending, before, after);
    }
    state.everAnalyzed = true;
    setStatus(terminal ? "finished" : "ready");
  } catch {
    if (token !== state.token) return;
    state.pending = null;
    setStatus("error");
  }
  render();
}

function classifyMove(record, before, after) {
  const sign = record.color === "w" ? 1 : -1;
  const loss = Math.max(0, (scoreOf(before) - scoreOf(after)) * sign);
  record.loss = loss;
  record.enginePick = record.lan === before.bestUci;
  record.quality = qualityOf(loss, record.enginePick);
  record.bestSan = before.bestUci ? sanForUci(record.before, before.bestUci) : null;
  state.pending = null;
}

function qualityOf(loss, enginePick) {
  if (enginePick || loss < 0.15) return "best";
  if (loss < 0.45) return "good";
  if (loss < 0.9) return "inaccuracy";
  if (loss < 2.2) return "mistake";
  return "blunder";
}

function review(ply) {
  if (board.isPromotionDialogShown() || !study.seek(ply)) return;
  const focus = document.activeElement;
  board.cancelMoveInput();
  showPosition(false);
  if (focus === $("undo") && focus.disabled) $("redo").focus();
  if (focus === $("redo") && focus.disabled) $("undo").focus();
}

function undo() {
  review(study.ply - 1);
}

function newGame() {
  if (board.isPromotionDialogShown()) return;
  board.cancelMoveInput();
  study.reset();
  state.fenError = null;
  board.setOrientation(COLOR.white);
  showPosition(true);
}

function flip() {
  board.setOrientation(board.getOrientation() === COLOR.white ? COLOR.black : COLOR.white);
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

function scoreOf(entry) {
  if (entry.whiteResult !== undefined) return entry.whiteResult * 16;
  if (entry.whiteMate !== undefined) {
    return Math.sign(entry.whiteMate) * (10 - Math.min(Math.abs(entry.whiteMate), 9));
  }
  return Math.max(-15, Math.min(15, entry.whiteCp / 100));
}

function evalText(entry) {
  if (!entry) return "·";
  if (entry.whiteMate !== undefined) {
    return `${entry.whiteMate > 0 ? "" : "-"}M${Math.abs(entry.whiteMate)}`;
  }
  const pawns = entry.whiteCp / 100;
  return `${pawns >= 0 ? "+" : "−"}${Math.abs(pawns).toFixed(1)}`;
}

function evalPercent(entry) {
  if (!entry) return 50;
  if (entry.whiteMate !== undefined) return entry.whiteMate > 0 ? 100 : 0;
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368 * entry.whiteCp)) - 1);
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
  const cached = analysis.get(chess.fen());
  const entry = cached?.depth === state.depth ? cached : null;
  const gameOver = chess.isGameOver();

  $("turn-dot").className = "turn-dot" + (gameOver ? " none" : chess.turn() === "b" ? " black" : "");
  const turn = gameOver ? gameOverText() : `${chess.turn() === "w" ? "White" : "Black"} to move`;
  if ($("turn-label").textContent !== turn) $("turn-label").textContent = turn;
  moveInput.disabled = $("play").disabled = gameOver;

  if (gameOver) {
    const checkmate = chess.isCheckmate();
    $("eval-fill").style.height = checkmate ? (chess.turn() === "w" ? "0%" : "100%") : "50%";
    $("eval-text").textContent = checkmate ? (chess.turn() === "w" ? "0-1" : "1-0") : "½-½";
  } else {
    $("eval-fill").style.height = `${evalPercent(entry)}%`;
    $("eval-text").textContent = evalText(entry);
  }

  $("undo").disabled = $("save-pgn").disabled = study.ply === 0;
  $("redo").disabled = $("review-note").hidden = study.ply === study.log.length;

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
    box.innerHTML = state.fenError
      ? `<p class="hint-note">${state.fenError}</p>`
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
    <p>You played <strong>${last.san}</strong>.${last.bestSan ? ` Best was <strong>${last.bestSan}</strong>.` : ""}</p>
    <div class="feedback-meta">
      <span class="quality ${quality.tone}">${quality.label}</span>
      ${loss ? `<span class="loss">${loss}</span>` : ""}
    </div>`;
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
  button.textContent = record.san;
  const label = `${record.number}. ${record.color === "w" ? "White" : "Black"} ${record.san}`;
  button.setAttribute("aria-label", label);
  if (record.quality) showGrade(button, record);
  moves.lastElementChild.append(button);
}

function showGrade(button, record) {
  const quality = QUALITY[record.quality];
  const glyph = document.createElement("span");
  glyph.className = `move-glyph ${quality.tone}`;
  glyph.textContent = quality.glyph;
  button.append(glyph);
  button.setAttribute("aria-label", `${button.getAttribute("aria-label")}, ${quality.label}`);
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
  if (current?.quality && !selected.querySelector(".move-glyph")) showGrade(selected, current);
}

function renderMarkers(entry) {
  board.removeArrows();
  board.removeMarkers(MARKER_TYPE.frame);
  if (study.current) {
    board.addMarker(MARKER_TYPE.frame, study.current.from);
    board.addMarker(MARKER_TYPE.frame, study.current.to);
  }
  if (state.hints && entry?.bestUci && !chess.isGameOver()) {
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

$("save-pgn").addEventListener("click", () => {
  const pgn = studyPgn(chess.getHeaders().FEN, study.log, study.ply);
  const url = URL.createObjectURL(new Blob([pgn], { type: "application/x-chess-pgn" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "kibitz-study.pgn";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
});

$("hints-toggle").addEventListener("change", (event) => {
  state.hints = event.target.checked;
  render();
});

$("depth").addEventListener("change", (event) => {
  state.depth = Number(event.target.value);
  analysis.delete(chess.fen());
  setStatus(state.status === "error" ? "error" : "ready");
  analyzePosition();
});

engine.onError = () => {
  state.pending = null;
  setStatus("error");
  render();
};

/* Start */

const boardImage = $("board").querySelector('svg[role="img"]');
boardImage.setAttribute("aria-label", "Chess position");
boardImage.setAttribute("aria-describedby", "turn-label position-description");
describeBoard();
render();
analyzePosition();

// Handy for poking at the app from the console or an automated browser.
window.kibitz = { chess, board, playMove, undo, newGame, study, state };
