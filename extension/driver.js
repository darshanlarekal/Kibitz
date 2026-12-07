// Extension driver: watches the board and asks the local Kibitz server for hints.
// Concatenated after overlay.js into content.js by scripts/build-extension.mjs.
(() => {
  const API = "http://localhost:4173/api/hint";
  const CLIENT = crypto.randomUUID();
  const QUICK_DEPTH = 8;

  let lastKey = "";
  let timer = null;
  let retryTimer = null;
  let errorTimer = null;
  let seq = 0;
  let requestSeq = 0;
  let warnedOffline = false;
  let lastBoardSignature = "";
  let lastDrawn = null;

  // Debug breadcrumb readable from the page DOM, so the running content
  // script can be inspected without the extension devtools.
  function status(value) {
    document.querySelector("svg.kibitz-overlay")?.setAttribute("data-kibitz-status", value);
  }

  function turnOf(position) {
    if (position.fen) return position.fen.split(" ")[1];
    return position.moves.length % 2 === 0 ? "w" : "b";
  }

  // On a live game the running clock is the authoritative side to move.
  // Last-move squares can be ambiguous during castling or animations.
  function turnFromClock() {
    const running = document.querySelector(".rclock.running");
    if (!running) return null;
    if (running.classList.contains("rclock-white")) return "w";
    if (running.classList.contains("rclock-black")) return "b";
    return null;
  }

  // Lichess mutates the page constantly (clocks, chat, ratings), so only
  // board-related changes are worth reacting to.
  function boardMutation(record) {
    const target = record.target;
    const element = target.nodeType === 1 ? target : target.parentElement;
    if (element?.closest?.(".kibitz-overlay, .kibitz-toggle, .kibitz-panel")) return false;
    if (element?.closest?.("cg-board, .cg-wrap")) return true;
    if (element === document.body || element?.id === "main-wrap") return true;
    for (const node of record.addedNodes || []) {
      if (node.nodeType === 1 && (node.matches?.("cg-board, .cg-wrap") || node.querySelector?.("cg-board"))) return true;
    }
    return false;
  }

  // Cheap fingerprint of what the board shows. Used as a polling fallback so
  // a missed mutation cannot leave the arrows stuck on an old position.
  function boardSignature() {
    const board = document.querySelector("cg-board");
    if (!board) return "";
    const pieces = [...board.querySelectorAll("piece")]
      .map((piece) => `${piece.className}|${piece.getAttribute("style") || ""}`)
      .join(";");
    const last = [...board.querySelectorAll("square.last-move")]
      .map((square) => square.getAttribute("style") || "")
      .join(";");
    return `${pieces}#${last}`;
  }

  function requestHint(position, depth, multipv, engine, elo, temperature, topP) {
    const params = new URLSearchParams();
    if (position.fen) params.set("fen", position.fen);
    else params.set("moves", position.moves.join(","));
    params.set("depth", String(depth));
    params.set("multipv", String(multipv));
    params.set("engine", engine);
    params.set("elo", String(elo));
    params.set("temperature", String(temperature));
    params.set("topP", String(topP));
    return fetch(`${API}?${params}`, {
      headers: {
        "x-kibitz-client": CLIENT,
        "x-kibitz-seq": String(++requestSeq),
      },
      signal: AbortSignal.timeout(15000),
    }).then(async (response) => {
      if (!response.ok) {
        let payload = null;
        try {
          payload = await response.json();
        } catch {
          // non-JSON error body
        }
        const error = new Error(payload?.error || `hint ${response.status}`);
        error.status = response.status;
        error.invalid = response.status === 400 && payload?.error === "invalid position";
        throw error;
      }
      return response.json();
    });
  }

  function resolveQuery() {
    const overlay = globalThis.__kibitzOverlay;
    if (!overlay) return null;
    const position = overlay.position();
    if (!position) return null;
    const query = position.fen ? { fen: position.fen } : { moves: position.moves };
    const clockTurn = turnFromClock();
    if (clockTurn && query.fen) {
      const parts = query.fen.split(" ");
      if (parts[1] !== clockTurn) {
        parts[1] = clockTurn;
        parts[3] = "-"; // the en passant square belonged to the other turn
        query.fen = parts.join(" ");
      }
    }
    return { position, query, turn: clockTurn || turnOf(query) };
  }

  function currentFen() {
    return resolveQuery()?.query?.fen || null;
  }

  async function tick() {
    const overlay = globalThis.__kibitzOverlay;
    if (!overlay) return status("no-overlay");
    if (document.hidden) return status("hidden");

    const config = overlay.config;
    const resolved = resolveQuery();
    if (!resolved) {
      overlay.clear();
      lastDrawn = null;
      lastKey = "";
      // The board can exist while the position is briefly unreadable (page
      // still rendering, piece animation). Keep checking instead of waiting
      // for the next move.
      if (document.querySelector("cg-board")) retry();
      return status("no-position");
    }
    const { position, query, turn } = resolved;

    // Mid-drag or mid-animation: the board was not settled, check again soon.
    if (position.transient) retry();

    const clockTurn = turnFromClock();
    const engine = typeof config.engine === "string" && config.engine ? config.engine : "lite";
    const elo = Number(config.maia3Elo) || 1500;
    const temperature = Number(config.maia3Temp) || 0;
    const topP = Number(config.maia3TopP) || 1;
    document
      .querySelector("svg.kibitz-overlay")
      ?.setAttribute("data-kibitz-turn", `${turn}:${clockTurn ? "clock" : "board"}`);
    const key = JSON.stringify([
      query,
      turn,
      config.multiPv,
      config.depth,
      config.showOpponent,
      config.myColor,
      engine,
      elo,
      temperature,
      topP,
    ]);
    if (key === lastKey) {
      // A repaint (page re-render, drag cleanup) can empty our svg without a
      // position change. Put the last hint back instead of going silent.
      if (lastDrawn && overlay.isEmpty?.()) overlay.draw(lastDrawn);
      return;
    }
    lastKey = key;

    if (!overlay.myTurn(turn)) {
      overlay.clear();
      lastDrawn = null;
      return status("opponent-turn");
    }

    const id = ++seq;
    const quickDepth = Math.max(6, Math.min(QUICK_DEPTH, config.depth - 2));
    status("requesting");
    try {
      const quick = await requestHint(query, quickDepth, config.multiPv, engine, elo, temperature, topP);
      if (id !== seq) return;
      if (quick.cancelled) {
        lastKey = "";
        retry();
        return status("cancelled");
      }
      warnedOffline = false;
      lastDrawn = quick;
      overlay.draw(quick);
      status(`drawn-quick:${quick.lines?.length ?? 1}`);
    } catch (error) {
      if (id !== seq) return;
      if (error.invalid) {
        // A half-updated board can briefly describe an impossible position.
        // Wait for it to settle instead of showing a scary error chip.
        status("invalid-position");
        lastKey = "";
        clearTimeout(errorTimer);
        errorTimer = setTimeout(tick, 600);
        return;
      }
      overlay.clear();
      lastDrawn = null;
      overlay.draw({ error: true, message: error.status ? "coach error" : "localhost blocked" });
      status(`fetch-failed:${String(error?.name || error).slice(0, 40)}`);
      if (!warnedOffline) {
        warnedOffline = true;
        console.warn("Kibitz: hint server unreachable. Is `npm start` running on localhost:4173, and is localhost access allowed for lichess.org?");
      }
      clearTimeout(errorTimer);
      errorTimer = setTimeout(() => {
        lastKey = "";
        tick();
      }, 2000);
      return;
    }

    if (quickDepth < config.depth) {
      try {
        const full = await requestHint(query, config.depth, config.multiPv, engine, elo, temperature, topP);
        if (id !== seq) return;
        if (full.cancelled) return status("deep-cancelled");
        lastDrawn = full;
        overlay.draw(full);
        status(`drawn:${full.lines?.length ?? 1}`);
      } catch (error) {
        // keep the quick arrows rather than clearing them
        status(`deep-failed:${String(error?.name || error).slice(0, 40)}`);
      }
    }
  }

  function schedule() {
    clearTimeout(timer);
    clearTimeout(retryTimer);
    timer = setTimeout(tick, 150);
  }

  function retry() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(tick, 300);
  }

  new MutationObserver((records) => {
    if (records.some(boardMutation)) schedule();
  }).observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["style", "class"],
  });

  // Polling fallback: if the board changed but no mutation was delivered
  // (or the filter missed one), the arrows still refresh within a second.
  setInterval(() => {
    if (document.hidden) return;
    const overlay = globalThis.__kibitzOverlay;
    if (!overlay) return;
    if (lastDrawn && overlay.isEmpty?.()) {
      // Let tick decide: it repaints only if the shown position still
      // matches, otherwise it fetches the new one. Never paint old arrows
      // over a board the user has navigated to.
      schedule();
    }
    const signature = boardSignature();
    if (!signature || signature === lastBoardSignature) return;
    lastBoardSignature = signature;
    schedule();
  }, 800);

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) schedule();
  });

  if (globalThis.chrome?.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg?.type === "kibitz:getFen") sendResponse({ fen: currentFen() });
    });
  }

  globalThis.__kibitzDriver = {
    tick,
    currentFen,
    refresh: () => {
      lastKey = "";
      schedule();
    },
  };

  schedule();
})();
