import { PGN_RESULTS, QUALITY } from "../study.js";

export const STORAGE_KEY = "kibitz.progress.v1";
const MAX_ENTRIES = 30;
const statuses = new Set(["tried", "revealed", "solved"]);
const statusRank = { tried: 1, revealed: 2, solved: 3 };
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
const unreadable = "Saved progress could not be read. Review a game to start over.";
const invalid = "Some saved progress was invalid and has been skipped.";

function parseStored(raw) {
  let rows;
  try {
    rows = JSON.parse(raw);
    if (!Array.isArray(rows)) throw new Error();
  } catch {
    return { ok: false, entries: [], warning: unreadable };
  }
  const entries = [];
  let warning = null;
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
        else warning = invalid;
      }
      const entry = { id, date, color, opening, report, practice };
      if (entries.some(other => other.id === id || sameGame(other, entry))) throw new Error();
      entries.push(entry);
    } catch {
      warning = invalid;
    }
  }
  entries.sort((a, b) => b.date - a.date);
  entries.splice(MAX_ENTRIES);
  return { ok: true, entries, warning };
}

function applyStatus(entry, ply, status) {
  const current = entry.practice[ply];
  if (current === status || (statusRank[current] ?? 0) >= statusRank[status]) return false;
  entry.practice[ply] = status;
  return true;
}

// A failed write affects only games present when the change was made. In
// particular, retrying a clear must not delete newer saves from another tab.
function mergePending(local, remote, base) {
  const merged = remote.filter(row => !base.has(row.id) || local.some(entry => entry.id === row.id));
  for (const entry of local) {
    const previous = base.get(entry.id);
    const target = merged.find(row => previous ? row.id === entry.id : sameGame(row, entry));
    if (!target) {
      if (!previous) merged.push(entry);
      continue;
    }
    // A practice-only edit must not overwrite a newer analysis of this game.
    if (entry.report !== previous) {
      target.report = entry.report;
      target.opening = entry.opening;
    }
    for (const [ply, status] of Object.entries(entry.practice)) applyStatus(target, ply, status);
  }
  merged.sort((a, b) => b.date - a.date);
  merged.splice(MAX_ENTRIES);
  return merged;
}

export class Journal {
  entries = [];
  warning = null;
  #storage;
  #raw = null;
  #base = new Map();
  #dirty = false;
  #readable = false;

  constructor(storage) {
    this.#storage = storage;
    this.refresh();
  }

  #remember(raw, entries) {
    this.#raw = raw;
    this.#base = new Map(entries.map(entry => [entry.id, entry.report]));
  }

  refresh() {
    let raw;
    try {
      raw = this.#storage.getItem(STORAGE_KEY);
    } catch {
      this.#readable = false;
      this.warning = unavailable;
      return false;
    }
    this.#readable = true;
    if (raw === this.#raw) return false;
    const stored = raw == null ? { ok: true, entries: [], warning: null } : parseStored(raw);
    if (!stored.ok) {
      this.warning = stored.warning;
      return false;
    }
    const previous = this.#base;
    this.#remember(raw, stored.entries);
    this.entries = this.#dirty ? mergePending(this.entries, stored.entries, previous) : stored.entries;
    if (!this.#dirty) this.warning = stored.warning;
    return true;
  }

  save(report, color, opening = "") {
    if (!side(color)) throw new TypeError("Invalid player color.");
    if (typeof opening !== "string") throw new TypeError("Invalid opening name.");
    const data = { report: cleanReport(report), color, opening: opening.trim() };
    this.refresh();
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
    this.refresh();
    const entry = this.entries.find(row => row.id === id);
    if (!entry || !validPly(entry.report, ply)) return null;
    if (applyStatus(entry, ply, status) || this.#dirty) this.#persist();
    return entry;
  }

  remove(id) {
    this.refresh();
    const index = this.entries.findIndex(entry => entry.id === id);
    if (index === -1) return false;
    this.entries.splice(index, 1);
    this.#persist();
    return true;
  }

  clear() {
    this.refresh();
    this.entries.length = 0;
    this.#persist();
  }

  #persist() {
    this.#dirty = true;
    if (!this.#readable || !this.#storage.setItem) {
      this.warning = unavailable;
      return;
    }
    try {
      const raw = this.entries.length ? JSON.stringify(this.entries) : null;
      if (raw === null) this.#storage.removeItem(STORAGE_KEY);
      else this.#storage.setItem(STORAGE_KEY, raw);
      this.#remember(raw, this.entries);
      this.warning = null;
      this.#dirty = false;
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
