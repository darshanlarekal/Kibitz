// Preload only in the test server. Shallow searches finish; deeper searches wait for stop.
if (require.main !== module) {
  const path = require("node:path");
  // A crashing Full build contrasts with the healthy Lite build in one server.
  const full = process.env.KIBITZ_TEST_CRASH_FULL
    ? path.join(__dirname, "crash-engine.cjs")
    : __filename;
  require("stockfish").findEngine = (build) => (build === "single" ? full : __filename);
} else {
  const fs = require("node:fs");
  const marker = process.env.KIBITZ_TEST_CLOSE_STDIN;
  const lines = require("node:readline").createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    if (line === "uci") console.log("uciok");
    if (line === "isready") {
      if (marker && !fs.existsSync(marker)) {
        // Only the first child closes its input. Signal readiness after the pipe
        // closes so the first search always hits the broken pipe, not a race.
        fs.writeFileSync(marker, "");
        process.stdin.pause();
        fs.closeSync(process.stdin.fd);
        setTimeout(() => process.exit(1), 10_000);
      }
      console.log("readyok");
    }
    if (line === "go depth 6") {
      console.log("info depth 6 score cp 33 pv e2e4");
      console.log("bestmove e2e4");
    }
    if (line === "stop") console.log("bestmove d2d4");
  });
}
