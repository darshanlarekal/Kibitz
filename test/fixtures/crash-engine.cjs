// Reports ready and then exits during the first search. The queue fixture maps
// this only to the Full build so the server can fall back to a healthy Lite.
const lines = require("node:readline").createInterface({ input: process.stdin });
lines.on("line", (line) => {
  if (line === "uci") console.log("uciok");
  if (line === "isready") console.log("readyok");
  if (line.startsWith("go ")) setTimeout(() => process.exit(9), 20);
});
