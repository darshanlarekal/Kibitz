import assert from "node:assert/strict";
import test from "node:test";
import { Journal, summarize } from "../training/progress.js";

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

function memoryStorage() {
  const map = new Map();
  return {
    map,
    failGet: null,
    failSet: null,
    failRemove: null,
    getItem(key) {
      if (this.failGet) throw this.failGet;
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      if (this.failSet) throw this.failSet;
      map.set(key, String(value));
    },
    removeItem(key) {
      if (this.failRemove) throw this.failRemove;
      map.delete(key);
    },
  };
}

function freezeClock(t, initial = 1_700_000_000_000) {
  let now = initial;
  const original = Date.now;
  Date.now = () => now;
  t.after(() => {
    Date.now = original;
  });
  return {
    tick(ms = 1000) {
      now += ms;
      return now;
    },
  };
}

function makeSide({ moves = 0, accuracy, mistakes = 0, blunders = 0, inaccuracies = 0, missed = 0 } = {}) {
  return {
    moves,
    accuracy: accuracy === undefined ? (moves ? 50 : null) : accuracy,
    mistakes,
    blunders,
    inaccuracies,
    missed,
  };
}

function makeItem(ply, options = {}) {
  const color = options.color ?? (ply % 2 === 1 ? "w" : "b");
  const from = options.from ?? "e2";
  const to = options.to ?? "e4";
  const san = options.san ?? "e4";
  const lan = options.lan ?? `${from}${to}`;
  return {
    number: options.number ?? Math.ceil(ply / 2),
    from,
    to,
    promotion: options.promotion ?? null,
    lan,
    san,
    before: options.before ?? START_FEN,
    color,
    quality: options.quality ?? "best",
    loss: options.loss ?? null,
    bestSan: options.bestSan ?? san,
    depth: options.depth ?? 12,
    enginePick: options.enginePick ?? true,
    ply,
    bestUci: options.bestUci ?? lan,
    pv: options.pv ?? [san],
    playedPv: options.playedPv ?? [],
    beforeEval: options.beforeEval ?? 50,
    afterEval: options.afterEval ?? 50,
    accuracy: options.accuracy ?? 90,
    missed: options.missed ?? false,
  };
}

function makeReport({ startFen = START_FEN, depth = 12, items, sides } = {}) {
  return {
    depth,
    startFen,
    items: items ?? [
      makeItem(1),
      makeItem(2, { color: "b", from: "e7", to: "e5", san: "e5", lan: "e7e5" }),
    ],
    sides: sides ?? {
      w: makeSide({ moves: 1, accuracy: 80 }),
      b: makeSide({ moves: 1, accuracy: 70 }),
    },
  };
}

const clone = (value) => JSON.parse(JSON.stringify(value));

test("saves, strips unknown data, persists practice, and reloads in the same shape", (t) => {
  freezeClock(t);
  const storage = memoryStorage();
  const journal = new Journal(storage);
  assert.deepEqual(journal.entries, []);
  assert.equal(journal.warning, null);

  const report = makeReport();
  report.headers = { White: "Hidden Name", Black: "Other Name" };
  report.apiKey = "secret-key";
  report.items[0].headers = { White: "Hidden Name" };
  report.items[0].apiKey = "secret-key";
  report.sides.w.extra = "ignore me";

  const entry = journal.save(report, "w", "  King's Pawn  ");
  assert.deepEqual(Object.keys(entry).sort(), ["color", "date", "id", "opening", "practice", "report"]);
  assert.equal(typeof entry.id, "string");
  assert.ok(entry.id.length > 0);
  assert.equal(typeof entry.date, "number");
  assert.equal(entry.color, "w");
  assert.equal(entry.opening, "King's Pawn");
  assert.deepEqual(entry.practice, {});
  assert.deepEqual(Object.keys(entry.report).sort(), ["depth", "items", "sides", "startFen"]);
  assert.deepEqual(Object.keys(entry.report.sides).sort(), ["b", "w"]);
  assert.deepEqual(Object.keys(entry.report.sides.w).sort(), ["accuracy", "blunders", "inaccuracies", "missed", "mistakes", "moves"]);
  assert.deepEqual(
    Object.keys(entry.report.items[0]).sort(),
    [
      "accuracy", "afterEval", "before", "beforeEval", "bestSan", "bestUci", "color", "depth",
      "enginePick", "from", "lan", "loss", "missed", "number", "playedPv", "ply", "promotion",
      "pv", "quality", "san", "to",
    ].sort(),
  );
  assert.equal("headers" in entry.report, false);
  assert.equal("apiKey" in entry.report, false);
  assert.equal("headers" in entry.report.items[0], false);
  assert.equal("extra" in entry.report.sides.w, false);

  const [key] = storage.map.keys();
  const raw = storage.map.get(key);
  assert.equal(raw.includes("Hidden Name"), false);
  assert.equal(raw.includes("secret-key"), false);

  journal.record(entry.id, 1, "solved");
  const reloaded = new Journal(storage);
  assert.equal(reloaded.warning, null);
  assert.deepEqual(reloaded.entries, journal.entries);
  assert.equal(reloaded.entries.length, 1);
  assert.equal(reloaded.entries[0].id, entry.id);
  assert.deepEqual(reloaded.entries[0].practice, { 1: "solved" });
});

test("deduplicates matches by start position, moves, and color across depth changes and preserves practice", (t) => {
  const clock = freezeClock(t);
  const storage = memoryStorage();
  const journal = new Journal(storage);

  const first = journal.save(makeReport({ depth: 10 }), "w", "King's Pawn");
  assert.equal(first.date, Date.now());
  journal.record(first.id, 1, "solved");
  journal.record(first.id, 2, "tried");

  clock.tick();
  const blackGame = journal.save(makeReport({ depth: 10 }), "b", "King's Pawn");
  assert.notEqual(blackGame.id, first.id);
  journal.record(blackGame.id, 1, "revealed");

  clock.tick();
  const deeper = makeReport({
    depth: 22,
    items: [
      makeItem(1, { depth: 22, accuracy: 100 }),
      makeItem(2, { color: "b", from: "e7", to: "e5", san: "e5", lan: "e7e5", depth: 22 }),
    ],
    sides: {
      w: makeSide({ moves: 1, accuracy: 95, mistakes: 2 }),
      b: makeSide({ moves: 1, accuracy: 75 }),
    },
  });
  const updated = journal.save(deeper, "w", "Renamed Opening");
  assert.equal(updated.id, first.id);
  assert.equal(updated.date, first.date);
  assert.equal(updated.report.depth, 22);
  assert.equal(updated.report.sides.w.accuracy, 95);
  assert.equal(updated.opening, "Renamed Opening");
  assert.deepEqual(updated.practice, { 1: "solved", 2: "tried" });
  assert.equal(journal.entries.length, 2);
  assert.deepEqual(journal.entries.map((entry) => entry.id), [blackGame.id, first.id]);

  const blackDeeper = journal.save(makeReport({ depth: 18 }), "b", "Black View");
  assert.equal(blackDeeper.id, blackGame.id);
  assert.equal(blackDeeper.date, blackGame.date);
  assert.deepEqual(blackDeeper.practice, { 1: "revealed" });

  const reloaded = new Journal(storage);
  assert.equal(reloaded.warning, null);
  assert.equal(reloaded.entries.length, 2);
  const savedW = reloaded.entries.find((entry) => entry.id === first.id);
  assert.equal(savedW.report.depth, 22);
  assert.deepEqual(savedW.practice, { 1: "solved", 2: "tried" });
  const savedB = reloaded.entries.find((entry) => entry.id === blackGame.id);
  assert.equal(savedB.report.depth, 18);
  assert.deepEqual(savedB.practice, { 1: "revealed" });

  clock.tick();
  const differentMoves = journal.save(
    makeReport({
      items: [
        makeItem(1, { from: "d2", to: "d4", san: "d4", lan: "d2d4" }),
        makeItem(2, { color: "b", from: "d7", to: "d5", san: "d5", lan: "d7d5" }),
      ],
    }),
    "w",
    "Queen's Pawn",
  );
  assert.notEqual(differentMoves.id, first.id);
  assert.equal(journal.entries.length, 3);

  clock.tick();
  const differentStart = journal.save(makeReport({ startFen: "8/8/8/8/8/8/8/K6k w - - 0 1" }), "w", "Other start");
  assert.notEqual(differentStart.id, first.id);
  assert.equal(journal.entries.length, 4);
});

test("keeps only the 30 newest games and preserves that order across reloads", (t) => {
  const clock = freezeClock(t);
  const storage = memoryStorage();
  const journal = new Journal(storage);

  for (let index = 0; index < 32; index += 1) {
    clock.tick();
    journal.save(makeReport({ startFen: `start-${index}` }), "w", `Opening ${index}`);
  }

  assert.equal(journal.entries.length, 30);
  assert.equal(journal.entries[0].report.startFen, "start-31");
  assert.equal(journal.entries[29].report.startFen, "start-2");

  const reloaded = new Journal(storage);
  assert.equal(reloaded.warning, null);
  assert.equal(reloaded.entries.length, 30);
  assert.deepEqual(reloaded.entries.map((entry) => entry.report.startFen), journal.entries.map((entry) => entry.report.startFen));
});

test("records tried, solved, and revealed, removes entries, clears storage, and validates inputs", (t) => {
  freezeClock(t);
  const storage = memoryStorage();
  const journal = new Journal(storage);
  const entry = journal.save(makeReport(), "w", "Opening");

  assert.deepEqual(journal.record(entry.id, 1, "tried").practice, { 1: "tried" });
  assert.deepEqual(journal.record(entry.id, 1, "solved").practice, { 1: "solved" });
  assert.deepEqual(journal.record(entry.id, "2", "revealed").practice, { 1: "solved", 2: "revealed" });
  assert.deepEqual(new Journal(storage).entries[0].practice, { 1: "solved", 2: "revealed" });

  assert.throws(() => journal.record(entry.id, 1, "done"), /Invalid practice status/);
  assert.equal(journal.record("missing", 1, "tried"), null);
  assert.equal(journal.record(entry.id, 3, "tried"), null);
  assert.equal(journal.record(entry.id, 0, "tried"), null);
  assert.equal(journal.record(entry.id, "01", "tried"), null);
  assert.deepEqual(journal.entries[0].practice, { 1: "solved", 2: "revealed" });

  assert.equal(journal.remove("missing"), false);
  assert.equal(journal.remove(entry.id), true);
  assert.deepEqual(journal.entries, []);
  assert.deepEqual(new Journal(storage).entries, []);

  const second = journal.save(makeReport(), "w", "Second");
  journal.record(second.id, 1, "tried");
  const [key] = storage.map.keys();
  assert.equal(storage.map.has(key), true);
  journal.clear();
  assert.deepEqual(journal.entries, []);
  assert.equal(journal.warning, null);
  assert.equal(storage.map.has(key), false);
  assert.deepEqual(new Journal(storage).entries, []);

  assert.throws(() => journal.save(makeReport(), "x", "Bad color"), /color/);
  assert.throws(() => journal.save(makeReport(), "w", 42), /opening/);
  assert.throws(() => journal.save({ ...makeReport(), items: "broken" }, "w", "Bad report"), /Invalid review report/);
  assert.deepEqual(journal.entries, []);
});

test("loads corrupt storage defensively and recovers with in-memory state", (t) => {
  freezeClock(t);
  const storage = memoryStorage();
  const probe = new Journal(storage);
  probe.save(makeReport(), "w", "Probe");
  const [key] = storage.map.keys();

  storage.map.set(key, "{not json");
  const brokenJson = new Journal(storage);
  assert.deepEqual(brokenJson.entries, []);
  assert.match(brokenJson.warning, /could not be read/);
  const recovered = brokenJson.save(makeReport(), "w", "Recovered");
  assert.equal(brokenJson.warning, null);
  assert.equal(brokenJson.entries.length, 1);
  assert.deepEqual(new Journal(storage).entries.map((entry) => entry.id), [recovered.id]);

  storage.map.set(key, JSON.stringify({ entries: [] }));
  const wrongShape = new Journal(storage);
  assert.deepEqual(wrongShape.entries, []);
  assert.match(wrongShape.warning, /could not be read/);

  const sourceStorage = memoryStorage();
  const source = new Journal(sourceStorage);
  const savedA = source.save(makeReport({ startFen: "game-a" }), "w", "A");
  source.record(savedA.id, 1, "solved");
  const savedB = source.save(makeReport({ startFen: "game-b" }), "w", "B");
  const [sourceKey] = sourceStorage.map.keys();
  const entryA = clone(source.entries.find((entry) => entry.id === savedA.id));
  const entryB = clone(source.entries.find((entry) => entry.id === savedB.id));
  entryB.practice = { 1: "solved", 2: "bogus", 99: "tried", 0: "tried" };
  entryB.headers = "hidden";
  const badSide = clone(entryA);
  badSide.id = "bad-side";
  badSide.report.sides.w = { ...badSide.report.sides.w, accuracy: 200 };

  sourceStorage.map.set(
    sourceKey,
    JSON.stringify([
      { ...entryA, headers: "hidden" },
      clone(entryA),
      { id: "no-report" },
      entryB,
      null,
      { ...entryA, id: "bad-color", color: "x" },
      badSide,
    ]),
  );

  const mixed = new Journal(sourceStorage);
  assert.equal(mixed.entries.length, 2);
  assert.match(mixed.warning, /invalid/);
  const loadedA = mixed.entries.find((entry) => entry.id === entryA.id);
  const loadedB = mixed.entries.find((entry) => entry.id === entryB.id);
  assert.ok(loadedA);
  assert.ok(loadedB);
  assert.deepEqual(loadedA.practice, { 1: "solved" });
  assert.equal("headers" in loadedA, false);
  assert.deepEqual(loadedB.practice, { 1: "solved" });
  assert.equal("headers" in loadedB, false);
  assert.equal(mixed.entries.some((entry) => entry.id === "bad-side"), false);
});

test("handles unavailable, full, and failing storage without losing in-memory state", (t) => {
  freezeClock(t);
  for (const storage of [null, undefined, {}, { getItem: () => { throw new Error("blocked"); } }]) {
    const journal = new Journal(storage);
    assert.deepEqual(journal.entries, []);
    assert.match(journal.warning, /storage is unavailable/i);
    const entry = journal.save(makeReport(), "w", "Memory");
    journal.record(entry.id, 1, "solved");
    assert.equal(journal.entries.length, 1);
    assert.deepEqual(journal.entries[0].practice, { 1: "solved" });
    assert.match(journal.warning, /storage is unavailable/i);
    assert.equal(journal.remove(entry.id), true);
    assert.equal(journal.entries.length, 0);
    journal.clear();
    assert.match(journal.warning, /storage is unavailable/i);
  }

  const storage = memoryStorage();
  const journal = new Journal(storage);
  const first = journal.save(makeReport({ startFen: "one" }), "w", "One");
  const [key] = storage.map.keys();
  const persistedBeforeQuota = storage.map.get(key);
  const quotaError = Object.assign(new Error("full"), { name: "QuotaExceededError" });
  storage.failSet = quotaError;

  const second = journal.save(makeReport({ startFen: "two" }), "w", "Two");
  assert.equal(journal.entries.length, 2);
  assert.match(journal.warning, /full/i);
  assert.equal(storage.map.get(key), persistedBeforeQuota);
  journal.record(second.id, 1, "solved");
  assert.equal(journal.entries.find((entry) => entry.id === second.id).practice[1], "solved");

  storage.failSet = null;
  journal.save(makeReport({ startFen: "three" }), "w", "Three");
  assert.equal(journal.warning, null);
  const reloaded = new Journal(storage);
  assert.equal(reloaded.entries.length, 3);
  assert.deepEqual(reloaded.entries.find((entry) => entry.id === second.id).practice, { 1: "solved" });

  storage.failSet = new Error("denied");
  const fourth = journal.save(makeReport({ startFen: "four" }), "w", "Four");
  assert.equal(journal.entries.length, 4);
  assert.match(journal.warning, /could not be saved/);
  assert.equal(journal.remove(fourth.id), true);
  assert.equal(journal.entries.some((entry) => entry.id === fourth.id), false);
  assert.match(journal.warning, /could not be saved/);

  storage.failSet = null;
  storage.failRemove = new Error("denied");
  journal.clear();
  assert.deepEqual(journal.entries, []);
  assert.match(journal.warning, /could not be saved/);
  storage.failRemove = null;
  journal.save(makeReport({ startFen: "fresh" }), "w", "Fresh");
  assert.equal(journal.warning, null);
  assert.equal(new Journal(storage).entries.length, 1);
  assert.notEqual(first.id, "");
});

test("reconciles independent saves, removals, and clears across stale journals", (t) => {
  const clock = freezeClock(t);
  const storage = memoryStorage();
  const a = new Journal(storage);
  const b = new Journal(storage);

  const entryA = a.save(makeReport({ startFen: "game-a" }), "w", "A");
  clock.tick();
  const entryB = b.save(makeReport({ startFen: "game-b" }), "w", "B");
  assert.deepEqual(new Journal(storage).entries.map((entry) => entry.report.startFen), ["game-b", "game-a"]);

  clock.tick();
  a.save(makeReport({ startFen: "game-c" }), "w", "C");
  assert.deepEqual(new Journal(storage).entries.map((entry) => entry.report.startFen), ["game-c", "game-b", "game-a"]);

  assert.equal(a.remove(entryA.id), true);
  clock.tick();
  b.save(makeReport({ startFen: "game-d" }), "w", "D");
  assert.deepEqual(new Journal(storage).entries.map((entry) => entry.report.startFen), ["game-d", "game-c", "game-b"]);

  a.clear();
  assert.equal(storage.map.size, 0);
  assert.equal(b.record(entryB.id, 1, "solved"), null);
  assert.equal(storage.map.size, 0);
  assert.deepEqual(new Journal(storage).entries, []);

  b.save(makeReport({ startFen: "game-e" }), "w", "E");
  assert.deepEqual(new Journal(storage).entries.map((entry) => entry.report.startFen), ["game-e"]);

  const observerStorage = memoryStorage();
  const writer = new Journal(observerStorage);
  const observer = new Journal(observerStorage);
  writer.save(makeReport({ startFen: "observed" }), "w", "Observed");
  assert.equal(observer.refresh(), true);
  assert.deepEqual(observer.entries.map((entry) => entry.report.startFen), ["observed"]);
  writer.clear();
  assert.equal(observer.refresh(), true);
  assert.deepEqual(observer.entries, []);
});

test("preserves the 30-entry cap and same-game matching across stale journals", (t) => {
  const clock = freezeClock(t);
  const storage = memoryStorage();
  const a = new Journal(storage);
  const b = new Journal(storage);

  for (let index = 0; index < 20; index += 1) {
    clock.tick();
    a.save(makeReport({ startFen: `a-${index}` }), "w", `A ${index}`);
  }
  for (let index = 0; index < 20; index += 1) {
    clock.tick();
    b.save(makeReport({ startFen: `b-${index}` }), "w", `B ${index}`);
  }

  const reloaded = new Journal(storage);
  assert.equal(reloaded.entries.length, 30);
  assert.equal(reloaded.entries[0].report.startFen, "b-19");
  assert.equal(reloaded.entries[29].report.startFen, "a-10");

  const sameStorage = memoryStorage();
  const first = new Journal(sameStorage);
  const second = new Journal(sameStorage);
  const saved = first.save(makeReport({ depth: 10 }), "w", "First");
  first.record(saved.id, 1, "solved");
  clock.tick();
  const updated = second.save(makeReport({ depth: 18 }), "w", "Second");
  assert.equal(updated.id, saved.id);
  assert.equal(updated.date, saved.date);
  assert.equal(updated.opening, "Second");
  assert.equal(updated.report.depth, 18);
  assert.deepEqual(updated.practice, { 1: "solved" });
  assert.equal(sameStorage.map.size, 1);
});

test("stale practice cannot downgrade solved status or resurrect deleted entries", (t) => {
  freezeClock(t);
  const storage = memoryStorage();
  const a = new Journal(storage);
  const entry = a.save(makeReport(), "w", "Practice");
  const b = new Journal(storage);

  a.record(entry.id, 1, "solved");
  assert.deepEqual(b.record(entry.id, 1, "tried").practice, { 1: "solved" });
  assert.deepEqual(new Journal(storage).entries[0].practice, { 1: "solved" });
  assert.deepEqual(b.record(entry.id, 1, "revealed").practice, { 1: "solved" });
  assert.deepEqual(new Journal(storage).entries[0].practice, { 1: "solved" });

  a.record(entry.id, 2, "revealed");
  assert.deepEqual(b.record(entry.id, 2, "tried").practice, { 1: "solved", 2: "revealed" });
  assert.deepEqual(new Journal(storage).entries[0].practice, { 1: "solved", 2: "revealed" });

  const other = b.save(makeReport({ startFen: "other" }), "w", "Other");
  assert.equal(a.remove(entry.id), true);
  assert.equal(b.record(entry.id, 1, "solved"), null);
  assert.deepEqual(new Journal(storage).entries.map((row) => row.id), [other.id]);

  const staleRecord = new Journal(storage);
  const staleRemove = new Journal(storage);
  b.clear();
  assert.equal(staleRecord.record(other.id, 1, "solved"), null);
  assert.equal(staleRemove.remove(other.id), false);
  assert.equal(storage.map.size, 0);
  assert.deepEqual(new Journal(storage).entries, []);
});

test("failed reads never publish a stale snapshot over another tab's changes", () => {
  const storage = memoryStorage();
  const writer = new Journal(storage);
  const stale = new Journal(storage);
  const remote = writer.save(makeReport(), "w");
  storage.failGet = new Error("read denied");
  const local = stale.save(makeReport({ startFen: "local" }), "b");
  assert.match(stale.warning, /unavailable/);
  storage.failGet = null;
  assert.deepEqual(new Journal(storage).entries.map(e => e.id), [remote.id]);
  stale.record(local.id, 1, "solved");
  const restored = new Journal(storage);
  assert.deepEqual(new Set(restored.entries.map(e => e.id)), new Set([local.id, remote.id]));
  assert.equal(restored.entries.find(e => e.id === local.id).practice[1], "solved");
});

test("recovering a failed clear leaves later saves in other tabs alone", () => {
  const storage = memoryStorage();
  const a = new Journal(storage);
  const b = new Journal(storage);
  a.save(makeReport(), "w");
  storage.failRemove = new Error("denied");
  a.clear();
  storage.failRemove = null;
  const newer = b.save(makeReport({ startFen: "newer" }), "w");
  a.save(makeReport({ startFen: "next" }), "w");
  assert.deepEqual(new Journal(storage).entries.map(e => e.report.startFen), ["next", newer.report.startFen]);
});

test("session-only practice does not revert a deeper review in a different tab", () => {
  const storage = memoryStorage();
  const a = new Journal(storage);
  const entry = a.save(makeReport({ depth: 8 }), "w");
  const b = new Journal(storage);
  storage.failSet = new Error("full");
  a.record(entry.id, 1, "solved");
  storage.failSet = null;
  b.save(makeReport({ depth: 16 }), "w");
  a.record(entry.id, 2, "tried");
  const [saved] = new Journal(storage).entries;
  assert.equal(saved.report.depth, 16);
  assert.deepEqual(saved.practice, { 1: "solved", 2: "tried" });
});

test("keeps deferred writes and merges them after failed persistence", (t) => {
  const clock = freezeClock(t);
  const quotaError = Object.assign(new Error("full"), { name: "QuotaExceededError" });
  const storage = memoryStorage();
  const a = new Journal(storage);
  const b = new Journal(storage);
  const shared = a.save(makeReport({ startFen: "shared" }), "w", "Shared");

  clock.tick();
  storage.failSet = quotaError;
  const failed = b.save(makeReport({ startFen: "failed" }), "w", "Failed");
  assert.equal(b.entries.length, 2);
  assert.match(b.warning, /full/i);
  assert.deepEqual(new Journal(storage).entries.map((entry) => entry.report.startFen), ["shared"]);

  storage.failSet = null;
  a.record(shared.id, 1, "solved");
  assert.deepEqual(new Journal(storage).entries.find((entry) => entry.id === shared.id).practice, { 1: "solved" });
  clock.tick();
  b.save(makeReport({ startFen: "next" }), "w", "Next");
  assert.equal(b.warning, null);
  const reloaded = new Journal(storage);
  assert.equal(reloaded.warning, null);
  assert.deepEqual(reloaded.entries.map((entry) => entry.report.startFen), ["next", "failed", "shared"]);
  assert.deepEqual(reloaded.entries.find((entry) => entry.id === shared.id).practice, { 1: "solved" });
  assert.ok(reloaded.entries.some((entry) => entry.id === failed.id));

  const practiceStorage = memoryStorage();
  const x = new Journal(practiceStorage);
  const saved = x.save(makeReport(), "w", "Practice");
  x.record(saved.id, 1, "tried");
  const y = new Journal(practiceStorage);
  practiceStorage.failSet = quotaError;
  assert.deepEqual(y.record(saved.id, 1, "solved").practice, { 1: "solved" });
  assert.match(y.warning, /full/i);

  practiceStorage.failSet = null;
  x.record(saved.id, 1, "revealed");
  clock.tick();
  y.save(makeReport({ startFen: "extra" }), "w", "Extra");
  const practiceReloaded = new Journal(practiceStorage);
  assert.deepEqual(practiceReloaded.entries.map((entry) => entry.report.startFen), ["extra", START_FEN]);
  assert.deepEqual(practiceReloaded.entries.find((entry) => entry.id === saved.id).practice, { 1: "solved" });

  practiceStorage.failSet = new Error("denied");
  assert.equal(y.remove(saved.id), true);
  assert.equal(y.entries.some((entry) => entry.id === saved.id), false);
  assert.match(y.warning, /could not be saved/);
  assert.equal(new Journal(practiceStorage).entries.some((entry) => entry.id === saved.id), true);

  practiceStorage.failSet = null;
  clock.tick();
  x.save(makeReport({ startFen: "after-remove" }), "w", "After remove");
  clock.tick();
  y.save(makeReport({ startFen: "y-next" }), "w", "Y next");
  const final = new Journal(practiceStorage);
  assert.equal(final.warning, null);
  assert.equal(final.entries.some((entry) => entry.id === saved.id), false);
  assert.deepEqual(final.entries.map((entry) => entry.report.startFen), ["y-next", "after-remove", "extra"]);
});

test("summarizes selected-side accuracy, halves trend, totals, practice, and openings", (t) => {
  const clock = freezeClock(t);
  const storage = memoryStorage();
  const journal = new Journal(storage);

  const games = [
    { color: "w", opening: "Sicilian", accuracy: 60, mistakes: 1, blunders: 1, missed: 2, practice: [[1, "solved"], [2, "tried"]] },
    { color: "w", opening: "Sicilian", accuracy: 70, mistakes: 2, blunders: 0, missed: 1, practice: [[1, "revealed"]] },
    { color: "b", opening: "French", accuracy: 80, mistakes: 0, blunders: 2, missed: 1, practice: [[1, "solved"], [2, "solved"]] },
    { color: "w", opening: "French", accuracy: 90, mistakes: 3, blunders: 1, missed: 0, practice: [] },
    { color: "w", opening: "French", moves: 0, accuracy: null, mistakes: 0, blunders: 0, missed: 0, practice: [] },
  ];

  for (const [index, game] of games.entries()) {
    clock.tick();
    const moves = game.moves ?? 1;
    const selected = makeSide({
      moves,
      accuracy: game.accuracy === null ? undefined : game.accuracy,
      mistakes: game.mistakes,
      blunders: game.blunders,
      missed: game.missed,
      inaccuracies: 4,
    });
    const other = makeSide({ moves: 1, accuracy: 1, mistakes: 99, blunders: 99, missed: 99 });
    const report = makeReport({
      startFen: `game-${index}`,
      items: moves ? undefined : [],
      sides: game.color === "w" ? { w: selected, b: other } : { w: other, b: selected },
    });
    const entry = journal.save(report, game.color, game.opening);
    for (const [ply, status] of game.practice) journal.record(entry.id, ply, status);
  }

  const order = journal.entries.map((entry) => entry.id);
  const summary = summarize([...journal.entries].reverse());
  assert.deepEqual(journal.entries.map((entry) => entry.id), order);
  assert.deepEqual(summary, {
    games: 5,
    accuracy: 75,
    previousAccuracy: 65,
    trend: 20,
    mistakes: 6,
    blunders: 4,
    missed: 4,
    solved: 3,
    attempted: 5,
    openings: [
      { name: "French", games: 3, accuracy: 85 },
      { name: "Sicilian", games: 2, accuracy: 65 },
    ],
  });
});

test("summarize returns clear null and signed-trend cases for short histories", () => {
  assert.deepEqual(summarize([]), {
    games: 0,
    accuracy: null,
    previousAccuracy: null,
    trend: null,
    mistakes: 0,
    blunders: 0,
    missed: 0,
    solved: 0,
    attempted: 0,
    openings: [],
  });

  const entry = (date, accuracy, practice = {}) => ({
    date,
    color: "w",
    opening: "Only",
    report: {
      sides: {
        w: makeSide({ moves: 1, accuracy }),
        b: makeSide({ moves: 1, accuracy: 99 }),
      },
    },
    practice,
  });

  const single = summarize([entry(1, 80, { 1: "tried" })]);
  assert.equal(single.accuracy, 80);
  assert.equal(single.previousAccuracy, null);
  assert.equal(single.trend, null);
  assert.equal(single.attempted, 1);
  assert.equal(single.solved, 0);

  const negative = summarize([entry(3, 50), entry(2, 60), entry(1, 70)]);
  assert.equal(negative.accuracy, 60);
  assert.equal(negative.previousAccuracy, 70);
  assert.equal(negative.trend, -15);

  const noSamples = summarize([
    {
      date: 1,
      color: "w",
      opening: "  ",
      report: {
        sides: {
          w: makeSide({ moves: 0 }),
          b: makeSide({ moves: 1, accuracy: 99 }),
        },
      },
      practice: { 1: "bogus", 2: "revealed" },
    },
  ]);
  assert.equal(noSamples.games, 1);
  assert.equal(noSamples.accuracy, null);
  assert.equal(noSamples.previousAccuracy, null);
  assert.equal(noSamples.trend, null);
  assert.equal(noSamples.attempted, 1);
  assert.equal(noSamples.solved, 0);
  assert.deepEqual(noSamples.openings, [{ name: "", games: 1, accuracy: null }]);
});
