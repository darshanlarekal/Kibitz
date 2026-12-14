import { PGN_RESULTS, QUALITY } from "../study.js";

const STORAGE_KEY = "kibitz.progress.v1";
const MAX_ENTRIES = 30;
const statuses = new Set(["tried", "revealed", "solved"]);
const score = value => Number.isFinite(value) && value >= 0 && value <= 100;
const count = value => Number.isInteger(value) && value >= 0;
const side = value => value === "w" || value === "b";
const text = value => typeof value === "string" && value.length > 0;
const line = value => Array.isArray(value) && value.every(text);
const mean = values => values.length ? values.reduce((a, b) => a + b) / values.length : null;

// Allowlist the report independently of the input source. PGN headers, comments,
// provider settings and future transient fields do not belong in browser storage.
function cleanReport(source) {
  const { depth, startFen, items, sides } = source ?? {};
  if (!count(depth) || !text(startFen) || !Array.isArray(items) || !sides) {
    throw new Error("Invalid review report.");
  }
  function cleanSide({ moves, accuracy, mistakes, blunders, inaccuracies, missed }) {
    if (![moves, mistakes, blunders, inaccuracies, missed].every(count) || !(moves ? score(accuracy) : accuracy === null)) {
      throw new Error("Invalid review report scores.");
    }
    return { moves, accuracy, mistakes, blunders, inaccuracies, missed };
  }
  function cleanMove(item, index) {
    const { ply, number, from, to, promotion = null, san, lan, before, color, quality, loss, bestSan,
      bestUci, enginePick, pv, playedPv, beforeEval, afterEval, accuracy, missed } = item;
    if (ply !== index + 1 || !count(number) || !side(color) || !Object.hasOwn(QUALITY, quality) ||
        ![from, to, san, lan, before, bestSan, bestUci].every(text) || (promotion !== null && !text(promotion)) ||
        !count(item.depth) || (loss !== null && (!Number.isFinite(loss) || loss < 0)) ||
        typeof enginePick !== "boolean" || typeof missed !== "boolean" || !line(pv) || !line(playedPv) ||
        ![beforeEval, afterEval, accuracy].every(score)) throw new Error(`Invalid review report at move ${index + 1}.`);
    return { ply, number, from, to, promotion, san, lan, before, color, quality, loss, bestSan, depth: item.depth,
      bestUci, enginePick, pv: pv.slice(), playedPv: playedPv.slice(), beforeEval, afterEval, accuracy, missed };
  }
  const moves = items.map(cleanMove);
  const result = items.at(-1)?.result;
  if (PGN_RESULTS.includes(result) && result !== "*") moves.at(-1).result = result;
  return { depth, startFen, items: moves, sides: { w: cleanSide(sides.w), b: cleanSide(sides.b) } };
}

function sameGame(a, b) {
  const { items, startFen } = a.report;
  return a.color === b.color && startFen === b.report.startFen && items.length === b.report.items.length &&
    items.every((move, i) => move.lan === b.report.items[i].lan);
}

function validPly(report, key) {
  const ply = Number(key);
  return Number.isInteger(ply) && ply > 0 && ply <= report.items.length && String(ply) === String(key);
}

const unavailable = "Browser storage is unavailable. Progress is kept for this session only.";

export class Journal {
  entries = [];
  warning = null;
  #storage;

  constructor(storage) {
    this.#storage = storage;
    let raw;
    try { raw = storage.getItem(STORAGE_KEY); } catch {
      this.warning = unavailable;
      return;
    }
    if (raw == null) return;
    let rows;
    try {
      rows = JSON.parse(raw);
      if (!Array.isArray(rows)) throw new Error();
    } catch {
      this.warning = "Saved progress could not be read. Review a game to start over.";
      return;
    }
    const invalid = "Some saved progress was invalid and has been skipped.";
    for (const row of rows) {
      try {
        const { id, date, color, opening } = row;
        if (!text(id) || id === "current" || !count(date) || date > 8.64e15 || !side(color) || typeof opening !== "string") {
          throw new Error();
        }
        const report = cleanReport(row.report);
        const practice = {};
        for (const [key, status] of Object.entries(row.practice ?? {})) {
          if (validPly(report, key) && statuses.has(status)) practice[key] = status;
          else this.warning = invalid;
        }
        const entry = { id, date, color, opening, report, practice };
        if (this.entries.some(other => other.id === id || sameGame(other, entry))) throw new Error();
        this.entries.push(entry);
      } catch {
        this.warning = invalid;
      }
    }
    this.entries.sort((a, b) => b.date - a.date);
    this.entries.splice(MAX_ENTRIES);
  }

  save(report, color, opening = "") {
    if (!side(color)) throw new TypeError("Invalid player color.");
    if (typeof opening !== "string") throw new TypeError("Invalid opening name.");
    const data = { report: cleanReport(report), color, opening: opening.trim() };
    let entry = this.entries.find(other => sameGame(data, other));
    if (entry) Object.assign(entry, data);
    else {
      const id = crypto.getRandomValues(new Uint32Array(4)).join("-");
      entry = { ...data, id, date: Date.now(), practice: {} };
      this.entries.unshift(entry);
      if (this.entries.length > MAX_ENTRIES) this.entries.pop();
    }
    this.#persist();
    return entry;
  }

  record(id, ply, status) {
    if (!statuses.has(status)) throw new TypeError("Invalid practice status.");
    const entry = this.entries.find(row => row.id === id);
    if (!entry || !validPly(entry.report, ply)) return null;
    if (entry.practice[ply] !== status) {
      entry.practice[ply] = status;
      this.#persist();
    }
    return entry;
  }

  remove(id) {
    const index = this.entries.findIndex(entry => entry.id === id);
    if (index === -1) return false;
    this.entries.splice(index, 1);
    this.#persist();
    return true;
  }

  clear() {
    this.entries.length = 0;
    this.#persist();
  }

  #persist() {
    if (!this.#storage?.setItem) {
      this.warning = unavailable;
      return;
    }
    try {
      if (!this.entries.length) this.#storage.removeItem(STORAGE_KEY);
      else this.#storage.setItem(STORAGE_KEY, JSON.stringify(this.entries));
      this.warning = null;
    } catch (err) {
      this.warning = err.name === "QuotaExceededError" ? "Browser storage is full. Progress is kept for this session only."
        : "Progress could not be saved to browser storage. Changes apply only to this session.";
    }
  }
}

export function summarize(entries) {
  const stats = { games: entries.length, accuracy: null, previousAccuracy: null, trend: null, mistakes: 0, blunders: 0,
    missed: 0, solved: 0, attempted: 0, openings: [] };
  const samples = [];
  const groups = new Map();
  for (const entry of [...entries].sort((a, b) => b.date - a.date)) {
    const { mistakes, blunders, missed, accuracy } = entry.report.sides[entry.color];
    stats.mistakes += mistakes;
    stats.blunders += blunders;
    stats.missed += missed;
    const name = entry.opening.trim();
    if (!groups.has(name)) groups.set(name, { name, games: 0, scores: [] });
    const group = groups.get(name);
    group.games++;
    if (score(accuracy)) {
      samples.push(accuracy);
      group.scores.push(accuracy);
    }
    for (const status of Object.values(entry.practice)) {
      if (statuses.has(status)) stats.attempted++;
      if (status === "solved") stats.solved++;
    }
  }
  stats.accuracy = mean(samples);
  if (samples.length > 1) {
    const mid = Math.ceil(samples.length / 2);
    stats.previousAccuracy = mean(samples.slice(mid));
    stats.trend = mean(samples.slice(0, mid)) - stats.previousAccuracy;
  }
  stats.openings = [...groups.values()].map(({ name, games, scores }) => ({ name, games, accuracy: mean(scores) }))
    .sort((a, b) => b.games - a.games || a.name.localeCompare(b.name));
  return stats;
}
