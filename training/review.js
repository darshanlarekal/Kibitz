import { Chess } from "chess.js";
import { playableFen } from "../hint.js";
import { boardResult, PGN_RESULTS, Study } from "../study.js";

const MAX_PGN_CHARS = 200_000;
const MAX_PLIES = 2000;
const WINNING_CHANCE = 70;
const UCI_PATTERN = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const STANDARD_VARIANTS = new Set(["standard", "chess", "standard chess", "from position", "normal"]);

function pgnError(message) {
  return new Error(message);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function parseStandardFen(value) {
  if (typeof value !== "string") throw pgnError("Invalid starting FEN");
  const fen = value.trim();
  const fields = fen.split(/\s+/);
  if (fields.length !== 6) throw pgnError("Invalid starting FEN: expected six fields");
  const [, , castling, , halfmove, fullmove] = fields;
  if (castling !== "-" && !/^K?Q?k?q?$/.test(castling)) throw pgnError("Invalid starting FEN: castling rights");
  if (![halfmove, fullmove].every(value => /^[0-9]+$/.test(value) && Number.isSafeInteger(Number(value)))) {
    throw pgnError("Invalid starting FEN: move counters");
  }
  try {
    if (!playableFen(fen)) throw new Error();
    return new Chess(fen);
  } catch {
    throw pgnError("Invalid starting FEN");
  }
}

function readHeaders(text) {
  const headers = new Map();
  let position = 0;
  while (position < text.length) {
    let start = position;
    while (start < text.length && /\s/.test(text[start])) start++;
    if (text[start] !== "[") return { headers, movetext: text.slice(start) };
    let end = text.indexOf("\n", start);
    if (end === -1) end = text.length;
    const line = text.slice(start, end).replace(/\r$/, "").trimEnd();
    const match = /^\[([A-Za-z0-9_]+)\s+"((?:\\.|[^"\\])*)"\]$/.exec(line);
    if (!match) throw pgnError("Malformed PGN tag pair");
    const key = match[1];
    const lower = key.toLowerCase();
    if (headers.has(lower)) throw pgnError(`Duplicate PGN header ${key}; multiple games are not supported`);
    const value = match[2].replace(/\\(["\\])/g, "$1");
    headers.set(lower, { key, value });
    position = end + 1;
  }
  return { headers, movetext: "" };
}

function isTokenBoundary(text, index) {
  if (index >= text.length) return true;
  const char = text[index];
  return /\s/.test(char) || char === "{" || char === ";" || char === "[" || char === "]" ||
    char === "(" || char === ")";
}

function tokenizeMovetext(text) {
  const tokens = [];
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (/\s/.test(char)) {
      index++;
      continue;
    }
    if (char === "{") {
      const end = text.indexOf("}", index + 1);
      if (end === -1) throw pgnError("Unclosed PGN comment");
      index = end + 1;
      continue;
    }
    if (char === ";") {
      while (index < text.length && text[index] !== "\n") index++;
      continue;
    }
    if (char === "(" || char === ")") {
      throw pgnError("Variations are not supported; provide a single PGN main line");
    }
    if (char === "[" || char === "]") {
      throw pgnError("Multiple PGN games or trailing tag pairs are not supported");
    }
    if (char === "}") throw pgnError("Unmatched comment brace");
    if (char === "$") {
      let end = index + 1;
      while (end < text.length && text[end] >= "0" && text[end] <= "9") end++;
      if (end === index + 1) throw pgnError("Invalid numeric annotation glyph");
      index = end;
      continue;
    }
    let result = null;
    for (const token of PGN_RESULTS) {
      if (text.startsWith(token, index) && isTokenBoundary(text, index + token.length)) {
        result = token;
        break;
      }
    }
    if (result) {
      tokens.push({ type: "result", value: result });
      index += result.length;
      continue;
    }
    if (char >= "0" && char <= "9" && !text.startsWith("0-0", index)) {
      let end = index;
      while (end < text.length && text[end] >= "0" && text[end] <= "9") end++;
      if (text[end] !== ".") throw pgnError("Unexpected number in PGN movetext");
      const number = Number(text.slice(index, end));
      let dots = 0;
      while (text[end] === ".") {
        dots++;
        end++;
      }
      if (!Number.isSafeInteger(number) || number < 1) throw pgnError("Invalid move number");
      if (dots !== 1 && dots !== 3) throw pgnError("Invalid move number");
      tokens.push({ type: "number", number, dots });
      index = end;
      continue;
    }
    let end = index;
    while (end < text.length && !/[\s{}();\[\]$]/.test(text[end])) end++;
    if (end === index) throw pgnError(`Unexpected character in PGN movetext: ${text[index]}`);
    let san = text.slice(index, end);
    while (san.endsWith("!") || san.endsWith("?")) san = san.slice(0, -1);
    if (san.startsWith("0-0")) {
      if (!/^0-0(?:-0)?[+#]?$/.test(san)) throw pgnError("Invalid castling notation");
      san = san.replaceAll("0", "O");
    }
    if (san) tokens.push({ type: "san", value: san });
    index = end;
  }
  return tokens;
}

export function parsePgn(text) {
  if (typeof text !== "string") throw pgnError("PGN text must be a string");
  if (text.length > MAX_PGN_CHARS) throw pgnError("PGN is too large");
  const normalized = text.trim().replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  if (!normalized.trim()) throw pgnError("PGN is empty");
  if (normalized.includes("\u0000")) throw pgnError("PGN contains invalid characters");

  const { headers, movetext } = readHeaders(normalized);

  const variantHeader = headers.get("variant");
  if (variantHeader) {
    const variant = variantHeader.value.trim().toLowerCase();
    if (!STANDARD_VARIANTS.has(variant)) throw pgnError(`Unsupported PGN variant: ${variantHeader.value}`);
    if (variant === "from position" && !headers.get("fen")) {
      throw pgnError('Variant "From Position" requires a FEN tag');
    }
  }
  const setUp = headers.get("setup")?.value;
  const fenHeader = headers.get("fen")?.value;
  if (setUp !== undefined) {
    if (setUp !== "1" && setUp !== "0") throw pgnError('Invalid SetUp tag; expected "1" or "0"');
    if (setUp === "1" && fenHeader === undefined) throw pgnError('SetUp "1" requires a FEN tag');
    if (setUp === "0" && fenHeader !== undefined) throw pgnError('FEN tag conflicts with SetUp "0"');
  }

  const chess = fenHeader !== undefined ? parseStandardFen(fenHeader) : new Chess();
  const study = new Study(chess);
  const tokens = tokenizeMovetext(movetext);
  const sanCount = tokens.reduce((count, token) => count + (token.type === "san" ? 1 : 0), 0);
  if (sanCount === 0) throw pgnError("PGN contains no moves");
  if (sanCount > MAX_PLIES) throw pgnError("PGN is too large");

  const headerResult = headers.get("result")?.value;
  if (headerResult !== undefined && !PGN_RESULTS.includes(headerResult)) throw pgnError("Invalid PGN Result tag");
  let pendingNumber = null;
  let marker;
  let moves = 0;
  for (const token of tokens) {
    if (marker) throw pgnError("Unexpected trailing content after game result");
    if (token.type === "result") {
      if (headerResult && headerResult !== token.value) throw pgnError("Result tag disagrees with the game result");
      marker = token.value;
      continue;
    }
    if (token.type === "number") {
      if (pendingNumber) throw pgnError("Ambiguous move numbering");
      const expectedColor = token.dots === 1 ? "w" : "b";
      if (token.number !== study.chess.moveNumber()) {
        throw pgnError(`Move number mismatch: expected ${study.chess.moveNumber()}`);
      }
      if (study.chess.turn() !== expectedColor) {
        throw pgnError("Move number does not match the side to move");
      }
      pendingNumber = token;
      continue;
    }
    if (study.chess.isGameOver()) throw pgnError("Move after game over");
    const san = token.value;
    if (san === "--") throw pgnError("Null moves are not supported");
    try {
      study.play(san, { strict: true });
    } catch {
      throw pgnError(`Invalid or ambiguous PGN move at ply ${moves + 1}: ${san}`);
    }
    if (study.current.san === "--") throw pgnError("Null moves are not supported");
    moves++;
    pendingNumber = null;
  }
  if (pendingNumber) throw pgnError("Trailing move number without a move");
  if (!moves) throw pgnError("PGN contains no moves");
  const result = marker ?? headerResult;
  if (result && result !== "*") {
    const terminal = boardResult(chess);
    if (terminal && terminal !== result) throw pgnError("Game result disagrees with the final position");
    if (!terminal) study.current.result = result;
  }
  return study;
}

function allowedMove(chess, uci) {
  if (typeof uci !== "string" || !UCI_PATTERN.test(uci)) return null;
  try {
    return chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });
  } catch {
    return null;
  }
}

function lineToSan(fen, ucis) {
  const chess = new Chess(fen);
  const line = [];
  for (const uci of ucis) {
    if (chess.isGameOver()) break;
    const move = allowedMove(chess, uci);
    if (!move) break;
    line.push(move.san);
  }
  return line;
}

function normalizeAnalysis(raw, fen) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Engine analysis must be an object");
  }
  const hasMate = raw.whiteMate !== undefined && raw.whiteMate !== null;
  const hasCp = raw.whiteCp !== undefined && raw.whiteCp !== null;
  if (hasMate && (!isFiniteNumber(raw.whiteMate) || raw.whiteMate === 0)) {
    throw new Error("Engine analysis has an invalid whiteMate");
  }
  if (hasCp && !isFiniteNumber(raw.whiteCp)) throw new Error("Engine analysis has an invalid whiteCp");
  if (!hasMate && !hasCp) throw new Error("Engine analysis must include whiteCp or whiteMate");
  if (typeof raw.bestUci !== "string" || !UCI_PATTERN.test(raw.bestUci)) {
    throw new Error("Engine analysis has an invalid bestUci");
  }
  if (raw.pv !== undefined && (!Array.isArray(raw.pv) || raw.pv.some((uci) => typeof uci !== "string"))) {
    throw new Error("Engine analysis has an invalid pv");
  }
  const probe = new Chess(fen);
  const best = allowedMove(probe, raw.bestUci);
  if (!best) throw new Error(`Engine analysis has an illegal bestUci: ${raw.bestUci}`);
  const bestSan = best.san;
  let pv = lineToSan(fen, Array.isArray(raw.pv) ? raw.pv : []);
  if (pv[0] !== bestSan) pv = [bestSan];
  return { ...raw, bestSan, pv };
}

// White winning chance: mate and terminal results saturate to 0/100, while
// centipawn scores use the same logistic curve as app.js.
export function whiteChance(entry) {
  if (entry.whiteResult !== undefined) return 50 + 50 * entry.whiteResult;
  if (entry.whiteMate !== undefined) return entry.whiteMate > 0 ? 100 : 0;
  return 100 / (1 + Math.exp(-0.00368 * entry.whiteCp));
}

function isMateLike(entry) {
  if (isFiniteNumber(entry.whiteMate) && entry.whiteMate !== 0) return true;
  return isFiniteNumber(entry.whiteResult) && entry.whiteResult !== 0;
}

function ownMate(entry, color) {
  if (isFiniteNumber(entry.whiteMate) && entry.whiteMate !== 0) {
    const winner = entry.whiteMate > 0 ? "w" : "b";
    return winner === color ? Math.abs(entry.whiteMate) : null;
  }
  if (isFiniteNumber(entry.whiteResult) && entry.whiteResult !== 0) {
    const winner = entry.whiteResult > 0 ? "w" : "b";
    return winner === color ? 0 : null;
  }
  return null;
}

function abortError(signal) {
  const reason = signal?.reason;
  if (reason && reason.name === "AbortError") return reason;
  const error = new Error("Review aborted");
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError(signal);
}

async function waitForAnalysis(analyze, fen, depth, signal) {
  throwIfAborted(signal);
  let pending;
  try {
    pending = analyze(fen, depth);
  } catch (error) {
    if (signal?.aborted) throw abortError(signal);
    throw error;
  }
  let raw;
  if (!signal) {
    raw = await pending;
  } else {
    throwIfAborted(signal);
    if (typeof signal.addEventListener !== "function") {
      raw = await pending;
    } else {
      raw = await new Promise((resolve, reject) => {
        const onAbort = () => {
          cleanup();
          reject(abortError(signal));
        };
        const cleanup = () => signal.removeEventListener("abort", onAbort);
        signal.addEventListener("abort", onAbort, { once: true });
        Promise.resolve(pending).then(
          (value) => {
            cleanup();
            resolve(value);
          },
          (error) => {
            cleanup();
            reject(error);
          },
        );
      });
    }
  }
  throwIfAborted(signal);
  return normalizeAnalysis(raw, fen);
}

export async function reviewGame(study, options = {}) {
  if (!study || !Array.isArray(study.log) || !study.chess || typeof study.chess.fen !== "function") {
    throw new TypeError("Expected a Study instance");
  }
  const { depth, analyze, signal, onProgress } = options;
  if (!Number.isInteger(depth) || depth < 1) throw new TypeError("depth must be a positive integer");
  if (typeof analyze !== "function") throw new TypeError("analyze must be a function");
  if (onProgress !== undefined && typeof onProgress !== "function") {
    throw new TypeError("onProgress must be a function");
  }
  throwIfAborted(signal);

  const entries = study.log.map(entry => ({ ...entry }));
  const startSource = entries.length ? entries[0]?.before : study.chess.fen();
  if (typeof startSource !== "string") throw new Error("Study has no valid starting position");
  let board;
  try {
    board = new Chess(startSource);
  } catch {
    throw new Error("Study has an invalid starting position");
  }
  const startFen = board.fen();
  const grader = new Study(board);
  grader.log = entries;
  const sides = {
    w: { moves: 0, accuracy: null, mistakes: 0, blunders: 0, inaccuracies: 0, missed: 0 },
    b: { moves: 0, accuracy: null, mistakes: 0, blunders: 0, inaccuracies: 0, missed: 0 },
  };
  const items = [];
  const sums = { w: 0, b: 0 };
  const totalMoves = entries.length;
  if (!totalMoves) return { depth, startFen, items, sides };

  const runAnalysis = (fen) => waitForAnalysis(analyze, fen, depth, signal);
  let before = await runAnalysis(startFen);

  for (let index = 0; index < entries.length; index++) {
    throwIfAborted(signal);
    const entry = entries[index];
    if (!entry || typeof entry !== "object") throw new Error(`Study entry ${index + 1} is invalid`);
    if (typeof entry.san !== "string" || !entry.san) {
      throw new Error(`Study entry ${index + 1} is missing a move`);
    }
    const turn = board.turn();
    if (entry.color !== undefined && entry.color !== turn) {
      throw new Error(`Study move color mismatch at ply ${index + 1}`);
    }
    const bestIsCapture = before.bestSan.includes("x");
    let move;
    try {
      move = board.move(entry.san, { strict: true });
    } catch {
      throw new Error(`Invalid study move at ply ${index + 1}: ${entry.san}`);
    }
    if (!move || move.san === "--" || entry.san === "--") {
      throw new Error(`Study contains a null move at ply ${index + 1}`);
    }
    const color = turn;
    const terminal = board.isGameOver();
    let after;
    let afterEval;
    let playedPv;
    if (terminal) {
      const whiteResult = board.isCheckmate() ? (board.turn() === "w" ? -1 : 1) : 0;
      after = { whiteResult };
      afterEval = whiteChance(after);
      playedPv = [];
    } else {
      after = await runAnalysis(board.fen());
      afterEval = whiteChance(after);
      playedPv = after.pv;
    }

    grader.ply = index + 1;
    grader.gradeCurrent(before, after);
    const record = grader.current;

    const beforeEval = whiteChance(before);
    // Accuracy is the mover's retained winning chance (0..100). Mate lines cap
    // by grading band so a lost or delayed forced mate cannot score near 100.
    const moverBefore = color === "w" ? beforeEval : 100 - beforeEval;
    const moverAfter = color === "w" ? afterEval : 100 - afterEval;
    const chanceLoss = clamp(moverBefore - moverAfter, 0, 100);
    let accuracy = 100 - chanceLoss;
    if (isMateLike(before) || isMateLike(after)) {
      if (record.quality === "good") accuracy = Math.min(accuracy, 95);
      else if (record.quality === "inaccuracy") accuracy = Math.min(accuracy, 80);
      else if (record.quality === "mistake") accuracy = Math.min(accuracy, 50);
      else if (record.quality === "blunder") accuracy = Math.min(accuracy, 25);
    }
    accuracy = clamp(accuracy, 0, 100);

    // Flag unplayed winning captures, dropped wins, and missed or delayed mates.
    const hadMate = ownMate(before, color);
    const hasMate = ownMate(after, color);
    const winningBefore = hadMate !== null || moverBefore >= WINNING_CHANCE;
    const winningAfter = hasMate !== null || moverAfter >= WINNING_CHANCE;
    const missedMate = hadMate !== null && (hasMate === null || hasMate > hadMate);
    const missedWin = winningBefore && !winningAfter;
    const missedCapture = bestIsCapture && winningBefore &&
      ["inaccuracy", "mistake", "blunder"].includes(record.quality);
    const missed = !record.enginePick && (missedMate || missedWin || missedCapture);

    const item = {
      ...record,
      ply: index + 1,
      depth,
      bestSan: before.bestSan,
      bestUci: before.bestUci,
      pv: before.pv,
      playedPv,
      beforeEval,
      afterEval,
      accuracy,
      missed,
    };
    items.push(item);

    const side = sides[color];
    side.moves++;
    if (record.quality === "mistake") side.mistakes++;
    else if (record.quality === "blunder") side.blunders++;
    else if (record.quality === "inaccuracy") side.inaccuracies++;
    if (missed) side.missed++;
    sums[color] += accuracy;

    if (onProgress) {
      throwIfAborted(signal);
      onProgress(index + 1, totalMoves);
      throwIfAborted(signal);
    }
    if (terminal) break;
    before = after;
  }

  for (const color of ["w", "b"]) {
    sides[color].accuracy = sides[color].moves ? sums[color] / sides[color].moves : null;
  }
  return { depth, startFen, items, sides };
}
