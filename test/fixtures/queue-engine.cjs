// Preload only in the test server. Shallow searches finish; deeper searches wait for stop.
if (require.main !== module) {
  require("stockfish").findEngine = () => __filename;
} else {
  const lines = require("node:readline").createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    if (line === "uci") console.log("uciok");
    if (line === "isready") console.log("readyok");
    if (line === "go depth 6") {
      console.log("info depth 6 score cp 33 pv e2e4");
      console.log("bestmove e2e4");
    }
    if (line === "stop") console.log("bestmove d2d4");
  });
}
