// Extension driver: watches the board and asks the local Kibitz server for hints.
// Concatenated after overlay.js into content.js by scripts/build-extension.mjs.
(() => {
  globalThis.__kibitzDriver?.destroy?.();
  const API = "/api/hint";
  const ENGINE_API = "/api/engine";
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
  let lastFen = "";
  let lastFenKey = "";
  let lastEngine = "";
  let engineMissing = "";
  let invalidKey = "";
  let invalidCount = 0;
  let noPositionCount = 0;
  let destroyed = false;

  // Debug breadcrumb readable from the page DOM, so the running content
  // script can be inspected without the extension devtools.
  function status(value) {
    document.querySelector("svg.kibitz-overlay")?.setAttribute("data-kibitz-status", value);
  }

  function turnOf(position) {
    if (position.fen) return position.fen.split(" ")[1];
    return position.moves.length % 2 === 0 ? "w" : "b";
  }

  // Chess.com move lists are more reliable than clocks for the side to move.
  function turnFromClock() {
    return null;
  }

  // Chess.com mutates the page constantly (clocks, chat, ratings), so only
  // board and move-list changes are worth reacting to.
  function boardMutation(record) {
    const target = record.target;
    const element = target.nodeType === 1 ? target : target.parentElement;
    if (element?.closest?.(".kibitz-overlay, .kibitz-toggle, .kibitz-panel")) return false;
    if (element?.closest?.("wc-chess-board, chess-board, .play-controller-moveList, .move-list")) return true;
    if (element === document.body) return true;
    for (const node of record.addedNodes || []) {
      if (
        node.nodeType === 1 &&
        (node.matches?.("wc-chess-board, chess-board, .piece, .highlight, .move-list") ||
          node.querySelector?.("wc-chess-board, .piece, .move-list"))
      ) {
        return true;
      }
    }
    return false;
  }

  // Cheap fingerprint of what the board shows. Used as a polling fallback so
  // a missed mutation cannot leave the arrows stuck on an old position.
  function boardSignature() {
    const board = document.querySelector("wc-chess-board, chess-board");
    if (!board) return "";
    const pieces = [...board.querySelectorAll(".piece")]
      .map((piece) => `${piece.className}|${piece.getAttribute("style") || ""}`)
      .join(";");
    const last = [...board.querySelectorAll(".highlight")]
      .map((square) => square.className || "")
      .join(";");
    return `${pieces}#${last}`;
  }

  function requestHint(position, depth, multipv, engine, elo, temperature, topP) {
    const params = new URLSearchParams();
    if (position.fen) params.set("fen", position.fen);
    else params.set("moves", position.moves.join(","));
    params.set("depth", String(depth));
    params.set("multipv", String(multipv));
    params.set("elo", String(elo));
    params.set("temperature", String(temperature));
    params.set("topP", String(topP));
    const timeout = String(engine).startsWith("maia3") ? 60000 : 30000;
    return globalThis.__kibitzFetch(`${API}?${params}`, {
      client: CLIENT,
      seq: ++requestSeq,
      timeout,
    }).then((response) => {
      if (!response.ok) {
        let payload = null;
        try {
          payload = JSON.parse(response.body);
        } catch {
          // non-JSON error body
        }
        const error = new Error(payload?.error || response.error || `hint ${response.status || "failed"}`);
        error.status = response.status || 0;
        error.invalid = response.status === 400 && payload?.error === "invalid position";
        throw error;
      }
      try {
        return JSON.parse(response.body);
      } catch {
        throw new Error("invalid hint response");
      }
    });
  }

  // Engine choice is global on the local server. Switch it only when the
  // configured engine changes, never on every hint.
  async function syncEngine(engine) {
    if (engine === lastEngine) return engineMissing !== engine;
    lastEngine = engine;
    engineMissing = "";
    try {
      const response = await globalThis.__kibitzFetch(`${ENGINE_API}?name=${encodeURIComponent(engine)}`, {
        client: CLIENT,
        timeout: 5000,
      });
      if (!response.ok) return true;
      const data = JSON.parse(response.body);
      if (!data.available) {
        engineMissing = engine;
        return false;
      }
      return true;
    } catch {
      return true;
    }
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
    const resolved = resolveQuery();
    if (!resolved) return null;
    if (resolved.query.fen) return resolved.query.fen;
    return lastFen && JSON.stringify(resolved.query) === lastFenKey ? lastFen : null;
  }

  function pause(overlay) {
    seq++;
    clearTimeout(timer);
    clearTimeout(retryTimer);
    clearTimeout(errorTimer);
    lastDrawn = null;
    lastKey = "";
    try {
      globalThis.__kibitzAbort?.(CLIENT);
    } catch {
      // background unavailable
    }
    overlay?.clear?.();
    return status("paused");
  }

  async function tick() {
    if (destroyed) return;
    const overlay = globalThis.__kibitzOverlay;
    if (!overlay) return status("no-overlay");
    if (document.hidden) return status("hidden");

    const config = overlay.config;
    if (config.paused) return pause(overlay);
    const resolved = resolveQuery();
    if (!resolved) {
      seq++;
      overlay.clear();
      lastDrawn = null;
      lastKey = "";
      lastFenKey = "";
      noPositionCount++;
      if (noPositionCount > 10) {
        overlay.draw({ error: true, message: "position unsupported" });
        return status("no-position");
      }
      // The board can exist while the position is briefly unreadable (page
      // still rendering, piece animation). Keep checking instead of waiting
      // for the next move.
      if (document.querySelector("wc-chess-board, chess-board")) retry();
      return status("no-position");
    }
    noPositionCount = 0;
    const { position, query, turn } = resolved;

    // Mid-drag or mid-animation: the board was not settled. Do not request a
    // hint for a half-read position, and do not leave old arrows over it.
    if (position.transient) {
      seq++;
      overlay.clear();
      lastDrawn = null;
      lastKey = "";
      retry();
      return status("transient");
    }

    const clockTurn = turnFromClock();
    const engine = typeof config.engine === "string" && config.engine ? config.engine : "lite";
    const elo = Number(config.maia3Elo) || 1500;
    const temperature = Number(config.maia3Temp) || 0;
    const topP = Number(config.maia3TopP) || 1;
    const orientation = Boolean(overlay.orientation?.());
    const lowTime = overlay.lowTime?.(turn) || null;
    const baseDepth = Number(config.depth) || 12;
    const baseMultiPv = Number(config.multiPv) || 3;
    const requestedDepth = lowTime ? Math.min(baseDepth, lowTime.depth) : baseDepth;
    const requestedMultiPv = lowTime ? Math.min(baseMultiPv, lowTime.multiPv) : baseMultiPv;
    overlay.setLowTime?.(lowTime);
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
      orientation,
      lowTime?.mode || "",
    ]);
    if (key === lastKey) {
      // A repaint (page re-render, drag cleanup) can empty our svg without a
      // position change. Put the last hint back instead of going silent.
      if (lastDrawn && overlay.isEmpty?.()) overlay.draw(lastDrawn);
      return;
    }
    lastKey = key;

    // Any new position or setting invalidates an older in-flight request,
    // including the opponent-turn and no-position paths below.
    const id = ++seq;

    // Request the position even on the opponent's turn: the overlay draws
    // the win odds and gates the arrows on its own.
    const myTurn = overlay.myTurn(turn);
    if (!myTurn) {
      overlay.clear();
      lastDrawn = null;
    }

    const engineOk = await syncEngine(engine);
    if (destroyed || id !== seq) return;
    if (!engineOk) {
      overlay.clear();
      lastDrawn = null;
      overlay.draw({ error: true, message: "engine not installed" });
      return status("engine-unavailable");
    }

    const maiaEngine = String(engine).startsWith("maia");
    const quickDepth = lowTime ? requestedDepth : Math.max(6, Math.min(QUICK_DEPTH, baseDepth - 2));
    status("requesting");
    try {
      const quick = await requestHint(query, quickDepth, requestedMultiPv, engine, elo, temperature, topP);
      if (destroyed || id !== seq) return;
      if (quick.cancelled) {
        lastKey = "";
        retry();
        return status("cancelled");
      }
      if (quick.engine && quick.engine !== engine) {
        lastEngine = "";
        lastKey = "";
        retry();
        return status("engine-mismatch");
      }
      if (quick.terminal) {
        warnedOffline = false;
        lastDrawn = quick;
        lastFen = quick.fen || "";
        lastFenKey = JSON.stringify(query);
        overlay.draw(quick);
        overlay.refreshPanel?.();
        return status(`game-over:${quick.terminal}`);
      }
      warnedOffline = false;
      lastDrawn = quick;
      lastFen = quick.fen || lastFen;
      lastFenKey = JSON.stringify(query);
      overlay.draw(quick);
      overlay.refreshPanel?.();
      status(`drawn-quick:${quick.lines?.length ?? 1}`);
    } catch (error) {
      if (destroyed || id !== seq) return;
      if (error.invalid) {
        // A half-updated board can briefly describe an impossible position.
        // Give up after a few tries so a variant or a broken custom position
        // does not hammer the server forever.
        if (key !== invalidKey) {
          invalidKey = key;
          invalidCount = 0;
        }
        invalidCount++;
        if (invalidCount > 3) {
          overlay.clear();
          lastDrawn = null;
          overlay.draw({ error: true, message: "position unsupported" });
          return status("invalid-position");
        }
        status("invalid-position");
        lastKey = "";
        clearTimeout(errorTimer);
        errorTimer = setTimeout(tick, 600);
        return;
      }
      const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
      overlay.clear();
      lastDrawn = null;
      overlay.draw({
        error: true,
        message: error.status ? "coach error" : timedOut ? "engine timed out" : "localhost blocked",
      });
      status(`fetch-failed:${String(error?.name || error).slice(0, 40)}`);
      if (!warnedOffline && !timedOut) {
        warnedOffline = true;
        console.warn("Kibitz: hint server unreachable. Is `npm start` running on localhost:4173, and is localhost access allowed for chess.com?");
      }
      clearTimeout(errorTimer);
      errorTimer = setTimeout(() => {
        lastKey = "";
        tick();
      }, 2000);
      return;
    }

    if (!maiaEngine && quickDepth < requestedDepth) {
      try {
        const full = await requestHint(query, requestedDepth, requestedMultiPv, engine, elo, temperature, topP);
        if (destroyed || id !== seq) return;
        if (full.cancelled) return status("deep-cancelled");
        if (full.engine && full.engine !== engine) {
          lastEngine = "";
          lastKey = "";
          retry();
          return status("engine-mismatch");
        }
        if (full.terminal) {
          lastDrawn = full;
          lastFen = full.fen || lastFen;
          lastFenKey = JSON.stringify(query);
          overlay.draw(full);
          return status(`game-over:${full.terminal}`);
        }
        lastDrawn = full;
        lastFen = full.fen || lastFen;
        lastFenKey = JSON.stringify(query);
        overlay.draw(full);
        overlay.refreshPanel?.();
        status(`drawn:${full.lines?.length ?? 1}`);
      } catch (error) {
        if (destroyed || id !== seq) return;
        // keep the quick arrows rather than clearing them
        status(`deep-failed:${String(error?.name || error).slice(0, 40)}`);
      }
    }
  }

  function schedule() {
    if (globalThis.__kibitzOverlay?.config?.paused) return;
    clearTimeout(timer);
    clearTimeout(retryTimer);
    timer = setTimeout(tick, 150);
  }

  function retry() {
    if (globalThis.__kibitzOverlay?.config?.paused) return;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(tick, 300);
  }

  const observer = new MutationObserver((records) => {
    if (!destroyed && records.some(boardMutation)) schedule();
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["style", "class"],
  });

  // Polling fallback: if the board changed but no mutation was delivered
  // (or the filter missed one), the arrows still refresh within a second.
  const pollTimer = setInterval(() => {
    if (destroyed || document.hidden) return;
    const overlay = globalThis.__kibitzOverlay;
    if (!overlay || overlay.config?.paused) return;
    if (lastDrawn && overlay.isEmpty?.()) {
      // Let tick decide: it repaints only if the shown position still
      // matches, otherwise it fetches the new one. Never paint old arrows
      // over a board the user has navigated to.
      schedule();
    }
    const signature = boardSignature();
    if (signature && signature !== lastBoardSignature) {
      lastBoardSignature = signature;
      // A missed mutation can leave the FEN cache stale. Force a re-read.
      overlay.invalidate?.();
      schedule();
    }
    // Cheap periodic tick: catches a FEN input change, a board flip, or a
    // board mutation the observer did not recognise. The key check keeps it
    // from requesting hints when nothing changed.
    schedule();
  }, 800);

  const onVisibility = () => {
    if (!destroyed && !document.hidden) schedule();
  };
  document.addEventListener("visibilitychange", onVisibility);

  const onPageHide = () => {
    try {
      globalThis.__kibitzAbort?.(CLIENT);
    } catch {
      // background unavailable
    }
  };
  window.addEventListener("pagehide", onPageHide);

  const onMessage = (msg, _sender, sendResponse) => {
    if (msg?.type === "kibitz:getFen") {
      sendResponse({
        fen: currentFen(),
        color: globalThis.__kibitzOverlay?.coachedColor?.() || null,
      });
    }
  };
  if (globalThis.chrome?.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener(onMessage);
  }

  globalThis.__kibitzDriver = {
    tick,
    currentFen,
    refresh: () => {
      if (destroyed) return;
      const overlay = globalThis.__kibitzOverlay;
      if (overlay?.config?.paused) {
        pause(overlay);
        return;
      }
      lastKey = "";
      schedule();
    },
    destroy: () => {
      destroyed = true;
      clearTimeout(timer);
      clearTimeout(retryTimer);
      clearTimeout(errorTimer);
      observer.disconnect();
      clearInterval(pollTimer);
      document.removeEventListener("visibilitychange", onVisibility);
      onPageHide();
      window.removeEventListener("pagehide", onPageHide);
      try {
        chrome.runtime?.onMessage?.removeListener(onMessage);
      } catch {
        // extension context already gone
      }
      delete globalThis.__kibitzDriver;
    },
  };

  schedule();
})();
