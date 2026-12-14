// In-page coach: runs Stockfish itself and updates the overlay whenever the
// board changes. Expects __kibitzOverlay (overlay.js), __KIBA_ENGINE_SOURCE__
// (Stockfish JS with the WASM inlined) and Chess (chess.js) to be present.
(() => {
  globalThis.__kibitzCoach?.destroy();

  const engineSource = globalThis.__KIBA_ENGINE_SOURCE__;
  if (!engineSource) return "kibitz coach: missing engine source";
  if (typeof globalThis.Chess !== "function") return "kibitz coach: missing chess.js";

  const Chess = globalThis.Chess;
  const workerUrl = URL.createObjectURL(new Blob([engineSource], { type: "text/javascript" }));
  let worker = null;
  let ready = false;
  let active = null;
  let waiting = null;
  let lastFen = "";
  let timer = null;
  let observer = null;
  let destroyed = false;

  function connectWorker() {
    const next = new Worker(workerUrl);
    worker = next;
    next.onmessage = (event) => {
      if (destroyed || worker !== next) return;
      handleLine(String(event.data).trim());
    };
    next.onerror = (event) => {
      if (destroyed || worker !== next) return;
      failWorker(event);
    };
    next.postMessage("uci");
  }

  function handleLine(line) {
    if (line === "uciok") {
      worker.postMessage("isready");
      return;
    }
    if (line === "readyok") {
      ready = true;
      if (waiting) {
        const next = waiting;
        waiting = null;
        run(next);
      }
      return;
    }
    if (line.startsWith("info ")) {
      if (active) readInfo(active, line);
      return;
    }
    if (line.startsWith("bestmove")) {
      if (active) {
        if (!active.cancelled) {
          const uci = line.split(/\s+/)[1];
          active.resolve(
            uci && uci !== "(none)"
              ? {
                  uci,
                  lines: Object.entries(active.lines)
                    .map(([rank, slot]) => ({ rank: Number(rank), ...slot }))
                    .sort((a, b) => a.rank - b.rank),
                }
              : null
          );
        }
        active = null;
      }
      if (waiting) {
        const next = waiting;
        waiting = null;
        run(next);
      }
    }
  }

  function disconnectWorker() {
    worker?.terminate();
    worker = null;
    ready = false;
    active?.resolve(null);
    waiting?.resolve(null);
    active = waiting = null;
  }

  function failWorker(event) {
    console.error("kibitz engine failed", event);
    disconnectWorker();
    const overlay = globalThis.__kibitzOverlay;
    if (overlay && !overlay.config?.paused) overlay.draw({ error: true, message: "coach error" });
  }

  function readInfo(job, line) {
    const rank = Number(/ multipv (\d+)/.exec(line)?.[1] ?? 1);
    const slot = job.lines[rank] || (job.lines[rank] = {});
    const cp = / score cp (-?\d+)/.exec(line);
    const mate = / score mate (-?\d+)/.exec(line);
    const pv = / pv (.+)$/.exec(line);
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

  function run(job) {
    active = job;
    active.lines = {};
    worker.postMessage(`setoption name MultiPV value ${job.multipv}`);
    worker.postMessage(`position fen ${job.fen}`);
    worker.postMessage(`go depth ${job.depth}`);
  }

  function requestHint(fen, depth, multipv) {
    return new Promise((resolve) => {
      const job = { fen, depth, multipv, resolve };
      if (ready && !active) return run(job);
      waiting?.resolve(null);
      waiting = job;
      if (active && !active.cancelled) {
        active.cancelled = true;
        active.resolve(null);
        worker.postMessage("stop");
      }
    });
  }

  function fenOf(position) {
    const reference = position.fen || position.boardFen;
    if (!position.moves?.length) return reference;
    const game = new Chess();
    try {
      for (const san of position.moves) {
        if (game.move(san).san === "--") throw new Error("invalid position");
      }
    } catch (error) {
      if (reference) return reference;
      throw error;
    }
    const fen = game.fen();
    if (!reference) return fen;
    const matches = position.fen
      ? fen === reference
      : fen.split(" ", 2).join(" ") === reference.split(" ", 2).join(" ");
    return matches ? fen : reference;
  }

  function evalText(cp, mate, whitePovCp, whitePovMate) {
    if (whitePovMate !== null) return `${whitePovMate > 0 ? "" : "-"}M${Math.abs(whitePovMate)}`;
    if (whitePovCp === null) return "·";
    return `${whitePovCp >= 0 ? "+" : "−"}${(Math.abs(whitePovCp) / 100).toFixed(1)}`;
  }

  function buildHint(fen, result, depth) {
    const turn = new Chess(fen).turn();
    const sign = turn === "w" ? 1 : -1;
    const lines = result.lines
      .filter((slot) => slot.pv?.[0])
      .map((slot) => {
        const uci = slot.pv[0];
        const probe = new Chess(fen);
        let san = null;
        try {
          san = probe.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] })?.san ?? null;
        } catch {
          // unparseable line, keep the raw uci
        }
        const cp = slot.cp ?? null;
        const mate = slot.mate ?? null;
        const whitePovCp = cp === null ? null : cp * sign;
        const whitePovMate = mate === null ? null : mate * sign;
        return { rank: slot.rank, uci, san, cp, mate, whitePovCp, whitePovMate, text: evalText(cp, mate, whitePovCp, whitePovMate) };
      });
    if (result.uci && lines[0]) lines[0].uci = result.uci;
    return {
      fen,
      turn,
      depth,
      best: lines[0] ?? null,
      lines,
      eval: lines[0]
        ? { cp: lines[0].cp, mate: lines[0].mate, whitePovCp: lines[0].whitePovCp, whitePovMate: lines[0].whitePovMate, text: lines[0].text }
        : null,
    };
  }

  let lastHint = null;
  let lastOrientation;

  async function tick() {
    if (destroyed) return;
    const overlay = globalThis.__kibitzOverlay;
    if (!overlay) return;

    const config = overlay.config;
    const position = overlay.position();
    if (position?.transient && !config.paused) return schedule();

    const orientation = overlay.orientation?.();
    const flipped = orientation !== lastOrientation;
    if (flipped) {
      lastOrientation = orientation;
      overlay.refreshPanel?.();
    }
    if (!position || config.paused || position.unsupported) {
      if (position?.unsupported && !config.paused) {
        if (lastFen !== "unsupported") overlay.draw({ error: true, message: "position unsupported" });
        lastFen = "unsupported";
      } else {
        overlay.clear();
        lastFen = "";
      }
      return;
    }

    let fen;
    try {
      fen = fenOf(position);
    } catch {
      overlay.clear();
      lastFen = "";
      return;
    }
    if (fen === lastFen) {
      if (flipped && lastHint) overlay.draw(lastHint);
      return;
    }
    lastFen = fen;
    lastHint = null;

    overlay.clear();
    // A failed worker is retried only for a new position or settings change.
    if (!worker) {
      try {
        connectWorker();
      } catch (error) {
        failWorker(error);
        return;
      }
    }
    const result = await requestHint(fen, config.depth, config.multiPv);
    if (destroyed || !result || fen !== lastFen) return;
    lastHint = buildHint(fen, result, config.depth);
    overlay.draw(lastHint);
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(tick, 150);
  }

  observer = new MutationObserver((records) => {
    if (records.some(record => record.type !== "attributes" || record.target.matches(".cg-wrap"))) schedule();
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributeFilter: ["class"] });
  schedule();

  globalThis.__kibitzCoach = {
    tick,
    configure: (next) => {
      globalThis.__kibitzOverlay?.configure(next);
      lastFen = "";
      schedule();
    },
    get config() {
      return globalThis.__kibitzOverlay?.config;
    },
    destroy: () => {
      destroyed = true;
      observer?.disconnect();
      clearTimeout(timer);
      disconnectWorker();
      URL.revokeObjectURL(workerUrl);
      delete globalThis.__kibitzCoach;
    },
  };

  return "kibitz coach ready";
})();
