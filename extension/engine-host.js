// Classic-script UCI host around the bundled Stockfish WASM web worker.
(() => {
  const STARTUP_MS = 30_000;
  const SEARCH_MS = 30_000;
  const DRAIN_MS = 5_000;
  const MAX_QUEUE = 32;
  const HINT_CACHE_LIMIT = 300;
  const CLIENT_SEQ_LIMIT = 500;
  const CANCELLED_BODY = '{"cancelled":true}';
  const INVALID_POSITION_BODY = '{"error":"invalid position"}';
  const BUSY_BODY = '{"error":"engine busy","busy":true}';

  function intParam(params, name, fallback, min, max) {
    const raw = params.get(name);
    if (raw === null || raw === "") return fallback;
    const value = Number(raw);
    if (!Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, Math.round(value)));
  }

  function create(options) {
    options = options || {};
    const workerUrl = options.workerUrl;
    const WorkerClass = options.WorkerClass === undefined ? globalThis.Worker : options.WorkerClass;
    const hint = options.hint === undefined ? globalThis.__kibitzHint : options.hint;
    const timers = options.timers;

    function setTimer(fn, ms) {
      if (timers && typeof timers.setTimeout === "function") return timers.setTimeout(fn, ms);
      return globalThis.setTimeout(fn, ms);
    }

    function clearTimer(id) {
      if (id === null || id === undefined) return;
      if (timers && typeof timers.clearTimeout === "function") {
        timers.clearTimeout(id);
        return;
      }
      globalThis.clearTimeout(id);
    }

    let worker = null;
    let ready = false;
    let active = null;
    let startupTimer = null;
    let searchTimer = null;
    let drainTimer = null;
    const queue = [];
    const cache = new Map();
    const clientSeq = new Map();

    function clearStartupTimer() {
      clearTimer(startupTimer);
      startupTimer = null;
    }

    function clearSearchTimer() {
      clearTimer(searchTimer);
      searchTimer = null;
    }

    function clearDrainTimer() {
      clearTimer(drainTimer);
      drainTimer = null;
    }

    function settleEntry(entry, outcome) {
      if (!entry || entry.settled) return;
      entry.settled = true;
      entry.resolve(outcome);
    }

    function dropWorker() {
      clearStartupTimer();
      clearSearchTimer();
      clearDrainTimer();
      const current = worker;
      worker = null;
      ready = false;
      if (!current) return;
      try {
        current.onmessage = null;
      } catch {
        // Ignore workers that reject handler changes.
      }
      try {
        current.onerror = null;
      } catch {
        // Ignore workers that reject handler changes.
      }
      try {
        current.terminate();
      } catch {
        // Already gone.
      }
    }

    function failAll(message) {
      const current = active;
      active = null;
      const pending = queue.splice(0);
      if (current) settleEntry(current, { error: message });
      for (const entry of pending) settleEntry(entry, { error: message });
      dropWorker();
    }

    function post(command) {
      const current = worker;
      if (!current) return false;
      try {
        current.postMessage(command);
        return true;
      } catch {
        failAll("engine failed");
        return false;
      }
    }

    function armStartup(ms) {
      clearStartupTimer();
      const current = worker;
      startupTimer = setTimer(() => {
        startupTimer = null;
        if (worker !== current) return;
        failAll("engine startup timed out");
      }, ms);
    }

    function armSearchTimer(entry) {
      clearSearchTimer();
      const current = worker;
      searchTimer = setTimer(() => {
        searchTimer = null;
        if (active !== entry || entry.cancelled || worker !== current) return;
        failAll("engine search timed out");
      }, SEARCH_MS);
    }

    function armDrainTimer(entry) {
      clearDrainTimer();
      const current = worker;
      drainTimer = setTimer(() => {
        drainTimer = null;
        if (active !== entry || worker !== current) return;
        active = null;
        dropWorker();
        ensureStarted();
      }, DRAIN_MS);
    }

    function readInfo(entry, line) {
      const rank = Number(/ multipv (\d+)/.exec(line)?.[1] ?? 1);
      const slot = entry.lines[rank] || (entry.lines[rank] = { pv: [] });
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

    function startNext() {
      if (!ready || active || !worker || queue.length === 0) return;
      const entry = queue.shift();
      active = entry;
      armSearchTimer(entry);
      if (!post(`setoption name MultiPV value ${entry.multipv}`)) return;
      if (!post(`position fen ${entry.fen}`)) return;
      post(`go depth ${entry.depth}`);
    }

    function handleLine(line) {
      if (line === "uciok") {
        if (!post("setoption name Hash value 32")) return;
        if (!post("isready")) return;
        if (!ready) armStartup(STARTUP_MS);
        return;
      }
      if (line === "readyok") {
        ready = true;
        clearStartupTimer();
        startNext();
        return;
      }
      if (line.startsWith("info ")) {
        if (active && !active.cancelled) {
          armSearchTimer(active);
          readInfo(active, line);
        }
        return;
      }
      if (line.startsWith("bestmove")) {
        const entry = active;
        if (!entry) return;
        active = null;
        clearSearchTimer();
        clearDrainTimer();
        if (!entry.cancelled) {
          const raw = line.split(/\s+/)[1];
          if (raw && raw !== "(none)" && raw !== "0000") {
            const lines = Object.entries(entry.lines)
              .map(([rank, slot]) => {
                const info = { rank: Number(rank), pv: slot.pv || [] };
                if (slot.cp !== undefined) info.cp = slot.cp;
                if (slot.mate !== undefined) info.mate = slot.mate;
                if (slot.depth !== undefined) info.depth = slot.depth;
                return info;
              })
              .sort((a, b) => a.rank - b.rank);
            settleEntry(entry, { result: { uci: raw, lines } });
          } else {
            settleEntry(entry, { error: "invalid engine move" });
          }
        }
        startNext();
      }
    }

    function start() {
      if (worker) return;
      if (typeof WorkerClass !== "function") {
        failAll("engine unavailable");
        return;
      }
      let created;
      try {
        created = new WorkerClass(workerUrl);
      } catch {
        failAll("engine failed");
        return;
      }
      worker = created;
      ready = false;
      created.onmessage = (event) => {
        if (worker !== created) return;
        const raw = event && typeof event === "object" && "data" in event ? event.data : event;
        handleLine(String(raw ?? "").trim());
      };
      created.onerror = (event) => {
        if (worker !== created) return;
        if (event && typeof event.preventDefault === "function") {
          try {
            event.preventDefault();
          } catch {
            // Ignore event objects that reject preventDefault.
          }
        }
        failAll("engine failed");
      };
      armStartup(STARTUP_MS);
      post("uci");
    }

    function ensureStarted() {
      if (!worker) start();
    }

    function cancelActive(entry) {
      if (!entry || entry.cancelled) return;
      entry.cancelled = true;
      clearSearchTimer();
      settleEntry(entry, { cancelled: true });
      armDrainTimer(entry);
      post("stop");
    }

    function cancel(client) {
      const key = client == null ? "" : String(client).slice(0, 64);
      for (let index = queue.length - 1; index >= 0; index--) {
        const entry = queue[index];
        if (entry.client !== key) continue;
        queue.splice(index, 1);
        settleEntry(entry, { cancelled: true });
      }
      if (active && active.client === key) cancelActive(active);
    }

    function acceptSequence(client, seq) {
      if (!client || !seq) return true;
      const latest = clientSeq.get(client) ?? 0;
      if (seq <= latest) return seq === latest;
      clientSeq.set(client, seq);
      if (clientSeq.size > CLIENT_SEQ_LIMIT) {
        clientSeq.delete(clientSeq.keys().next().value);
      }
      if (active && active.client === client && active.seq < seq) cancelActive(active);
      for (let index = queue.length - 1; index >= 0; index--) {
        const entry = queue[index];
        if (entry.client === client && entry.seq < seq) {
          queue.splice(index, 1);
          settleEntry(entry, { cancelled: true });
        }
      }
      return true;
    }

    function status() {
      return { ready: Boolean(ready), searching: active !== null, queued: queue.length };
    }

    async function handleHint(path, requestOptions) {
      const { client: rawClient = "", seq: rawSeqInput = 0 } = requestOptions || {};
      let params;
      try {
        if (typeof URL === "function") {
          params = new URL(path, "http://localhost").searchParams;
        } else {
          const text = String(path);
          const start = text.indexOf("?");
          const query = start === -1 ? "" : text.slice(start + 1).split("#")[0];
          params = new URLSearchParams(query);
        }
      } catch {
        return { ok: false, status: 400, body: INVALID_POSITION_BODY };
      }
      const depth = intParam(params, "depth", 12, 6, 18);
      const multipv = intParam(params, "multipv", 3, 1, 5);
      let position;
      try {
        position = hint.hintPosition(params);
      } catch {
        return { ok: false, status: 400, body: INVALID_POSITION_BODY };
      }
      const { fen, turn, terminal } = position;
      const client = rawClient == null ? "" : String(rawClient).slice(0, 64);
      const rawSeq = Number(rawSeqInput);
      const seq = Number.isSafeInteger(rawSeq) && rawSeq > 0 ? rawSeq : 0;
      if (!acceptSequence(client, seq)) {
        return { ok: true, status: 200, body: CANCELLED_BODY };
      }
      if (terminal) {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            fen, turn, depth, engine: "lite", terminal, best: null, lines: [], eval: null,
          }),
        };
      }
      const key = `${fen}|${depth}|${multipv}`;
      if (cache.has(key)) {
        return { ok: true, status: 200, body: JSON.stringify(cache.get(key)) };
      }
      if (queue.length >= MAX_QUEUE) {
        return { ok: false, status: 503, body: BUSY_BODY };
      }
      const outcome = await new Promise((resolve) => {
        queue.push({
          fen, turn, depth, multipv, client, seq,
          lines: {}, cancelled: false, settled: false, resolve,
        });
        ensureStarted();
        startNext();
      });
      if (outcome.cancelled) {
        return { ok: true, status: 200, body: CANCELLED_BODY };
      }
      if (outcome.error) {
        return { ok: false, status: 503, body: JSON.stringify({ error: outcome.error }) };
      }
      let payload;
      try {
        const formatted = hint.formatHint(fen, turn, outcome.result, multipv, false);
        payload = { fen, turn, depth, engine: "lite", ...formatted };
      } catch {
        return { ok: false, status: 503, body: '{"error":"engine failed"}' };
      }
      cache.set(key, payload);
      if (cache.size > HINT_CACHE_LIMIT) {
        cache.delete(cache.keys().next().value);
      }
      return { ok: true, status: 200, body: JSON.stringify(payload) };
    }

    function quit() {
      const current = active;
      active = null;
      const pending = queue.splice(0);
      if (current) settleEntry(current, { cancelled: true });
      for (const entry of pending) settleEntry(entry, { cancelled: true });
      dropWorker();
    }

    return {
      start,
      status,
      handleHint,
      cancel,
      quit,
      destroy: quit,
    };
  }

  globalThis.__kibitzEngineHost = { create };
})();
