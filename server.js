// Local coach server: static files, plus a Stockfish-backed hint API
// that the lichess overlay calls.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import readline from "node:readline";
import { formatHint, hintPosition } from "./hint.js";
import { checkpointPath, checkpoints as MAIA3_MODELS } from "./scripts/engine-pins.js";

const require = createRequire(import.meta.url);
const { version } = require("./package.json");
const initStockfish = require("stockfish");

const root = path.dirname(fileURLToPath(import.meta.url));
const port = process.env.PORT === "0" ? 0 : Number(process.env.PORT) || 4173;

const ENGINE_BUILD = { lite: "lite-single", full: "single" };
const MAIA_RATINGS = [1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 1900];
const MAIA_DIR = process.env.KIBITZ_MAIA_DIR || path.join(root, "engines", "maia");
const MAIA_WEIGHTS = Object.fromEntries(
  MAIA_RATINGS.map((rating) => [`maia-${rating}`, path.join(MAIA_DIR, `maia-${rating}.pb.gz`)])
);
const LC0_PATH = process.env.KIBITZ_LC0 || path.join(root, "engines", "lc0", "build", "release", "lc0");
const LC0_LIBS = process.env.KIBITZ_LC0_LIBS || path.join(root, "engines", "deps", "usr", "lib");
const LC0_LIB = path.join(LC0_LIBS, "libopenblas.so.0");

const MAIA3_PYTHON = process.env.KIBITZ_MAIA3_PYTHON || path.join(root, "engines", "maia3-venv", "bin", "python");
const MAIA3_HF_HOME = process.env.KIBITZ_MAIA3_HF || path.join(root, "engines", "maia3-hf");
const MAIA3_READY = process.env.KIBITZ_MAIA3_READY || path.join(root, "engines", "maia3.ready");
let engineKind = "lite";
const brokenEngines = new Set();

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function isStockfish(kind) {
  return hasOwn(ENGINE_BUILD, kind);
}

function isMaia(kind) {
  return hasOwn(MAIA_WEIGHTS, kind);
}

function isMaia3(kind) {
  return hasOwn(MAIA3_MODELS, kind);
}

function isEngine(kind) {
  return isStockfish(kind) || isMaia(kind) || isMaia3(kind);
}

function engineLabel(kind) {
  if (isMaia(kind)) return `Maia ${kind.slice(5)}`;
  if (isMaia3(kind)) return `Maia 3 ${kind.slice(6).toUpperCase()}`;
  return kind === "full" ? "Stockfish Full" : "Stockfish Lite";
}

function engineAvailable(kind) {
  if (brokenEngines.has(kind)) return false;
  if (isMaia(kind)) {
    return existsSync(LC0_PATH) && existsSync(LC0_LIB) && existsSync(MAIA_WEIGHTS[kind]);
  }
  if (isMaia3(kind)) {
    return existsSync(MAIA3_PYTHON) && existsSync(MAIA3_READY) && existsSync(checkpointPath(MAIA3_HF_HOME, kind));
  }
  if (isStockfish(kind)) {
    try {
      initStockfish.findEngine(ENGINE_BUILD[kind]);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

function servingReady() {
  if (isMaia(engineKind) || isMaia3(engineKind)) return engineReady && modelLoaded;
  return engineReady;
}

/* Stockfish, one search at a time */

// The engine runs as a child process so its output arrives line by line.
// If it crashes, pending searches are failed and a fresh engine is started,
// so one bad search cannot take the coach offline for the rest of the game.
let engineProcess = null;
let readyTimer = null;
let restartTimer = null;

const engineQueue = [];
let engineSearch = null;
let searchTimedOut = false;
let engineReady = false;
let modelLoaded = false;
let maiaWarmup = false;
let warmupTimer = null;
let engineFailures = 0;
let firstFailureAt = 0;
let restartDelay = 1000;
const clientSeq = new Map();
const SEARCH_TIMEOUT_MS = 25000;
const MAX_QUEUE = 32;

function engineWriteFailed(proc, error) {
  if (proc !== engineProcess) return;
  console.error("engine write failed:", error?.message || error);
  failEngine();
}

function sendEngine(command) {
  const proc = engineProcess;
  if (!proc) return;
  try {
    proc.stdin.write(`${command}\n`);
  } catch (error) {
    engineWriteFailed(proc, error);
  }
}

function scheduleRestart() {
  if (restartTimer) return;
  const delay = restartDelay;
  restartDelay = Math.min(restartDelay * 2, 30000);
  restartTimer = setTimeout(() => {
    restartTimer = null;
    startEngine();
  }, delay);
}

function resetEngineFailures() {
  // A restart that only reaches readiness can still crash on the first search.
  // Keep the failure streak, timeout flag and backoff until a real bestmove
  // arrives or the engine is switched.
  searchTimedOut = false;
  engineFailures = 0;
  firstFailureAt = 0;
  restartDelay = 1000;
}

function failEngine() {
  const failedProcess = engineProcess;
  engineProcess = null;
  try {
    failedProcess?.kill("SIGKILL");
  } catch {
    // already gone
  }
  engineReady = false;
  modelLoaded = false;
  maiaWarmup = false;
  clearTimeout(readyTimer);
  clearTimeout(warmupTimer);
  engineFailures++;
  if (!firstFailureAt) firstFailureAt = Date.now();
  if (Date.now() - firstFailureAt > 60000) {
    engineFailures = 1;
    firstFailureAt = Date.now();
  }
  if (engineKind !== "lite" && engineFailures >= 3) {
    brokenEngines.add(engineKind);
    console.error(`engine ${engineKind} failed ${engineFailures} times - falling back to lite`);
    engineKind = "lite";
    resetEngineFailures();
  }
  if (engineSearch) {
    clearTimeout(engineSearch.timer);
    clearTimeout(engineSearch.killTimer);
    engineSearch.resolve(null);
    engineSearch = null;
  }
  for (const queued of engineQueue.splice(0)) {
    clearTimeout(queued.queueTimer);
    queued.resolve(null);
  }
  if (!engineAvailable(engineKind)) {
    engineReady = false;
    return;
  }
  scheduleRestart();
}

function startEngine() {
  engineReady = false;
  modelLoaded = false;
  maiaWarmup = false;
  clearTimeout(readyTimer);
  clearTimeout(warmupTimer);
  if (!engineAvailable(engineKind)) {
    console.error(`engine ${engineKind} unavailable - falling back to lite`);
    engineKind = "lite";
    searchTimedOut = false;
    if (!engineAvailable("lite")) return;
  }
  let command;
  let args;
  let env = process.env;
  if (isMaia3(engineKind)) {
    command = MAIA3_PYTHON;
    args = [
      "-m",
      "maia3.uci",
      "--model",
      engineKind,
      "--checkpoint",
      checkpointPath(MAIA3_HF_HOME, engineKind),
      "--local-files-only",
      "--device",
      "cpu",
      "--no-use-amp",
      "--temperature",
      "0",
    ];
    env = {
      ...process.env,
      HF_HOME: MAIA3_HF_HOME,
      PYTHONUNBUFFERED: "1",
      OMP_NUM_THREADS: process.env.OMP_NUM_THREADS || "8",
    };
  } else if (isMaia(engineKind)) {
    command = LC0_PATH;
    args = [
      `--weights=${MAIA_WEIGHTS[engineKind]}`,
      "--backend=blas",
      "--threads=1",
      "--minibatch-size=1",
    ];
    env = {
      ...process.env,
      LD_LIBRARY_PATH: [LC0_LIBS, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":"),
    };
  } else {
    command = process.execPath;
    args = [initStockfish.findEngine(ENGINE_BUILD[engineKind])];
  }
  let stderrTail = "";
  const proc = spawn(command, args, {
    stdio: "pipe",
    env,
  });
  engineProcess = proc;
  // A live child can close stdin. EPIPE then arrives after write() has returned.
  proc.stdin.on("error", (error) => engineWriteFailed(proc, error));
  readline.createInterface({ input: proc.stdout }).on("line", (line) => {
    if (proc === engineProcess) onEngineLine(line);
  });
  proc.stderr.on("data", (chunk) => {
    if (proc !== engineProcess) return;
    stderrTail = (stderrTail + String(chunk)).slice(-4000);
  });
  proc.on("error", (error) => {
    if (proc !== engineProcess) return;
    console.error("engine spawn failed:", error?.message || error);
    failEngine();
  });
  proc.on("exit", (code, signal) => {
    if (proc !== engineProcess) return;
    console.error(`engine ${engineKind} exited with code ${code} signal ${signal} - restarting`);
    const tail = stderrTail.replace(/\s+/g, " ").trim().slice(-600);
    if (tail) console.error("engine stderr tail:", tail);
    failEngine();
  });
  // A half-started engine would otherwise leave every hint queued forever.
  const readyMs = isMaia3(engineKind) ? 180000 : 15000;
  readyTimer = setTimeout(() => {
    if (!engineReady && proc === engineProcess) {
      console.error("engine did not become ready - restarting");
      try {
        proc.kill("SIGKILL");
      } catch {
        // already gone
      }
    }
  }, readyMs);
  sendEngine("uci");
}

// Switching engines means starting a different process. In-flight work is
// cancelled and the next request waits for the new engine to be ready.
function switchEngine(kind) {
  if (kind === engineKind) return engineKind;
  if (!isEngine(kind)) return engineKind;
  if (!engineAvailable(kind)) {
    console.error(`engine ${kind} unavailable`);
    return engineKind;
  }
  console.log(`switching engine to ${kind}`);
  engineKind = kind;
  resetEngineFailures();
  modelLoaded = false;
  maiaWarmup = false;
  const proc = engineProcess;
  engineProcess = null; // old process events are now ignored
  engineReady = false;
  clearTimeout(readyTimer);
  clearTimeout(warmupTimer);
  clearTimeout(restartTimer);
  restartTimer = null;
  if (engineSearch) {
    clearTimeout(engineSearch.timer);
    clearTimeout(engineSearch.killTimer);
    engineSearch.resolve(null);
    engineSearch = null;
  }
  for (const queued of engineQueue.splice(0)) {
    clearTimeout(queued.queueTimer);
    queued.resolve(null);
  }
  try {
    proc?.kill("SIGKILL");
  } catch {
    // already gone
  }
  startEngine();
  return engineKind;
}

function cancelSearch(entry) {
  if (entry === engineSearch) {
    // The active slot belongs to this search until its bestmove arrives.
    if (!entry.cancelled) {
      entry.cancelled = true;
      sendEngine("stop");
    }
    return;
  }
  const index = engineQueue.indexOf(entry);
  if (index === -1) return;
  engineQueue.splice(index, 1);
  clearTimeout(entry.queueTimer);
  entry.resolve(null);
}

function acceptSequence(client, seq) {
  if (!client || !seq) return true;
  const latest = clientSeq.get(client) ?? 0;
  if (seq <= latest) return seq === latest;
  clientSeq.set(client, seq);
  if (clientSeq.size > 500) {
    clientSeq.delete(clientSeq.keys().next().value);
  }
  if (engineSearch?.client === client && engineSearch.seq < seq) cancelSearch(engineSearch);
  for (let index = engineQueue.length - 1; index >= 0; index--) {
    const queued = engineQueue[index];
    if (queued.client === client && queued.seq < seq) cancelSearch(queued);
  }
  return true;
}

function onEngineLine(rawLine) {
  const line = String(rawLine).trim();
  if (process.env.KIBITZ_DEBUG) console.log("engine:", line);
  if (line === "uciok") {
    if (isMaia3(engineKind)) {
      sendEngine("setoption name MultiPV value 3");
    } else if (isMaia(engineKind)) {
      sendEngine("setoption name MultiPV value 3");
    } else {
      sendEngine("setoption name Hash value 32");
    }
    sendEngine("isready");
    return;
  }
  if (line === "readyok") {
    engineReady = true;
    clearTimeout(readyTimer);
    if ((isMaia(engineKind) || isMaia3(engineKind)) && !modelLoaded) {
      // Both loaders answer readyok before the network/model is ready. Run
      // one search and discard it so the first real hint is stable.
      const maia3 = isMaia3(engineKind);
      maiaWarmup = true;
      sendEngine("setoption name MultiPV value 1");
      sendEngine("position startpos");
      sendEngine(maia3 ? "go" : "go nodes 1");
      clearTimeout(warmupTimer);
      warmupTimer = setTimeout(() => {
        if (maiaWarmup) {
          console.error(`${engineKind} warmup timed out - restarting engine`);
          try {
            engineProcess?.kill("SIGKILL");
          } catch {
            // already gone
          }
        }
      }, maia3 ? 180000 : 20000);
    } else {
      drainEngine();
    }
    return;
  }
  if (line.startsWith("info ")) {
    if (engineSearch) readEngineInfo(engineSearch, line);
    return;
  }
  if (line.startsWith("bestmove")) {
    if (maiaWarmup) {
      maiaWarmup = false;
      modelLoaded = true;
      clearTimeout(warmupTimer);
      drainEngine();
      return;
    }
    const search = engineSearch;
    engineSearch = null;
    if (search) {
      clearTimeout(search.timer);
      clearTimeout(search.killTimer);
      if (search.cancelled) {
        search.resolve(null);
      } else {
        const uci = line.split(/\s+/)[1];
        const lines = Object.entries(search.lines)
          .map(([rank, slot]) => ({ rank: Number(rank), ...slot }))
          .sort((a, b) => a.rank - b.rank);
        const valid = uci && uci !== "(none)" && uci !== "0000";
        if (valid) resetEngineFailures();
        search.resolve(valid ? { uci, lines } : null);
      }
    }
    drainEngine();
  }
}

function readEngineInfo(search, line) {
  const rank = Number(/ multipv (\d+)/.exec(line)?.[1] ?? 1);
  const slot = search.lines[rank] || (search.lines[rank] = { pv: [] });
  const depth = / depth (\d+)/.exec(line);
  const cp = / score cp (-?\d+)/.exec(line);
  const mate = / score mate (-?\d+)/.exec(line);
  const pv = / pv (.+)$/.exec(line);
  if (depth) slot.depth = Number(depth[1]);
  if (cp) {
    slot.cp = Number(cp[1]);
    slot.mate = undefined;
  }
  if (mate) {
    slot.mate = Number(mate[1]);
    slot.cp = undefined;
  }
  if (pv) slot.pv = pv[1].trim().split(" ");
}

function drainEngine() {
  if (!engineReady || engineSearch || !engineQueue.length) return;
  if ((isMaia(engineKind) || isMaia3(engineKind)) && !modelLoaded) return;
  const search = engineQueue.shift();
  clearTimeout(search.queueTimer);
  engineSearch = search;
  search.startedAt = performance.now();
  if (process.env.KIBITZ_DEBUG) {
    console.log(
      `go engine=${engineKind} depth=${search.depth} multipv=${search.multipv} client=${search.client || "-"} seq=${search.seq}`
    );
  }
  sendEngine(`setoption name MultiPV value ${search.multipv}`);
  if (isMaia3(engineKind)) {
    sendEngine(`setoption name Elo value ${search.elo ?? 1500}`);
    sendEngine(`setoption name Temperature value ${search.temperature ?? 0}`);
    sendEngine(`setoption name TopP value ${search.topP ?? 1}`);
  }
  sendEngine(`position fen ${search.fen}`);
  if (isMaia3(engineKind)) {
    sendEngine("go");
  } else if (isMaia(engineKind)) {
    // Maia is trained to play like a human at a fixed rating; one node is the
    // intended operating point and depth does not apply.
    sendEngine("go nodes 1");
  } else {
    sendEngine(`go depth ${search.depth}`);
  }
  // Watchdog: an engine that stops answering must not block every later hint.
  search.timer = setTimeout(() => {
    if (engineSearch !== search) return;
    // Keep the timeout visible through recovery until this engine answers a new search.
    searchTimedOut = true;
    cancelSearch(search);
  }, SEARCH_TIMEOUT_MS);
  // If it ignores stop as well, kill it; the exit handler restarts it.
  search.killTimer = setTimeout(() => {
    if (engineSearch === search) {
      console.error("engine ignored stop - killing it");
      try {
        engineProcess?.kill("SIGKILL");
      } catch {
        // already gone
      }
    }
  }, SEARCH_TIMEOUT_MS + 5000);
}

function search(fen, depth, multipv = 1, client = "", seq = 0, elo = 1500, temperature = 0, topP = 1, state = {}) {
  return new Promise((resolve) => {
    if (state.aborted) {
      resolve(null);
      return;
    }
    if (engineQueue.length >= MAX_QUEUE) {
      resolve({ busy: true });
      return;
    }
    const entry = {
      fen,
      depth,
      multipv,
      client,
      seq,
      elo,
      temperature,
      topP,
      lines: {},
      resolve,
    };
    state.entry = entry;
    entry.queueTimer = setTimeout(cancelSearch, 30000, entry);
    engineQueue.push(entry);
    drainEngine();
  });
}

startEngine();

/* Hint cache */

const hintCache = new Map();
const HINT_CACHE_LIMIT = 300;

/* Hint API */

function intParam(params, name, fallback, min, max) {
  const raw = params.get(name);
  if (raw === null || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function numberParam(params, name, fallback, min, max) {
  const raw = params.get(name);
  if (raw === null || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

async function buildHint(url, headers = {}, state = {}) {
  const depth = intParam(url.searchParams, "depth", 12, 6, 18);
  const multipv = intParam(url.searchParams, "multipv", 3, 1, 5);
  if (process.env.KIBITZ_DEBUG) {
    console.log(`hint depth=${depth} multipv=${multipv} client=${headers["x-kibitz-client"] || "-"} seq=${headers["x-kibitz-seq"] || 0}`);
  }
  let position;
  try {
    position = hintPosition(url.searchParams);
  } catch {
    return { error: "invalid position" };
  }
  const { fen, turn, terminal } = position;
  const client = String(headers["x-kibitz-client"] || "").slice(0, 64);
  const rawSeq = Number(headers["x-kibitz-seq"]);
  const seq = Number.isSafeInteger(rawSeq) && rawSeq > 0 ? rawSeq : 0;
  if (state.aborted || !acceptSequence(client, seq)) return { cancelled: true };

  const elo = intParam(url.searchParams, "elo", 1500, 0, 5000);
  const temperature = numberParam(url.searchParams, "temperature", 0, 0, 2);
  const topP = numberParam(url.searchParams, "topP", 1, 0.05, 1);

  if (process.env.KIBITZ_DEBUG) {
    console.log(
      `hint fen=${fen} engine=${engineKind} elo=${elo} temp=${temperature} topP=${topP}`
    );
  }
  if (terminal) {
    return { fen, turn, depth, engine: engineKind, terminal, best: null, lines: [], eval: null };
  }

  const stochastic = isMaia3(engineKind) && temperature > 0;
  const maia3Key = isMaia3(engineKind) ? `${elo}|${temperature}|${topP}` : "";
  const key = `${fen}|${depth}|${multipv}|${engineKind}|${maia3Key}`;
  if (!stochastic && hintCache.has(key)) return hintCache.get(key);

  const result = await search(fen, depth, multipv, client, seq, elo, temperature, topP, state);
  if (state.aborted) return { cancelled: true };
  if (result?.busy) return { error: "server busy", busy: true };
  if (!result) return { cancelled: true };

  const payload = {
    fen,
    turn,
    depth,
    engine: engineKind,
    ...(isMaia3(engineKind) ? { elo, temperature, topP } : {}),
    ...(stochastic ? { stochastic: true } : {}),
    ...formatHint(fen, turn, result, multipv, isMaia3(engineKind)),
  };

  if (!stochastic) {
    hintCache.set(key, payload);
    if (hintCache.size > HINT_CACHE_LIMIT) {
      hintCache.delete(hintCache.keys().next().value);
    }
  }
  return payload;
}

/* Static files */

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

const ALLOWED_ORIGINS = new Set([
  "https://lichess.org",
  "https://www.chess.com",
  "https://chess.com",
]);
const STATIC_FILES = new Set([
  "/index.html", "/kibitz.webmanifest", "/app.js", "/pwa.js", "/engine.js", "/hint.js", "/study.js", "/coach.js", "/styles.css",
]);
const STATIC_PREFIXES = [
  "/assets/",
  "/training/",
  "/extension/",
  "/node_modules/chess.js/",
  "/node_modules/cm-chessboard/",
  "/node_modules/stockfish/",
];

function originAllowed(origin) {
  if (!origin) return true;
  return (
    ALLOWED_ORIGINS.has(origin) ||
    origin.startsWith("chrome-extension://") ||
    origin.startsWith("moz-extension://")
  );
}

function staticAllowed(file) {
  return STATIC_FILES.has(file) || STATIC_PREFIXES.some((prefix) => file.startsWith(prefix));
}

function clientHeader(req) {
  return Boolean(String(req.headers["x-kibitz-client"] || "").trim());
}

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  } catch {
    res.writeHead(400, { "content-type": "text/plain" }).end("bad request");
    return;
  }

  if (url.pathname.startsWith("/api/")) {
    if (!originAllowed(req.headers.origin)) {
      res.writeHead(403, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "origin not allowed" }));
      return;
    }
    if (req.headers.origin) {
      res.setHeader("access-control-allow-origin", req.headers.origin);
      res.setHeader("vary", "Origin");
      res.setHeader("access-control-allow-private-network", "true");
    }
    res.setHeader(
      "access-control-allow-headers",
      "content-type, cache-control, pragma, x-kibitz-client, x-kibitz-seq"
    );
    res.setHeader("access-control-allow-methods", "GET, OPTIONS");
    res.setHeader("access-control-max-age", "600");
  }

  if (req.method === "OPTIONS") {
    if (url.pathname.startsWith("/api/")) {
      res.writeHead(204).end();
    } else {
      res.writeHead(204).end();
    }
    return;
  }

  if (url.pathname === "/api/health") {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(
      JSON.stringify({
        service: "kibitz",
        version,
        ok: true,
        engine: engineKind,
        label: engineLabel(engineKind),
        family: isMaia3(engineKind) ? "maia3" : isMaia(engineKind) ? "maia" : "stockfish",
        ready: servingReady(),
        searching: Boolean(engineSearch),
        searchMs: engineSearch ? Math.round(performance.now() - engineSearch.startedAt) : null,
        searchTimedOut,
        queued: engineQueue.length,
      })
    );
    return;
  }

  if (url.pathname === "/api/engines") {
    const engines = [
      { id: "lite", label: "Stockfish Lite", family: "stockfish", available: engineAvailable("lite") },
      { id: "full", label: "Stockfish Full", family: "stockfish", available: engineAvailable("full") },
      ...MAIA_RATINGS.map((rating) => ({
        id: `maia-${rating}`,
        label: `Maia ${rating}`,
        family: "maia",
        available: engineAvailable(`maia-${rating}`),
      })),
      ...Object.keys(MAIA3_MODELS).map((id) => ({
        id,
        label: engineLabel(id),
        family: "maia3",
        available: engineAvailable(id),
      })),
    ];
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify({ current: engineKind, engines }));
    return;
  }

  if (url.pathname === "/api/engine") {
    if (!clientHeader(req)) {
      res.writeHead(403, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "client header required" }));
      return;
    }
    const name = url.searchParams.get("name");
    const valid = Boolean(name) && isEngine(name);
    const available = valid ? engineAvailable(name) : false;
    if (valid && available) switchEngine(name);
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(
      JSON.stringify({
        engine: engineKind,
        label: engineLabel(engineKind),
        ready: servingReady(),
        requested: name,
        available,
        switched: !valid || !available ? false : engineKind === name,
      })
    );
    return;
  }

  if (url.pathname === "/api/hint") {
    // Even cache hits must reach acceptSequence and use the currently selected engine.
    res.setHeader("cache-control", "no-store");
    if (!clientHeader(req)) {
      res.writeHead(403, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "client header required" }));
      return;
    }
    const state = { aborted: false, entry: null };
    res.once("close", () => {
      if (res.writableEnded) return;
      state.aborted = true;
      if (state.entry) cancelSearch(state.entry);
    });
    try {
      const payload = await buildHint(url, req.headers, state);
      if (state.aborted) return;
      const status = payload.busy ? 503 : payload.error ? 400 : 200;
      res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(payload));
    } catch (error) {
      if (state.aborted) return;
      console.error("hint failed", error);
      res.writeHead(500, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "engine error" }));
    }
    return;
  }

  let file;
  try {
    file = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400, { "content-type": "text/plain" }).end("bad request");
    return;
  }
  if (file === "/") file = "/index.html";
  if (file.endsWith("/")) file += "index.html";
  const normalized = path.posix.normalize(file);
  const full = path.join(root, normalized);

  if (file.includes("\\") || !full.startsWith(root + path.sep) || !staticAllowed(normalized)) {
    res.writeHead(404, { "content-type": "text/plain" }).end("not found");
    return;
  }

  try {
    const body = await readFile(full);
    res.writeHead(200, {
      "content-type": types[path.extname(full)] || "application/octet-stream",
      "cache-control": "no-cache",
    });
    res.end(body);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" }).end("not found");
  }
});

function stopEngine() {
  const proc = engineProcess;
  engineProcess = null;
  clearTimeout(readyTimer);
  clearTimeout(warmupTimer);
  clearTimeout(restartTimer);
  try {
    proc?.kill("SIGKILL");
  } catch {
    // already gone
  }
}

server.on("error", (error) => {
  console.error("server error:", error?.message || error);
  stopEngine();
  process.exit(1);
});

server.listen(port, "127.0.0.1", () => {
  const boundPort = server.address().port;
  ALLOWED_ORIGINS.add(`http://localhost:${boundPort}`);
  ALLOWED_ORIGINS.add(`http://127.0.0.1:${boundPort}`);
  console.log(`Kibitz on http://localhost:${boundPort}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stopEngine();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  });
}

process.on("uncaughtException", (error) => {
  console.error("uncaught exception:", error);
  stopEngine();
  process.exit(1);
});

process.on("unhandledRejection", (error) => {
  console.error("unhandled rejection:", error);
});
