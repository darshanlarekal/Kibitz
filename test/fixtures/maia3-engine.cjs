#!/usr/bin/env node
// The server invokes this instead of Python. Ignore the initial model warmup;
// the test position after 1. f3 has Black to move.
const { appendFileSync } = require("node:fs");
const lines = require("node:readline").createInterface({ input: process.stdin });
const options = {};
let warmup = true;
let samples = 0;
lines.on("line", (line) => {
  if (line === "uci") console.log("uciok");
  if (line === "isready") console.log("readyok");
  if (line.startsWith("position ")) warmup = line === "position startpos";
  const option = /^setoption name (\w+) value (.+)$/.exec(line);
  if (option) options[option[1]] = Number(option[2]);
  if (line !== "go") return;
  if (warmup) return console.log("bestmove e2e4");

  const { Elo, TopP, Temperature } = options;
  appendFileSync(process.env.KIBITZ_TEST_ENGINE_LOG, `${Elo} ${TopP} ${Temperature}\n`);
  const ranked = Elo === 1500 ? "b7b6" : TopP === 1 ? "c7c5" : "a7a6";
  const chosen = Temperature > 0 ? ["e7e5", "d7d5"][samples++ % 2] : ranked;
  console.log(`info depth 7 multipv 1 score cp 44 pv ${ranked}`);
  console.log(`bestmove ${chosen}`);
});
