import { Chess } from "chess.js";
import { Study } from "../study.js";
import { action, element, sideName } from "./desk.js";

export function attachOpenings(desk) {
  const { board } = desk;
  const panel = desk.add("openings", "Openings", { playable: true, open: openBook, update: render });
  let book;
  const title = element("h2", "Opening explorer");
  const description = element("p");
  const choices = element("div", null, "tool-list");
  const label = element("label", "Find an opening by name or ECO code");
  const input = element("input");
  input.type = "search";
  input.placeholder = "Sicilian, London, C60";
  input.maxLength = 80;
  label.append(input);
  const results = element("div", null, "tool-list");
  const notice = element("p");
  notice.setAttribute("role", "status");
  const credit = element("a", "Lichess opening book · CC0");
  credit.href = "https://github.com/lichess-org/chess-openings";
  credit.target = "_blank";
  credit.rel = "noreferrer";
  const source = element("p");
  source.append(credit);
  input.addEventListener("input", search);
  panel.append(title, description, choices, label, notice, results, source);

  async function openBook() {
    if (!book) {
      description.textContent = "Loading the opening book…";
      input.disabled = true;
      try {
        book = await import("./openings.js");
      } catch {
        description.textContent = "The opening book didn’t load. Reload the board to try again.";
        return;
      }
      input.disabled = false;
    }
    render();
  }

  function choose(san) {
    if (!board.canSwitch()) return;
    const { ply, log } = board.study;
    if (ply < log.length && log[ply].san !== san && !confirm("Replace the remaining moves with this line?")) return;
    board.play(san);
  }

  function render() {
    if (!book) return;
    const { chess, log, ply } = board.study;
    const opening = book.explore(chess.fen(), log.slice(0, ply));
    title.textContent = opening.name ? `${opening.eco} · ${opening.name}` : "Opening explorer";
    const lines = chess.isGameOver() ? [] : opening.continuations.filter(line => line.name);
    const last = opening.name && !opening.exact ? "Last known opening shown. " : "";
    choices.replaceChildren();
    choices.hidden = !lines.length;
    description.textContent = lines.length
      ? `${last}${sideName(chess.turn())} to move. Choose a named continuation or play your own move.`
      : `${last}No named moves from here. Undo a move or search for another line.`;
    for (const line of lines) {
      const button = action("", () => choose(line.san), "line-row opening-choice");
      button.append(element("strong", line.san), element("span", `${line.eco} · ${line.name}`));
      choices.append(button);
    }
    if (input.value) {
      input.value = "";
      search();
    }
  }

  function search() {
    const query = input.value.trim();
    const matches = query ? book.searchOpenings(query) : [];
    results.replaceChildren();
    notice.textContent = !query ? "" : matches.length ? "Choose a line to load it on the board." : "No matches. Try a shorter name or an ECO code.";
    notice.hidden = !query;
    results.hidden = !matches.length;
    for (const match of matches) {
      const button = action("", () => {
        if (!board.canSwitch()) return;
        if (board.study.log.length && !confirm("Replace the current board with this opening?")) return;
        const next = new Study(new Chess());
        for (const san of match.moves) next.play(san, { strict: true });
        board.load(next);
        board.refresh();
        input.focus({ preventScroll: true });
      }, "line-row book-match");
      button.append(element("strong", `${match.eco} · ${match.name}`), element("span", match.moves.join(" ")));
      results.append(button);
    }
  }
  search();
}
