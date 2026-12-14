// Minimal UCI client for the Stockfish WASM worker.

const SILENCE_MS = 30_000;
const DRAIN_MS = 5_000;

export class Engine {
    constructor(url) {
        this.worker = new Worker(url);
        this.ready = false;
        this.active = null;
        this.waiting = null;
        this.error = null;
        this.onError = null;
        this.worker.onmessage = (event) => this.handleLine(String(event.data).trim());
        this.worker.onerror = (event) => {
            if (this.error) return;
            console.error("Stockfish worker failed", event);
            this.close(new Error("engine failed"));
            this.onError?.(event);
        };
        this.watch("startup");
        this.worker.postMessage("uci");
    }

    watch(phase, delay = SILENCE_MS) {
        clearTimeout(this.timer);
        this.deadline = performance.now() + delay;
        const check = () => {
            // UCI can send hundreds of info lines. Move the deadline, not the timer.
            const remaining = this.deadline - performance.now();
            if (remaining > 0) {
                this.timer = setTimeout(check, Math.ceil(remaining));
                return;
            }
            const error = new Error(`engine ${phase} timed out`);
            this.close(error);
            this.onError?.(error);
        };
        this.timer = setTimeout(check, delay);
    }

    handleLine(line) {
        if (this.error) return;
        if (line === "uciok") {
            this.worker.postMessage("setoption name Hash value 32");
            this.worker.postMessage("isready");
            if (!this.ready) this.deadline = performance.now() + SILENCE_MS;
            return;
        }
        if (line === "readyok") {
            if (!this.ready) clearTimeout(this.timer);
            this.ready = true;
            this.startNext();
            return;
        }
        if (line.startsWith("info ")) {
            if (this.active && !this.active.stopped) {
                this.deadline = performance.now() + SILENCE_MS;
                this.readInfo(this.active, line);
            }
            return;
        }
        if (line.startsWith("bestmove")) {
            const search = this.active;
            if (!search) return;
            this.active = null;
            clearTimeout(this.timer);
            if (!search.stopped) {
                const uci = line.split(/\s+/)[1];
                search.resolve(uci && uci !== "(none)" && uci !== "0000" ? { bestMove: uci, info: search.info } : null);
            }
            this.startNext();
            return;
        }
    }

    readInfo(search, line) {
        const info = search.info || (search.info = {});
        const depth = / depth (\d+)/.exec(line);
        const cp = / score cp (-?\d+)/.exec(line);
        const mate = / score mate (-?\d+)/.exec(line);
        const pv = / pv (.+)$/.exec(line);
        if (depth) info.depth = Number(depth[1]);
        if (cp) {
            info.cp = Number(cp[1]);
            info.mate = undefined;
        }
        if (mate) {
            info.mate = Number(mate[1]);
            info.cp = undefined;
        }
        if (pv) info.pv = pv[1].trim().split(" ");
    }

    analyze(fen, depth) {
        if (this.error) return Promise.reject(this.error);
        this.stop();
        return new Promise((resolve, reject) => {
            this.waiting = { fen, depth, resolve, reject, info: null, stopped: false };
            this.startNext();
        });
    }

    stop() {
        this.waiting?.resolve(null);
        this.waiting = null;
        if (!this.active || this.active.stopped) return;
        // UCI has no request IDs. Drain this search's bestmove before sending another go.
        this.active.stopped = true;
        this.active.resolve(null);
        this.watch("stop", DRAIN_MS);
        this.worker.postMessage("stop");
    }

    startNext() {
        if (!this.ready || this.active || !this.waiting) return;
        this.active = this.waiting;
        this.waiting = null;
        this.watch("search");
        this.worker.postMessage(`position fen ${this.active.fen}`);
        this.worker.postMessage(`go depth ${this.active.depth}`);
    }

    close(error) {
        if (this.error) return;
        clearTimeout(this.timer);
        this.error = error;
        this.ready = false;
        if (this.active && !this.active.stopped) this.active.reject(error);
        this.waiting?.reject(error);
        this.active = this.waiting = null;
        this.worker.onmessage = this.worker.onerror = null;
        this.worker.terminate();
    }

    quit() {
        this.close(new Error("engine stopped"));
    }
}
