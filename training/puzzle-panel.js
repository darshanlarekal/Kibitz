import { Puzzle, puzzleQueue } from "./puzzles.js";
import { action, byId, element, sideName } from "./desk.js";

export function attachPuzzles(desk, progress) {
  const { board } = desk;
  const panel = desk.add("puzzles", "Puzzles", { open, leave, playable: true });
  const form = byId("move-form");
  const status = element("p");
  status.setAttribute("role", "status");
  const title = element("h2");
  const caption = element("p");
  const variation = element("p", null, "solution");
  const actions = element("div", null, "actions");
  const next = action("Next puzzle", () => start((index + 1) % queue.length), "btn btn-primary");
  const retry = action("Retry", () => start(index));
  const reveal = action("Reveal line", showAnswer);
  const saved = element("p", null, "notice");
  actions.append(retry, reveal, next);
  const exit = action("Return to game", () => desk.show("board"));
  let entries, queue, index, puzzle;

  function open() {
    entries = progress.history();
    queue = puzzleQueue(entries);
    saved.hidden = !progress.warning;
    saved.textContent = progress.warning;
    if (!queue.length) {
      board.practice(null);
      panel.replaceChildren(element("h2", "Personal puzzles"),
        element("p", entries.length ? "No missed moves with a verified alternative for your side. Review another game to find a position to practice." : "Review a game and choose your side. You’ll get another try at the positions where a different move mattered."),
        action("Review a game", () => byId("import-pgn").click(), "btn btn-primary"), exit);
      return;
    }
    panel.replaceChildren(title, caption, status, variation, form, actions, saved, exit);
    start(0);
  }

  function start(at) {
    if (!board.canSwitch()) return;
    const previousIndex = index;
    index = at;
    const { item } = queue[index];
    if (puzzle && at === previousIndex) puzzle.reset();
    else puzzle = new Puzzle(item);
    title.textContent = `Puzzle ${index + 1} of ${queue.length}`;
    caption.textContent = `${sideName(item.color)} to move · Move ${item.number} in your game`;
    next.hidden = queue.length < 2;
    status.textContent = "Find Stockfish’s move. The opponent replies automatically.";
    draw(true);
  }

  function record(result) {
    const { id, item } = queue[index];
    const entry = entries.find(entry => entry.id === id);
    const old = entry.practice[item.ply];
    if (old !== "solved" && (!old || result !== "tried")) progress.record(entry, item.ply, result);
    saved.hidden = !progress.warning;
    saved.textContent = progress.warning;
  }

  function draw(reset = false) {
    const finished = puzzle.done || puzzle.revealed;
    const moves = puzzle.chess.history();
    variation.hidden = !moves.length;
    variation.textContent = moves.join(" ");
    form.hidden = finished;
    reveal.hidden = finished;
    retry.hidden = !finished && !puzzle.index;
    board.practice(puzzle, attempt, reset ? queue[index].item.color : null);
    if (finished) (next.hidden ? retry : next).focus({ preventScroll: true });
  }

  function attempt(move) {
    const result = puzzle.play(move);
    record(result.done ? "solved" : "tried");
    status.textContent = !result.correct ? "Legal, but not the engine line. Try another move." : result.done
      ? `Solved. In the game you played ${queue[index].item.san}.`
      : `Correct. Your opponent played ${result.reply}. Find the next move.`;
    draw();
  }

  function showAnswer() {
    if (!board.canSwitch()) return;
    puzzle.reveal();
    record("revealed");
    status.textContent = `You played ${queue[index].item.san}. Stockfish’s line starts with ${puzzle.solution[0]}.`;
    draw();
  }

  function leave() {
    byId("feedback").after(form);
    form.hidden = false;
    board.endPractice();
    entries = queue = puzzle = null;
    panel.replaceChildren();
  }
}
