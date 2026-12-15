// Site adapters supply board detection and turn evidence; this owns request and display state.
(() => {
  function spokenHint(hint) {
    if (hint.terminal) return hint.terminal;
    const move = hint.best || hint.lines?.[0];
    if (!move?.uci) return "";
    const best = `Best ${move.san || move.uci}.`;
    const { whitePovMate: mate, whitePovCp: cp } = hint.eval || {};
    if (Number.isFinite(mate)) return `${best} ${mate > 0 ? "White" : "Black"} mates in ${Math.abs(mate)}.`;
    if (!Number.isFinite(cp)) return best;
    const pawns = (Math.abs(cp) / 100).toFixed(1);
    return pawns === "0.0" ? `${best} Even.` : `${best} ${cp > 0 ? "White" : "Black"} ahead by ${pawns}.`;
  }

  globalThis.__kibitzStartDriver = ({ boardSelector, boardMutation, boardSignature, turnFromClock }) => {
    globalThis.__kibitzDriver?.destroy?.();
    const CLIENT = crypto.randomUUID();
    let timer;
    let requestSeq = 0;
    let hintState = "waiting";
    let lastRequest = null;
    let generation = 0;
    let pending = false;
    let lastKey = "";
    let lastAppearance = "";
    let lastDrawn = null;
    let lastPositionKey = "";
    let lastBoardSignature = "";
    let lastEngine = "";
    let lastEngineOffline = false;
    let engineRetryAt = 0;
    let invalidKey = "";
    let invalidCount = 0;
    let noPositionCount = 0;
    let destroyed = false;
    let copyLineButton;
    let feedbackTimer;
    let lineReady = false;
    let transient = false;

    // The relay cancels the previous request for the same client. Never share
    // a client between a health read and the hint search it describes.
    const healthClient = `${CLIENT}-health`;
    let healthWatch = null;
    let healthTimer;
    let healthPending = false;

    function visibleStatus() {
      if (destroyed || document.hidden) return null;
      const panel = document.querySelector(".kibitz-panel");
      if (!panel || panel.hidden || panel.closest(".kibitz-ui-hidden")) return null;
      return panel.querySelector("#kibitz-engine-status");
    }

    function showStatus(row, state, text) {
      if (row.textContent !== text) row.textContent = text;
      if (row.dataset.kibitzEngineState !== state) row.dataset.kibitzEngineState = state;
    }

    function showHealth({ row, engine }, health) {
      if (health?.service !== "kibitz" || typeof health.label !== "string" ||
          typeof health.engine !== "string" || typeof health.ready !== "boolean" ||
          typeof health.searching !== "boolean" || !Number.isSafeInteger(health.queued) || health.queued < 0) {
        return showStatus(row, "offline", "Server offline");
      }
      const queue = ` · queue ${health.queued}`;
      if (health.engine !== engine) {
        // A paused board can select an engine without switching the server.
        showStatus(
          row,
          "inactive",
          health.builtin === true ? "Server offline · built-in Lite only" : `Selected engine inactive${queue}`
        );
      } else if (!health.ready) {
        showStatus(row, "loading", `Loading ${health.label}…${queue}`);
      } else if (health.searching) {
        showStatus(row, "searching", `${health.label} searching${queue}`);
      } else {
        showStatus(row, "ready", `${health.label} ready${queue}`);
      }
    }

    async function pollHealth() {
      const watch = healthWatch;
      if (!watch || watch.row !== visibleStatus()) return syncStatus();
      healthPending = true;
      let health;
      try {
        const response = await globalThis.__kibitzFetch("/api/health", { client: healthClient, timeout: 2500 });
        if (response.ok) health = JSON.parse(response.body);
      } catch {
        // An unreachable server or non-JSON reply must replace the previous queue.
      }
      healthPending = false;
      if (!healthWatch) return;
      // Reopening or switching while a read was in flight needs one fresh read.
      if (watch !== healthWatch) return pollHealth();
      if (watch.row !== visibleStatus()) return syncStatus();
      showHealth(watch, health);
      healthTimer = setTimeout(pollHealth, 2000);
    }

    function stopStatus() {
      if (!healthWatch) return;
      healthWatch = null;
      clearTimeout(healthTimer);
      if (healthPending) globalThis.__kibitzAbort(healthClient);
    }

    function syncStatus() {
      const row = visibleStatus();
      if (!row) return stopStatus();
      const engine = globalThis.__kibitzOverlay.config.engine || "lite";
      if (healthWatch?.row === row && healthWatch.engine === engine) return;
      stopStatus();
      healthWatch = { row, engine };
      showStatus(row, "checking", "Checking server…");
      if (!healthPending) void pollHealth();
    }

    function status(value, canCopy = false) {
      hintState = value.split(":", 1)[0];
      document.querySelector("svg.kibitz-overlay")?.setAttribute("data-kibitz-status", value);
      transient = value === "transient";
      if (!transient) lineReady = canCopy;
      syncLineAction();
    }

    async function requestHint(query, depth, multipv, engine, elo, temperature, topP) {
      const params = new URLSearchParams({ depth, multipv, elo, temperature, topP });
      if (query.fen) params.set("fen", query.fen);
      if (query.boardFen) params.set("boardFen", query.boardFen);
      if (query.moves?.length) params.set("moves", query.moves.join(","));
      // A superseded response must only update its own snapshot.
      const request = { viaRelay: Boolean(globalThis.chrome?.runtime?.sendMessage), status: null, error: null };
      lastRequest = request;
      const response = await globalThis.__kibitzFetch(`/api/hint?${params}`, {
        client: CLIENT,
        seq: ++requestSeq,
        timeout: engine.startsWith("maia3") ? 60000 : 30000,
      });
      request.status = response.status;
      if (response.ok) return JSON.parse(response.body);

      let payload;
      try {
        payload = JSON.parse(response.body);
      } catch {
        // Network failures have no response body.
      }
      const error = new Error(payload?.error || response.error || `hint ${response.status || "failed"}`);
      error.status = response.status || 0;
      error.invalid = response.status === 400 && payload?.error === "invalid position";
      error.offline = response.error === "offline";
      error.permission = response.error === "permission";
      if (response.error === "timeout") error.name = "TimeoutError";
      throw error;
    }

    async function syncEngine(engine, id) {
      if (engine === lastEngine) return !engineRetryAt;
      try {
        const response = await globalThis.__kibitzFetch(`/api/engine?name=${encodeURIComponent(engine)}`, {
          client: CLIENT,
          timeout: 5000,
        });
        if (response.ok && id === generation) {
          const { available, builtin } = JSON.parse(response.body);
          lastEngine = engine;
          lastEngineOffline = !available && builtin === true;
          engineRetryAt = available ? 0 : performance.now() + 2000;
          return available;
        }
      } catch {
        // A hint from the wrong engine triggers a fresh switch attempt.
      }
      return true;
    }

    function resolveQuery(overlay) {
      const position = overlay?.position();
      if (!position || position.transient || position.unsupported) return position;
      const query = { fen: position.fen, boardFen: position.boardFen, moves: position.moves };
      const clockTurn = !query.fen && turnFromClock?.();
      if (clockTurn && query.boardFen) {
        const parts = query.boardFen.split(" ");
        if (parts[1] !== clockTurn) {
          parts[1] = clockTurn;
          parts[3] = "-";
          query.boardFen = parts.join(" ");
        }
      }
      const fen = query.fen || query.boardFen;
      const turn = clockTurn || (fen ? fen.split(" ")[1] : query.moves.length % 2 ? "b" : "w");
      return { query, turn, clockTurn };
    }

    function currentFen() {
      const query = resolveQuery(globalThis.__kibitzOverlay)?.query;
      if (!query) return null;
      if (lastPositionKey === JSON.stringify(query) && lastDrawn?.fen) return lastDrawn.fen;
      return query.fen || query.boardFen || null;
    }

    function currentLine() {
      const overlay = globalThis.__kibitzOverlay;
      if (destroyed || !lineReady || transient || !lastDrawn?.variation || !overlay || overlay.config.paused) return null;
      if (lastDrawn.engine !== (overlay.config.engine || "lite") || overlay.myTurn?.(lastDrawn.turn) === false) return null;
      // A click can land between a board mutation and the next debounced search.
      const query = resolveQuery(overlay)?.query;
      if (!query || JSON.stringify(query) !== lastPositionKey) return null;
      const score = lastDrawn.eval?.text;
      return score ? `${lastDrawn.variation} (${score})` : lastDrawn.variation;
    }

    async function copyLine() {
      const line = currentLine();
      if (!line) return tick();
      const button = copyLineButton;
      let feedback;
      try {
        await navigator.clipboard.writeText(line);
        feedback = "Copied";
      } catch {
        feedback = "Copy failed";
      }
      if (button !== copyLineButton || line !== currentLine()) return;
      clearTimeout(feedbackTimer);
      button.textContent = feedback;
      feedbackTimer = setTimeout(() => { button.textContent = "Copy line"; }, 1500);
    }

    function syncLineAction(fenButton) {
      if (fenButton) {
        if (copyLineButton?.previousElementSibling === fenButton) return;
        const button = document.createElement("button");
        button.type = "button";
        button.id = "kibitz-copy-line";
        button.className = "kibitz-btn";
        button.textContent = "Copy line";
        button.title = "Copy the first hint and its continuation with the position score";
        button.setAttribute("aria-live", "polite");
        button.addEventListener("click", copyLine);
        fenButton.after(button);
        copyLineButton = button;
      }
      if (!copyLineButton) return;
      const disabled = !currentLine();
      if (copyLineButton.disabled !== disabled) copyLineButton.disabled = disabled;
      if (disabled && copyLineButton.textContent !== "Copy line") {
        clearTimeout(feedbackTimer);
        copyLineButton.textContent = "Copy line";
      }
    }

    let announcedIn = null;

    function announce(text) {
      const region = document.querySelector(".kibitz-announcement");
      if (region && region.textContent !== text) region.textContent = text;
      return region;
    }

    function announceHint(overlay) {
      if (!lastDrawn.terminal && overlay.myTurn?.(lastDrawn.turn) === false) {
        announcedIn = null;
        return announce("");
      }
      // Clock thresholds may change search depth without changing the position.
      if (announcedIn?.isConnected) return;
      announcedIn = announce(spokenHint(lastDrawn));
    }

    function showError(overlay, message) {
      overlay.draw({ error: true, message });
      announce(message);
    }

    function cancelPending() {
      if (!pending) return;
      generation++;
      pending = false;
      lastKey = "";
      globalThis.__kibitzAbort?.(CLIENT);
    }

    function forgetDisplay() {
      announcedIn = null;
      lastDrawn = null;
      lastPositionKey = "";
      lastAppearance = "";
    }

    function pause(overlay) {
      clearTimeout(timer);
      cancelPending();
      lastKey = "";
      forgetDisplay();
      overlay?.clear?.();
      announce("");
      status("paused");
    }

    function schedule(delay = 150) {
      if (destroyed || globalThis.__kibitzOverlay?.config?.paused) return;
      clearTimeout(timer);
      timer = setTimeout(tick, delay);
    }

    async function tick() {
      if (destroyed || document.hidden) return;
      const overlay = globalThis.__kibitzOverlay;
      if (!overlay) return;
      const config = overlay.config;
      if (config.paused) return pause(overlay);
      const resolved = resolveQuery(overlay);
      if (resolved?.transient) {
        // Keep the verified display during a lift, but release the key of any cancelled search.
        cancelPending();
        schedule(300);
        return status("transient");
      }
      if (!resolved?.query) {
        cancelPending();
        forgetDisplay();
        if (resolved?.unsupported || ++noPositionCount > 10) {
          if (lastKey !== "unsupported" || overlay.isEmpty?.()) {
            showError(overlay, "position unsupported");
          }
          lastKey = "unsupported";
          return status("invalid-position");
        }
        overlay.clear();
        announce("");
        lastKey = "";
        if (document.querySelector(boardSelector)) schedule(300);
        return status("no-position");
      }
      noPositionCount = 0;
      const { query, turn, clockTurn } = resolved;
      const engine = typeof config.engine === "string" && config.engine ? config.engine : "lite";
      const elo = Number(config.maia3Elo) || 1500;
      const temperature = Number(config.maia3Temp) || 0;
      const topP = Number(config.maia3TopP) || 1;
      const lowTime = overlay.lowTime?.(turn) || null;
      const baseDepth = Number(config.depth) || 12;
      const baseMultiPv = Number(config.multiPv) || 3;
      const depth = lowTime ? Math.min(baseDepth, lowTime.depth) : baseDepth;
      const multipv = lowTime ? Math.min(baseMultiPv, lowTime.multiPv) : baseMultiPv;
      overlay.setLowTime?.(lowTime);
      document.querySelector("svg.kibitz-overlay")
        ?.setAttribute("data-kibitz-turn", `${turn}:${clockTurn ? "clock" : "board"}`);

      const positionKey = JSON.stringify(query);
      const appearance = JSON.stringify([overlay.orientation?.(), overlay.coachedColor?.(), Boolean(config.showOpponent)]);
      const key = JSON.stringify([positionKey, depth, multipv, engine, elo, temperature, topP]);
      if (lastDrawn && positionKey === lastPositionKey) {
        // Empty arrows are intentional on opponent turns. A remounted panel still needs the odds.
        const lostArrows = !lastDrawn.terminal && overlay.isEmpty?.() && overlay.myTurn?.(lastDrawn.turn) !== false;
        const lostOdds = lastDrawn.eval && document.querySelector(".kibitz-panel .kibitz-odds[hidden]");
        if (appearance !== lastAppearance || lostArrows || lostOdds) {
          overlay.draw(lastDrawn);
          if (!pending && key === lastKey) announceHint(overlay);
        }
      } else if (key !== lastKey && (lastDrawn || lastKey)) {
        forgetDisplay();
        overlay.clear();
        announce("");
      }
      if (transient || appearance !== lastAppearance) {
        transient = false;
        syncLineAction();
      }
      lastAppearance = appearance;
      // Let the first visible tick after installation or restart retry even on
      // an unchanged board. Moves and resampling cannot shorten this cooldown.
      if (engine === lastEngine && engineRetryAt && performance.now() >= engineRetryAt) {
        lastEngine = "";
      } else if (key === lastKey) return;
      lastKey = key;
      lineReady = false;
      syncLineAction();
      const id = ++generation;
      pending = true;
      const stale = () => destroyed || id !== generation;

      try {
        const engineOk = await syncEngine(engine, id);
        if (stale()) return;
        if (!engineOk) {
          forgetDisplay();
          showError(overlay, lastEngineOffline ? "server offline" : "engine not installed");
          return status("engine-unavailable");
        }

        const quickDepth = lowTime ? depth : Math.max(6, Math.min(8, depth - 2));
        const depths = !engine.startsWith("maia") && quickDepth < depth ? [quickDepth, depth] : [quickDepth];
        status("requesting");
        for (const pass of depths) {
          const quick = pass === quickDepth;
          try {
            const hint = await requestHint(query, pass, multipv, engine, elo, temperature, topP);
            if (stale()) return;
            if (hint.cancelled) {
              lastKey = "";
              schedule(300);
              return status("cancelled");
            }
            if (hint.engine && hint.engine !== engine) {
              lastEngine = "";
              lastKey = "";
              schedule(300);
              return status("engine-mismatch");
            }
            lastDrawn = hint;
            lastPositionKey = positionKey;
            overlay.draw(hint);
            overlay.refreshPanel?.();
            if (hint.terminal || pass === depths.at(-1)) announceHint(overlay);
            if (hint.terminal) return status(`game-over:${hint.terminal}`);
            status(`${quick ? "drawn-quick" : "drawn"}:${hint.lines?.length ?? 1}`, true);
          } catch (error) {
            if (stale()) return;
            const timedOut = error.name === "TimeoutError" || error.name === "AbortError";
            lastRequest.error = timedOut ? "timeout" : error.invalid ? "invalid-position"
              : error.status ? "http" : error.name === "SyntaxError" ? "invalid-response" : "connection";
            if (!quick) {
              announceHint(overlay);
              return status(`deep-failed:${error.name}`);
            }
            if (error.invalid) {
              if (key !== invalidKey) {
                invalidKey = key;
                invalidCount = 0;
              }
              if (++invalidCount > 3) {
                forgetDisplay();
                showError(overlay, "position unsupported");
              } else {
                lastKey = "";
                schedule(600);
              }
              return status("invalid-position");
            }
            forgetDisplay();
            const message = error.permission ? "allow local server access"
              : error.offline ? "server offline"
              : timedOut ? "engine timed out"
              : error.status ? "coach error"
              : "server offline";
            showError(overlay, message);
            status(`fetch-failed:${error.name}`);
            lastKey = "";
            schedule(2000);
            return;
          }
        }
      } finally {
        if (!stale()) pending = false;
      }
    }

    const observer = new MutationObserver((records) => {
      if (!destroyed && records.some(boardMutation)) schedule();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["style", "class", "data-variant"],
    });
    const pollTimer = setInterval(() => {
      const overlay = globalThis.__kibitzOverlay;
      if (destroyed || document.hidden || !overlay || overlay.config.paused) return;
      const signature = boardSignature();
      const changed = signature && signature !== lastBoardSignature;
      if (changed) {
        lastBoardSignature = signature;
        overlay.invalidate?.();
      }
      if (changed || !pending) schedule();
    }, 800);
    const onVisibility = () => {
      syncStatus();
      if (!document.hidden) schedule();
    };
    document.addEventListener("visibilitychange", onVisibility);
    const onPageHide = () => {
      cancelPending();
      stopStatus();
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", syncStatus);

    const onMessage = (msg, _sender, sendResponse) => {
      if (msg?.type === "kibitz:getFen") {
        sendResponse({ fen: currentFen(), color: globalThis.__kibitzOverlay?.coachedColor?.() || null });
      } else if (msg?.type === "kibitz:diagnostics") {
        const report = { build: globalThis.__kibitzOverlay?.build, state: hintState, request: lastRequest };
        if (msg.includeFen === true) report.fen = currentFen();
        sendResponse(report);
      }
    };
    globalThis.chrome?.runtime?.onMessage?.addListener(onMessage);

    globalThis.__kibitzDriver = {
      tick,
      currentFen,
      currentLine,
      syncLineAction,
      syncStatus,
      refresh({ resample = false } = {}) {
        const overlay = globalThis.__kibitzOverlay;
        announcedIn = null;
        if (overlay?.config?.paused) return pause(overlay);
        if (resample) {
          cancelPending();
          lastKey = "";
          lineReady = false;
          syncLineAction();
        }
        schedule();
      },
      destroy() {
        destroyed = true;
        cancelPending();
        clearTimeout(timer);
        clearTimeout(feedbackTimer);
        copyLineButton?.remove();
        observer.disconnect();
        clearInterval(pollTimer);
        stopStatus();
        document.removeEventListener("visibilitychange", onVisibility);
        window.removeEventListener("pagehide", onPageHide);
        window.removeEventListener("pageshow", syncStatus);
        try {
          globalThis.chrome?.runtime?.onMessage?.removeListener(onMessage);
        } catch {
          // The extension may already have reloaded.
        }
        delete globalThis.__kibitzDriver;
      },
    };
    syncLineAction(document.querySelector(".kibitz-panel #kibitz-copy-fen"));
    syncStatus();
    schedule();
  };
})();
