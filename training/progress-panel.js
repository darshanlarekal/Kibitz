import { Chess } from "chess.js";
import { Study } from "../study.js";
import { playableFen } from "../hint.js";
import { action, byId, element, percent, sideName } from "./desk.js";
import { Journal, STORAGE_KEY, summarize } from "./progress.js";

function storage() {
  try { return window.localStorage; } catch { return null; }
}

const formatDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

export function attachProgress(desk, reviews) {
  const journal = new Journal(storage());
  const panel = desk.add("progress", "Progress", { open: render });
  reviews.onComplete = result => journal.save(result.report, result.color, result.opening);
  reviews.warning = () => journal.warning;

  function history() {
    journal.refresh();
    const current = reviews.current;
    if (!current) return journal.entries;
    const first = current.id === "current" ? current : journal.entries.find(entry => entry.id === current.id);
    return first ? [first, ...journal.entries.filter(entry => entry.id !== first.id)] : journal.entries;
  }

  function restore(entry) {
    if (!desk.board.canSwitch()) return false;
    let next;
    try {
      if (!playableFen(entry.report.startFen) || ![8, 12, 16].includes(entry.report.depth)) {
        throw new Error("Invalid starting position or depth");
      }
      next = new Study(new Chess(entry.report.startFen));
      for (const item of entry.report.items) {
        if (item.before !== next.chess.fen() || next.chess.isGameOver()) throw new Error("Inconsistent move history");
        next.play(item.san, { strict: true });
        if (next.current.lan !== item.lan || item.san === "--") throw new Error("Invalid move");
        if (item.result) next.current.result = item.result;
      }
    } catch {
      desk.show("progress");
      render("That review cannot be replayed. Import the original PGN again.");
      return false;
    }
    desk.board.load(next, entry.report.depth);
    if (next.log.length) reviews.display(entry);
    else {
      desk.show("board");
      desk.board.refresh();
    }
    return true;
  }

  function render(error) {
    journal.refresh();
    const entries = journal.entries;
    panel.replaceChildren(element("h2", "Your progress"));
    if (error || journal.warning) panel.append(element("p", error || journal.warning, "notice"));
    if (!entries.length) {
      panel.append(element("p", "Save a game review to track your accuracy, openings and practice in this browser. Nothing syncs across devices."),
        action("Review a game", () => byId("import-pgn").click(), "btn btn-primary"));
      return;
    }
    const stats = summarize(entries);
    const summary = element("p", `${stats.games} saved ${stats.games === 1 ? "review" : "reviews"}. Scores use the side you played.`);
    const accuracy = element("h3", `${percent(stats.accuracy)} average accuracy`);
    const change = stats.trend == null ? "Review another game for a comparison." :
      `Recent half vs earlier half: ${stats.trend > 0 ? "+" : ""}${Number(stats.trend.toFixed(1))} points (previously ${percent(stats.previousAccuracy)}).`;
    panel.append(summary, accuracy, element("p", change));
    const list = element("div", null, "tool-list history");
    for (const entry of entries) {
      const { color, report, date, opening } = entry;
      const score = report.sides[color].accuracy;
      const row = element("div", null, "history-row");
      const label = `${formatDate.format(date)} · ${sideName(color)}`;
      const open = action("", () => restore(entry), "line-row");
      const details = element("span", opening || report.items.slice(0, 4).map(i => i.san).join(" "));
      details.append(element("small", label));
      const number = element("strong", percent(score));
      const meter = element("meter");
      meter.max = 100;
      meter.value = score;
      meter.setAttribute("aria-hidden", "true");
      if (score !== null) number.append(meter);
      open.append(details, number);
      const remove = action("Remove", () => {
        if (!confirm(`Remove this review and its puzzle results? ${label}`)) return;
        if (reviews.current?.id === entry.id) reviews.forget();
        journal.remove(entry.id);
        render();
      }, "text-action");
      remove.setAttribute("aria-label", `Remove ${label}, ${opening || "game"}`);
      row.append(open, remove);
      list.append(row);
    }
    panel.append(list, element("p", `${stats.mistakes} mistakes · ${stats.blunders} blunders · ${stats.missed} missed chances. ${stats.solved} of ${stats.attempted} attempted puzzles solved.`),
      action("Practice missed moves", () => desk.show("puzzles")));
    if (stats.openings.length) {
      const table = element("table", null, "score-table");
      const row = table.createTHead().insertRow();
      for (const name of ["Opening", "Games", "Accuracy"]) row.append(element("th", name));
      const rows = table.createTBody();
      for (const opening of stats.openings.slice(0, 5)) {
        const row = rows.insertRow();
        row.append(element("th", opening.name || "Out of book"));
        row.insertCell().textContent = opening.games;
        row.insertCell().textContent = percent(opening.accuracy);
      }
      panel.append(element("h3", "Openings played"), table);
    }
    panel.append(element("p", "Choose a game to reopen it. This browser keeps your last 30 reviews."),
      action("Clear review history", () => {
        if (!confirm("Delete every saved review and puzzle result in this browser?")) return;
        reviews.forget();
        journal.clear();
        render();
      }));
  }

  function record(entry, ply, result) {
    if (entry.id === "current") entry.practice[ply] = result;
    else journal.record(entry.id, ply, result);
  }

  window.addEventListener("storage", event => {
    if (desk.active === "progress" && (event.key === null || event.key === STORAGE_KEY)) render();
  });
  return { history, record, restore, get warning() { return journal.warning; } };
}
