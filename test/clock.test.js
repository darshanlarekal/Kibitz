import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

async function adapter(site) {
  const lichess = site === "lichess";
  const path = lichess ? "../overlay.js" : "../extension/chesscom-overlay.js";
  const script = await readFile(new URL(path, import.meta.url), "utf8");
  const location = { pathname: lichess ? "/board" : "/play/computer" };
  const clock = {
    textContent: "0:07", running: true,
    classList: { contains: (name) => clock.running && ["rclock-white", "clock-player-turn"].includes(name) },
    querySelector: () => null,
  };
  const board = { isConnected: true, closest: () => null, classList: { contains: () => false }, querySelector: () => null };
  const document = {
    body: {}, addEventListener() {}, querySelectorAll: () => [],
    querySelector(selector) {
      if (selector === ".tview2 move" && document.review) return {};
      if (selector === (lichess ? ".rclock.running" : ".clock-component.clock-white")) return clock;
      return null;
    },
  };
  const env = { document, location, setInterval() {}, MutationObserver: class { observe() {} } };
  runInNewContext(script, env);
  // Mount after initialization so these tests exercise board and clock reading without rendering the panel.
  document.querySelectorAll = (selector) => selector === (lichess ? "cg-board" : "wc-chess-board, chess-board") ? [board] : [];
  return { clock, location, document, overlay: env.__kibitzOverlay };
}

for (const site of ["lichess", "chess.com"]) {
  test(`${site}: review clocks and incomplete readings never reduce analysis`, async () => {
    const { clock, location, document, overlay } = await adapter(site);
    for (const bad of ["", "  ", ":09", "0:", "0::09", "-2", "..."]) {
      clock.textContent = bad;
      assert.equal(overlay.lowTime("w"), null, bad);
    }
    clock.textContent = "0:07";
    assert.equal(overlay.lowTime("w").multiPv, 1);
    const routes = site === "lichess" ? ["/analysis", "/study/123"] : ["/analysis/game/live/123", "/game/live/123/review"];
    for (const path of routes) {
      location.pathname = path;
      assert.equal(overlay.lowTime("w"), null, path);
    }
    if (site === "lichess") {
      location.pathname = "/board";
      document.review = true;
      assert.equal(overlay.lowTime("w"), null);
      assert.equal(overlay.runningClock(), null);
    }
  });

  test(`${site}: Stockfish adapts to a valid coached clock and recovers when time is added`, async () => {
    const { clock, overlay } = await adapter(site);
    for (const [text, expected] of [["0:19.9", [8, 3]], ["10", [8, 3]], ["0:09.5", [8, 1]], ["0:00:00", [8, 1]]]) {
      clock.textContent = text;
      const { depth, multiPv } = overlay.lowTime("w");
      assert.deepEqual([depth, multiPv], expected);
    }
    clock.textContent = "0:20";
    assert.equal(overlay.lowTime("w"), null);
    clock.textContent = "0:07";
    overlay.config.depth = 6;
    assert.equal(overlay.lowTime("w").depth, 6);
    assert.equal(overlay.lowTime("b"), null);
    clock.running = false;
    assert.equal(overlay.lowTime("w"), null);
    clock.running = true;
    for (const engine of ["maia-1500", "maia3-5m"]) {
      overlay.config.engine = engine;
      assert.equal(overlay.lowTime("w"), null);
    }
  });
}
