import { Chess } from "chess.js";
import { Study, QUALITY } from "../study.js";
import { action, element, sideName } from "./desk.js";
import {
  PLAY_LEVELS,
  DEFAULT_LEVEL_ID,
  levelFor,
  engineColor,
  resultFor,
  resignResult,
  legalMoveForUci,
  takebackPly,
  markResult,
  resultHeading,
  gameOverDetail,
  evalLabel,
} from "./play.js";
import {
  MAX_DIRECTIONS,
  directionChoices,
  focusFromDirection,
  focusFromOpening,
  legalMoveBySan,
  openingProgress,
} from "./play-opening.js";

export function attachPlay(desk) {
  const { board } = desk;
  const panel = desk.add("play", "Play", { playable: true, open, leave, update: renderPanel });
  let attached = false;
  let game = null;
  let movesSignature = null;
  let openingBook = null;
  let openingLoad = null;
  let selectedOpening = null;

  /* Setup view */

  const setup = element("div", null, "play-setup");
  const setupTitle = element("h2", "Play Stockfish");
  const setupNote = element("p", "Play a game against Stockfish, which runs locally in your browser. Your moves never leave this device.");
  const sideLabel = element("label", "Side");
  const sideSelect = element("select");
  for (const [value, label] of [["w", "White"], ["b", "Black"]]) {
    const option = element("option", label);
    option.value = value;
    sideSelect.append(option);
  }
  sideSelect.value = "w";
  sideLabel.append(sideSelect);
  const levelLabel = element("label", "Level");
  const levelSelect = element("select");
  for (const level of PLAY_LEVELS) {
    const option = element("option", level.label);
    option.value = level.id;
    levelSelect.append(option);
  }
  levelSelect.value = DEFAULT_LEVEL_ID;
  levelLabel.append(levelSelect);
  const openingLabel = element("label", "Opening focus (optional)");
  const openingSearch = element("input");
  openingSearch.type = "search";
  openingSearch.placeholder = "Italian, Najdorf, C60";
  openingSearch.maxLength = 80;
  openingSearch.autocomplete = "off";
  openingLabel.append(openingSearch);
  const openingSelectedRow = element("div", null, "opening-selected");
  const openingSelectedText = element("span");
  const openingClearButton = action("Clear", () => selectOpening(null), "btn opening-clear");
  openingSelectedRow.append(openingSelectedText, openingClearButton);
  openingSelectedRow.hidden = true;
  const openingNotice = element("p", null, "hint-note");
  openingNotice.setAttribute("role", "status");
  openingNotice.hidden = true;
  const openingResults = element("div", null, "tool-list opening-results");
  openingResults.hidden = true;
  const opponentBookLabel = element("label", null, "check");
  const opponentBookCheck = element("input");
  opponentBookCheck.type = "checkbox";
  opponentBookCheck.checked = true;
  opponentBookCheck.disabled = true;
  opponentBookLabel.append(opponentBookCheck, element("span", "Opponent follows book moves"));
  openingSearch.addEventListener("input", searchOpening);
  openingSearch.addEventListener("focus", () => { void ensureOpeningBook(); });
  const setupActions = element("div", null, "actions");
  setupActions.append(action("Start game", startGame, "btn btn-primary"));
  setup.append(
    setupTitle,
    setupNote,
    sideLabel,
    levelLabel,
    openingLabel,
    openingSelectedRow,
    openingNotice,
    openingResults,
    opponentBookLabel,
    setupActions,
  );

  /* Hints toggle shared by setup and active game views */

  const hintsLabel = element("label", null, "check");
  const hintsCheck = element("input");
  hintsCheck.type = "checkbox";
  const hintsText = element("span", "Show best move");
  hintsLabel.append(hintsCheck, hintsText);
  hintsCheck.addEventListener("change", () => board.setHints(hintsCheck.checked));

  /* Active game view */

  const gameView = element("div", null, "play-game");
  const heading = element("h2", "Play Stockfish");
  const statusLine = element("p");
  statusLine.setAttribute("role", "status");
  const summaryRow = element("div", null, "play-summary-row");
  const summary = element("p");
  summaryRow.append(summary, action("Change settings", showSetup));
  const openingPlan = element("div", null, "opening-plan");
  openingPlan.hidden = true;
  const openingPlanHead = element("div", null, "opening-plan-head");
  const openingPlanTitle = element("h3");
  openingPlanHead.append(openingPlanTitle, action("Stop focus", clearOpeningFocus, "btn opening-clear"));
  const openingPlanStatus = element("p", null, "opening-status");
  openingPlanStatus.setAttribute("role", "status");
  const openingPlanChoices = element("div", null, "tool-list opening-choices");
  openingPlanChoices.setAttribute("role", "group");
  openingPlanChoices.setAttribute("aria-label", "Opening directions");
  const openingPlanNote = element("p", null, "hint-note");
  openingPlan.append(openingPlanHead, openingPlanStatus, openingPlanChoices, openingPlanNote);
  const errorNote = element("p", null, "notice");
  errorNote.setAttribute("role", "alert");
  const resultNote = element("p", null, "hint-note");
  resultNote.hidden = true;
  const hintLine = element("p", null, "play-hint");
  hintLine.setAttribute("aria-live", "polite");
  const feedback = element("div", null, "feedback play-feedback");
  feedback.setAttribute("aria-live", "polite");
  const movesBlock = element("div", null, "play-moves");
  const movesTitle = element("h3", "Moves");
  const movesList = element("ol", null, "tool-list play-history");
  movesList.setAttribute("aria-label", "Move history");
  const movesEmpty = element("p", "No moves yet.", "empty");
  movesBlock.append(movesTitle, movesList, movesEmpty);
  const controls = element("div", null, "actions");
  const newGameButton = action("New game", newGame);
  const takeBackButton = action("Take back", undo);
  const resignButton = action("Resign", resign);
  const reviewButton = action("Review game", () => desk.show("review"));
  controls.append(newGameButton, takeBackButton, resignButton, reviewButton);
  gameView.append(heading, statusLine, summaryRow, openingPlan, errorNote, resultNote, hintLine, feedback, movesBlock, controls);
  panel.append(setup, gameView);

  const playControl = { canMove, canUndo, afterMove, afterAnalysis, onEngineError, newGame, undo };

  function placeHints(container, before = null) {
    if (hintsLabel.parentElement === container) {
      if (before ? hintsLabel.nextElementSibling === before : hintsLabel === container.lastElementChild) return;
    }
    if (before && before.parentElement === container) container.insertBefore(hintsLabel, before);
    else container.append(hintsLabel);
  }

  function syncHints() {
    const enabled = board.hints !== false;
    if (hintsCheck.checked !== enabled) hintsCheck.checked = enabled;
  }

  function open() {
    attached = true;
    board.setPlayControl(playControl);
    if (game && board.study === game.study) {
      const study = game.study;
      if (study.ply !== study.log.length) study.seek(study.log.length);
      board.load(study, game.level.depth);
      board.setOrientation(game.playerColor);
      renderPanel();
      board.refresh();
      return;
    }
    game = null;
    renderPanel();
  }

  function leave() {
    attached = false;
    board.setPlayControl(null);
  }

  function showSetup() {
    if (!attached) return;
    game = null;
    renderPanel();
    board.render();
  }

  function selectOpening(opening) {
    selectedOpening = focusFromOpening(opening);
    openingSelectedRow.hidden = !selectedOpening;
    opponentBookCheck.disabled = !selectedOpening;
    openingResults.hidden = true;
    openingResults.replaceChildren();
    if (selectedOpening) {
      openingSelectedText.textContent = `${selectedOpening.eco} · ${selectedOpening.name} — ${selectedOpening.moves.join(" ")}`;
      openingNotice.hidden = true;
      openingNotice.textContent = "";
    } else {
      openingSelectedText.textContent = "";
    }
    openingSearch.value = "";
  }

  function ensureOpeningBook() {
    if (openingBook) return Promise.resolve(openingBook);
    if (!openingLoad) {
      openingLoad = import("./openings.js").then(module => {
        openingBook = module;
        if (attached && game?.focus) renderPanel();
        return module;
      }).catch(() => {
        openingLoad = null;
        openingNotice.textContent = "The opening book could not load. You can still play a normal game.";
        openingNotice.hidden = false;
        return null;
      });
    }
    return openingLoad;
  }

  async function searchOpening() {
    const query = openingSearch.value.trim();
    openingNotice.hidden = true;
    openingNotice.textContent = "";
    openingResults.hidden = true;
    openingResults.replaceChildren();
    if (!query) return;
    const book = await ensureOpeningBook();
    if (!book || openingSearch.value.trim() !== query) return;
    const matches = book.searchOpenings(query, 6);
    if (!matches.length) {
      openingNotice.textContent = "No matching openings. Try a shorter name or an ECO code.";
      openingNotice.hidden = false;
      return;
    }
    openingResults.hidden = false;
    for (const match of matches) {
      const button = action("", () => selectOpening(match), "line-row book-match");
      button.append(element("strong", `${match.eco} · ${match.name}`), element("span", match.moves.join(" ")));
      openingResults.append(button);
    }
  }

  function clearOpeningFocus() {
    if (!attached || !game) return;
    game.focus = null;
    renderPanel();
  }

  function playPlayerMove(san) {
    if (!attached || !game || board.study !== game.study) return false;
    const study = game.study;
    if (game.finished || game.error || study.ply !== study.log.length || study.chess.turn() !== game.playerColor) {
      return false;
    }
    const move = legalMoveBySan(study.chess, san);
    if (!move) return false;
    game.entry = null;
    game.entryFen = null;
    try {
      board.play(move.san);
    } catch {
      return false;
    }
    afterMove();
    return true;
  }

  function chooseDirection(choice) {
    if (!attached || !game || board.study !== game.study || !choice) return;
    const study = game.study;
    if (game.finished || game.error || study.ply !== study.log.length || study.chess.turn() !== game.playerColor) {
      return;
    }
    const move = legalMoveBySan(study.chess, choice.san);
    if (!move) return;
    const nextFocus = focusFromDirection(study.log.slice(0, study.ply), {
      san: move.san,
      name: choice.name,
      eco: choice.eco,
    });
    if (!nextFocus) return;
    if (game.opponentBook && openingBook) {
      const probe = new Chess(study.chess.fen());
      try {
        probe.move(move.san, { strict: true });
        const reply = openingBook.bookReply(nextFocus.moves);
        if (reply && legalMoveBySan(probe, reply)) nextFocus.moves.push(reply);
      } catch {
        // Keep the selected direction; Stockfish replies when no book reply fits.
      }
    }
    const previous = game.focus;
    game.focus = nextFocus;
    if (!playPlayerMove(move.san)) game.focus = previous;
  }

  function bookSanForEngine(chess, study) {
    if (!game?.focus || !game.opponentBook || !openingBook) return null;
    const progress = openingProgress(game.focus, study.log, game.playerColor);
    if (progress?.status === "on-line" && progress.suggestedColor === engineColor(game.playerColor)) {
      const move = legalMoveBySan(chess, progress.suggestedMove);
      if (move) return move.san;
    }
    const played = study.log.slice(0, study.ply).map(record => record.san);
    const reply = openingBook.bookReply(played);
    if (reply) {
      const move = legalMoveBySan(chess, reply);
      if (move) return move.san;
    }
    const current = openingBook.explore(chess.fen(), study.log.slice(0, study.ply));
    const choice = directionChoices(current, 1)[0];
    if (choice) {
      const move = legalMoveBySan(chess, choice.san);
      if (move) return move.san;
    }
    return null;
  }

  function startGame() {
    if (!attached) return;
    const playerColor = sideSelect.value === "b" ? "b" : "w";
    const level = levelFor(levelSelect.value);
    const nextFocus = selectedOpening ? focusFromOpening(selectedOpening) : null;
    const next = new Study(new Chess());
    if (nextFocus) void ensureOpeningBook();
    game = {
      study: next,
      playerColor,
      level,
      depth: level.depth,
      focus: nextFocus,
      opponentBook: Boolean(nextFocus && opponentBookCheck.checked),
      finished: false,
      resignation: false,
      result: null,
      resultMarked: false,
      error: false,
      errorMessage: "",
      entry: null,
      entryFen: null,
    };
    movesSignature = null;
    board.load(next, level.depth);
    board.setOrientation(playerColor);
    board.setPlayControl(playControl);
    renderPanel();
    board.refresh();
  }

  function newGame() {
    if (!attached) return;
    startGame();
  }

  function canMove() {
    if (!attached || !game || board.study !== game.study) return false;
    if (game.finished || game.error) return false;
    const study = game.study;
    if (study.ply !== study.log.length) return false;
    if (study.chess.isGameOver()) return false;
    return study.chess.turn() === game.playerColor;
  }

  function canUndo() {
    return attached && Boolean(game) && board.study === game.study &&
      takebackPly(game.study.log, game.playerColor) !== null;
  }

  function undo() {
    if (!attached || !game || board.study !== game.study) return;
    const study = game.study;
    const target = takebackPly(study.log, game.playerColor);
    if (target === null) return;
    board.stopAnalysis();
    if (study.ply !== target) study.seek(target);
    study.log.length = target;
    if (study.current?.result) delete study.current.result;
    game.finished = false;
    game.resignation = false;
    game.result = null;
    game.resultMarked = false;
    game.error = false;
    game.errorMessage = "";
    game.entry = null;
    game.entryFen = null;
    movesSignature = null;
    board.refresh();
    renderPanel();
  }

  function resign() {
    if (!attached || !game || board.study !== game.study) return;
    const chess = game.study.chess;
    if (game.finished || game.result || resultFor(chess)) return;
    const result = resignResult(game.playerColor);
    game.finished = true;
    game.resignation = true;
    game.result = result;
    game.resultMarked = markResult(game.study, result);
    game.entry = null;
    game.entryFen = null;
    renderPanel();
    board.render();
  }

  function finishByPosition(result) {
    if (!game || !result) return;
    game.finished = true;
    game.resignation = false;
    game.result = result;
    game.resultMarked = markResult(game.study, result);
    game.entry = null;
    game.entryFen = null;
  }

  function failEngine(message) {
    if (!attached || !game || board.study !== game.study || game.finished) return;
    game.error = true;
    game.errorMessage = message;
    game.entry = null;
    game.entryFen = null;
    renderPanel();
    board.render();
  }

  function afterMove() {
    if (!attached || !game || board.study !== game.study) return;
    game.entry = null;
    game.entryFen = null;
    const result = resultFor(game.study.chess);
    if (result) finishByPosition(result);
    renderPanel();
  }

  function afterAnalysis({ fen, entry, gameOver } = {}) {
    if (!attached || !game || board.study !== game.study) return;
    const chess = game.study.chess;
    if (chess.fen() !== fen) return;
    if (game.finished || game.error) {
      renderPanel();
      return;
    }
    const result = resultFor(chess);
    if (gameOver || result) {
      finishByPosition(result ?? (gameOver ? "1/2-1/2" : null));
      renderPanel();
      return;
    }
    game.entry = entry ?? null;
    game.entryFen = fen;
    if (chess.turn() !== engineColor(game.playerColor)) {
      renderPanel();
      return;
    }
    const bookSan = bookSanForEngine(chess, game.study);
    if (bookSan) {
      const bookMove = legalMoveBySan(chess, bookSan);
      if (bookMove) {
        game.entry = null;
        game.entryFen = null;
        try {
          board.play(bookMove.san);
          afterMove();
          return;
        } catch {
          // Fall back to the engine move below.
        }
      }
    }
    if (!entry?.bestUci) {
      failEngine("Stockfish did not return a move. Try Take back or New game.");
      return;
    }
    const move = legalMoveForUci(chess, entry.bestUci);
    if (!move) {
      failEngine("Stockfish suggested an illegal move. Try Take back or New game.");
      return;
    }
    game.entry = null;
    game.entryFen = null;
    try {
      board.play(move.san);
    } catch {
      failEngine("Could not play Stockfish's move. Try Take back or New game.");
    }
  }

  function onEngineError() {
    if (!attached || !game || board.study !== game.study) return;
    if (game.finished) return;
    failEngine("Stockfish stopped. Reload the page to restart the engine, or start a new game.");
  }

  function lastPlayerMove(study, playerColor) {
    const end = Math.min(study.ply, study.log.length);
    for (let i = end - 1; i >= 0; i--) {
      if (study.log[i].color === playerColor) return study.log[i];
    }
    return null;
  }

  function renderMoves(log) {
    movesList.replaceChildren();
    const last = log.at(-1);
    for (let i = 0; i < log.length; i += 2) {
      const white = log[i];
      const black = log[i + 1];
      const row = element("li", null, "line-row play-move-row");
      row.append(element("span", `${white?.number ?? black?.number ?? i / 2 + 1}.`, "move-num"));
      row.append(element("span", white?.san ?? "…", white && white === last ? "play-move is-last" : "play-move"));
      row.append(element("span", black?.san ?? "", black && black === last ? "play-move is-last" : "play-move"));
      movesList.append(row);
    }
    movesList.scrollTop = movesList.scrollHeight;
  }

  function renderFeedback(study, playerColor) {
    feedback.replaceChildren();
    const record = lastPlayerMove(study, playerColor);
    if (!record) {
      feedback.append(element("p", "Make a move and the coach will compare it with Stockfish's pick."));
      return;
    }
    const text = element("p");
    text.append("You played ", element("strong", record.san));
    const quality = QUALITY[record.quality];
    if (!quality) {
      text.append(".");
      feedback.append(text);
      return;
    }
    if (record.quality === "best" && record.enginePick) {
      text.append(", the engine's pick.");
    } else {
      text.append(".");
      if (record.quality !== "best" && record.bestSan && record.bestSan !== record.san) {
        text.append(" Best was ", element("strong", record.bestSan), ".");
      }
    }
    feedback.append(text);
    const meta = element("div", null, "feedback-meta");
    meta.append(element("span", quality.label, `quality ${quality.tone}`));
    if (record.quality !== "best" && record.loss !== null && record.loss !== undefined && record.loss >= 0.05) {
      meta.append(element("span", `−${Number(record.loss.toFixed(2))}`, "loss"));
    }
    feedback.append(meta);
  }

  function renderOpeningPlan(study, over) {
    if (!game?.focus) {
      openingPlan.hidden = true;
      openingPlanChoices.replaceChildren();
      openingPlanNote.hidden = true;
      openingPlanNote.textContent = "";
      return;
    }
    openingPlan.hidden = false;
    const focus = game.focus;
    const progress = openingProgress(focus, study.log, game.playerColor);
    const played = study.log.slice(0, study.ply);
    const current = openingBook
      ? openingBook.explore(study.chess.fen(), played)
      : { name: null, eco: null, exact: false, continuations: [] };
    const currentLabel = current.name
      ? `${current.exact ? "" : "Last known: "}${current.eco} · ${current.name}`
      : null;
    openingPlanTitle.textContent = `${focus.eco} · ${focus.name}`;
    openingPlanChoices.replaceChildren();
    openingPlanNote.hidden = true;
    openingPlanNote.textContent = "";

    if (progress?.status === "on-line") {
      if (progress.suggestedColor === game.playerColor) {
        openingPlanStatus.textContent = `On line · Play ${progress.suggestedMove} (${progress.matched}/${progress.total})`;
      } else if (game.opponentBook) {
        openingPlanStatus.textContent = `On line · Opponent book move: ${progress.suggestedMove}`;
      } else {
        openingPlanStatus.textContent = `On line · Next book move: ${progress.suggestedMove}`;
      }
    } else if (progress?.status === "off-line") {
      const who = progress.deviation?.byPlayer ? "You" : "Opponent";
      openingPlanStatus.textContent = `${who} left the selected line${currentLabel ? ` · ${currentLabel}` : ""}`;
    } else {
      openingPlanStatus.textContent = `Selected line complete${currentLabel ? ` · ${currentLabel}` : ""}`;
    }

    if (over || game.error) return;
    const playerTurn = study.ply === study.log.length && study.chess.turn() === game.playerColor;
    if (!playerTurn) return;

    if (progress?.status === "on-line" && progress.suggestedColor === game.playerColor) {
      const button = action("", () => playPlayerMove(progress.suggestedMove), "line-row opening-choice");
      button.append(element("strong", `Play ${progress.suggestedMove}`), element("span", `Continue ${focus.name}`));
      openingPlanChoices.append(button);
      return;
    }

    const choices = directionChoices(current, MAX_DIRECTIONS);
    if (!choices.length) {
      openingPlanNote.textContent = current.name
        ? "No named opening moves from here; Stockfish keeps playing normally."
        : "Out of the opening book; Stockfish keeps playing normally.";
      openingPlanNote.hidden = false;
      return;
    }
    openingPlanNote.textContent = "Choose a named direction or play your own move.";
    openingPlanNote.hidden = false;
    for (const choice of choices) {
      const button = action("", () => chooseDirection(choice), "line-row opening-choice");
      button.append(element("strong", choice.san), element("span", `${choice.eco} · ${choice.name}`));
      openingPlanChoices.append(button);
    }
  }

  function renderPanel() {
    syncHints();
    if (!game) {
      setup.hidden = false;
      gameView.hidden = true;
      placeHints(setup, setupActions);
      return;
    }
    setup.hidden = true;
    gameView.hidden = false;
    placeHints(gameView);

    const study = game.study;
    const chess = study.chess;
    const positionResult = resultFor(chess);
    const result = game.result ?? positionResult;
    const over = game.finished || Boolean(result);
    const baseSummary = `${sideName(game.playerColor)} · ${game.level.label} (depth ${game.level.depth})`;
    summary.textContent = result ? `${baseSummary} · ${result}` : baseSummary;
    renderOpeningPlan(study, over);

    if (over) {
      const label = resultHeading(result, game.playerColor) || "Game over";
      const detail = game.resignation ? "You resigned" : gameOverDetail(chess);
      heading.textContent = label;
      statusLine.textContent = [label, detail, result].filter(Boolean).join(" · ");
    } else {
      heading.textContent = "Play Stockfish";
      statusLine.textContent = game.error
        ? "Stockfish unavailable"
        : chess.turn() === engineColor(game.playerColor) ? "Stockfish is thinking…" : "Your move";
    }

    errorNote.hidden = !game.error || over;
    errorNote.textContent = game.error && !over
      ? game.errorMessage || "Stockfish stopped. Reload the page or start a new game."
      : "";

    const hintsOn = board.hints !== false;
    const showHint = hintsOn && !over && !game.error && chess.turn() === game.playerColor;
    if (showHint) {
      const entry = game.entryFen === chess.fen() ? game.entry : null;
      const move = entry?.bestUci ? legalMoveForUci(chess, entry.bestUci) : null;
      if (move) {
        hintLine.replaceChildren("Best: ", element("strong", move.san), ` (${evalLabel(entry)})`);
      } else {
        hintLine.textContent = "Best: …";
      }
      hintLine.hidden = false;
    } else {
      hintLine.hidden = true;
      hintLine.replaceChildren();
    }

    renderFeedback(study, game.playerColor);

    const log = study.log;
    const signature = log.map(record => record.lan).join(" ");
    if (movesSignature !== signature) {
      movesSignature = signature;
      renderMoves(log);
    }
    movesEmpty.hidden = log.length > 0;
    movesList.hidden = log.length === 0;

    if (game.resignation && !game.resultMarked && log.length === 0) {
      resultNote.textContent = "No moves were played, so this resignation result is not included in a PGN.";
      resultNote.hidden = false;
    } else {
      resultNote.textContent = "";
      resultNote.hidden = true;
    }

    takeBackButton.disabled = !canUndo();
    resignButton.disabled = over;
  }

  return playControl;
}
