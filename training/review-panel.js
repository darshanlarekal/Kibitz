import { Chess } from "chess.js";
import { QUALITY } from "../study.js";
import { parsePgn, reviewGame } from "./review.js";
import { action, byId, element, moveLabel, percent, sideName } from "./desk.js";

const sample = "1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0";

function importGame(open, submit) {
  const dialog = byId("import-dialog");
  const form = byId("import-form");
  const error = byId("import-error");
  const text = byId("pgn");
  const file = byId("pgn-file");
  const run = byId("run-review");
  byId("import-pgn").addEventListener("click", () => {
    if (!open()) return;
    form.reset();
    error.textContent = "";
    run.disabled = false;
    dialog.showModal();
    text.focus();
  });
  byId("import-close").addEventListener("click", () => dialog.close());
  byId("example").addEventListener("click", () => {
    file.value = "";
    text.value = sample;
    byId("player").value = "b";
    byId("remember").checked = false;
    error.textContent = "";
    run.disabled = false;
    text.focus();
  });
  text.addEventListener("input", () => {
    file.value = "";
    error.textContent = "";
    run.disabled = false;
  });
  file.addEventListener("change", async () => {
    const picked = file.files[0];
    if (!picked) return;
    error.textContent = "";
    text.value = "";
    if (picked.size > 800_000) {
      error.textContent = "Choose a single game of up to 200,000 characters.";
      return;
    }
    run.disabled = true;
    try {
      const pgn = await picked.text();
      if (picked === file.files[0]) text.value = pgn;
    } catch {
      if (picked === file.files[0]) error.textContent = "Could not read the file. Paste its moves instead.";
    } finally {
      if (picked === file.files[0]) run.disabled = false;
    }
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    let study;
    try {
      study = parsePgn(text.value);
    } catch (err) {
      error.textContent = err.message;
      text.focus();
      return;
    }
    dialog.close();
    submit(study, byId("player").value, Number(byId("review-depth").value), byId("remember").checked);
    text.value = file.value = "";
  });
}

function scoreTable(sides) {
  const table = element("table", null, "score-table");
  const headings = table.createTHead().insertRow();
  for (const name of ["Score", "White", "Black"]) headings.append(element("th", name));
  const body = table.createTBody();
  for (const [key, label] of [["accuracy", "Accuracy"], ["inaccuracies", "Inaccuracies"], ["mistakes", "Mistakes"], ["blunders", "Blunders"], ["missed", "Missed chances"]]) {
    const row = body.insertRow();
    row.append(element("th", label));
    for (const color of ["w", "b"]) {
      const value = sides[color][key];
      row.insertCell().textContent = key === "accuracy" ? percent(value) : value;
    }
  }
  return table;
}

function lineLink(item) {
  const link = element("a", item.pv.join(" "), "line-link");
  const params = new URLSearchParams({ fen: item.before, moves: item.pv.join(",") });
  link.href = `./#?${params}`;
  link.target = "_blank";
  link.rel = "noreferrer";
  link.title = "Open this alternative in a new board";
  return link;
}

function evalChart(items) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 320 50");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("score-chart");
  const scores = [items[0].beforeEval, ...items.map(item => item.afterEval)];
  const line = document.createElementNS(svg.namespaceURI, "polyline");
  line.setAttribute("points", scores.map((score, i) => `${320 * i / items.length},${48 - 0.46 * score}`).join(" "));
  const marker = document.createElementNS(svg.namespaceURI, "line");
  marker.setAttribute("y2", "50");
  svg.append(line, marker);
  return svg;
}

function applyGrades(study, report) {
  report.items.forEach(({ quality, loss, bestSan, enginePick }, index) => {
    Object.assign(study.log[index], { quality, loss, bestSan, enginePick, depth: report.depth });
  });
}

export function attachReview(desk) {
  const { board } = desk;
  const panel = desk.add("review", "Review", { open: render, leave: stop, update: selectMove });
  let request;
  let lastMove;
  let entry;
  let message = "";
  let selection;
  let player = "w";

  const reviews = {
    get current() {
      return lastMove && lastMove === board.study.log.at(-1) && entry.report.depth === board.depth ? entry : null;
    },
    forget() {
      lastMove = entry = selection = null;
      panel.replaceChildren();
    },
    display(next) {
      entry = next;
      player = next.color;
      lastMove = board.study.log.at(-1);
      applyGrades(board.study, next.report);
      message = "";
      desk.show("review");
      render();
      board.refresh();
    },
  };

  function stop() {
    if (!request) return;
    request.abort();
    request = null;
    desk.busy = false;
    board.stopAnalysis();
    message = "Review stopped. No partial scores were saved.";
    board.refresh();
    render();
  }

  async function run(color, depth, save) {
    if (request) return;
    player = color;
    const controller = new AbortController();
    request = controller;
    desk.busy = true;
    selection = null;
    const bar = element("progress");
    bar.setAttribute("aria-label", "Moves reviewed");
    bar.max = board.study.log.length;
    bar.value = 0;
    const status = element("p", `Reading ${bar.max} moves at depth ${depth}…`);
    status.setAttribute("role", "status");
    panel.replaceChildren(element("h2", "Reviewing game"), bar, status, action("Stop review", stop));
    const analyze = board.startBatch(depth);
    let report;
    try {
      report = await reviewGame(board.study, {
        depth, analyze, signal: controller.signal,
        onProgress(done, total) {
          bar.value = done;
          status.textContent = `${done} of ${total} moves · depth ${depth}`;
        },
      });
    } catch (err) {
      if (controller.signal.aborted) return;
      request = null;
      desk.busy = false;
      message = `Review failed: ${err.message}. Try a lower depth or reload Stockfish.`;
      board.refresh();
      render();
      return;
    }
    let opening = "";
    try {
      const { explore } = await import("./openings.js");
      const last = report.items.at(-1);
      const end = new Chess(last.before).move(last.san).after;
      opening = explore(end, report.items).name ?? "";
    } catch {
      // A missing book must not discard a completed engine review.
      opening = "Book unavailable";
    }
    if (controller.signal.aborted) return;
    desk.busy = false;
    request = null;
    const result = { id: "current", date: Date.now(), color, report, opening, practice: {} };
    reviews.display(save ? reviews.onComplete(result) : result);
    const turningPoint = report.items.filter(item => item.color === player && (item.missed || ["blunder", "mistake"].includes(item.quality)))
      .sort((a, b) => a.accuracy - b.accuracy)[0];
    if (turningPoint) board.seek(turningPoint.ply);
  }

  function selectMove() {
    if (!selection || !reviews.current) return;
    const ply = board.study.ply;
    const { slider, details, moves, chart } = selection;
    slider.value = ply;
    const marker = chart.lastElementChild;
    marker.setAttribute("x1", 320 * ply / entry.report.items.length);
    marker.setAttribute("x2", marker.getAttribute("x1"));
    moves.querySelector("[aria-current]")?.removeAttribute("aria-current");
    const target = moves.querySelector(`[data-step="${ply}"]`);
    if (target) {
      target.setAttribute("aria-current", "step");
      const top = target.offsetTop;
      if (top < moves.scrollTop || top + target.offsetHeight > moves.scrollTop + moves.clientHeight) moves.scrollTop = top;
    }
    details.replaceChildren();
    if (!ply) {
      details.textContent = "Starting position";
      slider.setAttribute("aria-valuetext", details.textContent);
      return;
    }
    const item = entry.report.items[ply - 1];
    const grade = QUALITY[item.quality];
    const title = `${moveLabel(item)} · ${grade.label}${item.missed ? " · Missed chance" : ""}`;
    slider.setAttribute("aria-valuetext", title);
    details.append(element("strong", title, `move-glyph ${grade.tone}`));
    details.append(element("p", `White’s chances: ${percent(item.beforeEval)} to ${percent(item.afterEval)}`));
    if (!item.enginePick && item.pv.length) {
      const line = element("p", "Try instead: ");
      line.append(lineLink(item));
      details.append(line);
    }
    if (item.playedPv.length) details.append(element("p", `After ${item.san}: ${item.playedPv.join(" ")}`));
  }

  function render() {
    selection = null;
    panel.replaceChildren(element("h2", "Game review"));
    if (message) panel.append(element("p", message, "notice"));
    if (!board.study.log.length) {
      panel.append(element("p", "Import a game to see accuracy for both sides and revisit turning points. You can also play through a line on the board."),
        action("Import a game", () => byId("import-pgn").click(), "btn btn-primary"),
        action("Try an example game", example));
      return;
    }
    if (!reviews.current) {
      panel.append(element("p", `Review all ${board.study.log.length} moves, including those after the current position. Stockfish will check both sides.`));
      const options = element("div", null, "actions");
      const side = byId("player").cloneNode(true);
      side.removeAttribute("id");
      side.value = player;
      const depth = byId("review-depth").cloneNode(true);
      depth.removeAttribute("id");
      depth.value = board.depth;
      for (const [label, input] of [["I played", side], ["Review depth", depth]]) {
        const control = element("label", label);
        control.append(input);
        options.append(control);
      }
      const save = byId("remember").parentElement.cloneNode(true);
      const check = save.querySelector("input");
      check.removeAttribute("id");
      check.checked = true;
      panel.append(options, save, action("Start review", () => run(side.value, Number(depth.value), check.checked), "btn btn-primary"));
      return;
    }
    const { report, color } = entry;
    const intro = element("p", `${sideName(color)} · ${report.items.length} moves · depth ${report.depth}`);
    if (entry.opening) intro.prepend(`${entry.opening} · `);
    panel.append(intro, scoreTable(report.sides));
    if (entry.id === "current") panel.append(element("p", "Not saved to Progress."));
    else if (reviews.warning()) panel.append(element("p", reviews.warning(), "notice"));
    const slider = element("input");
    slider.type = "range";
    slider.min = 0;
    slider.max = report.items.length;
    slider.setAttribute("aria-label", "Review position");
    slider.addEventListener("input", () => board.seek(Number(slider.value)));
    const details = element("div", null, "review-detail");
    details.setAttribute("aria-live", "polite");
    const moves = element("div", null, "tool-list");
    for (const item of report.items) {
      const button = action(moveLabel(item), () => board.seek(item.ply), "line-row");
      button.dataset.step = item.ply;
      const grade = QUALITY[item.quality];
      button.append(element("span", item.missed ? `${grade.label} · Missed chance` : grade.label, `move-glyph ${grade.tone}`));
      moves.append(button);
    }
    const actions = element("div", null, "actions");
    actions.append(action("View on board", () => desk.show("board")),
      action("Save full PGN", () => board.download(report.items.length)));
    const chart = evalChart(report.items);
    panel.append(chart, slider, details, moves, actions);
    selection = { chart, slider, details, moves };
    selectMove();
  }

  function start(study, color, depth, save = false) {
    stop();
    desk.show("review");
    board.load(study, depth);
    run(color, depth, save);
  }
  function example() { start(parsePgn(sample), "b", 8); }
  importGame(board.canSwitch, start);
  byId("review-board").addEventListener("click", () => {
    if (!board.canSwitch()) return;
    if (board.study.log.length) desk.show("review");
    else example();
  });
  return reviews;
}
