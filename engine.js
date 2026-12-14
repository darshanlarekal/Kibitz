// Minimal UCI client for the Stockfish WASM worker.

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
            console.error("Stockfish worker failed", event);
            this.close(new Error("engine failed"));
            this.onError?.(event);
        };
        this.worker.postMessage("uci");
    }

    handleLine(line) {
        if (line === "uciok") {
            this.worker.postMessage("setoption name Hash value 32");
            this.worker.postMessage("isready");
            return;
        }
        if (line === "readyok") {
            this.ready = true;
            this.startNext();
            return;
        }
        if (line.startsWith("info ")) {
            if (this.active && !this.active.stopped) this.readInfo(this.active, line);
            return;
        }
        if (line.startsWith("bestmove")) {
            const search = this.active;
            if (!search) return;
            this.active = null;
            if (!search.stopped) {
                const uci = line.split(/\s+/)[1];
                search.resolve(uci && uci !== "(none)" && uci !== "0000" ? { bestMove: uci, info: search.info } : null);
            }
            this.startNext();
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
        this.worker.postMessage("stop");
    }

    startNext() {
        if (!this.ready || this.active || !this.waiting) return;
        this.active = this.waiting;
        this.waiting = null;
        this.worker.postMessage(`position fen ${this.active.fen}`);
        this.worker.postMessage(`go depth ${this.active.depth}`);
    }

    close(error) {
        this.error = error;
        this.active?.reject(error);
        this.waiting?.reject(error);
        this.active = this.waiting = null;
        this.worker.terminate();
    }

    quit() {
        this.close(new Error("engine stopped"));
    }
}
