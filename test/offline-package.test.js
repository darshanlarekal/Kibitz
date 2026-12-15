import assert from "node:assert/strict";
import { readFile, mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { buildFirefoxManifest } from "../scripts/build-firefox.mjs";
import { readProject, stage } from "../scripts/package-utils.mjs";

const exists = async (file) => {
  await stat(file);
  return true;
};

test("browser packages ship the offline engine, its licenses and the Worker-only CSP", async (t) => {
  const { manifest } = await readProject();
  assert.equal(manifest.background.service_worker, "background.js");
  assert.ok(manifest.permissions.includes("offscreen"));
  assert.match(manifest.content_security_policy.extension_pages, /'wasm-unsafe-eval'/);

  const firefox = buildFirefoxManifest(manifest);
  assert.deepEqual(firefox.permissions, ["storage"]);
  assert.deepEqual(firefox.background.scripts, ["engine-runtime.js", "engine-host.js", "background.js"]);
  assert.match(firefox.content_security_policy.extension_pages, /'wasm-unsafe-eval'/);
  assert.equal(firefox.minimum_chrome_version, undefined);

  const out = await mkdtemp(path.join(os.tmpdir(), "kibitz-offline-package-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await stage(out, firefox);
  for (const file of [
    "background.js", "engine-host.js", "engine-runtime.js", "offscreen.html", "offscreen.js",
    "engine/stockfish-19-lite-single.js", "engine/stockfish-19-lite-single.wasm",
    "Stockfish-LICENSE.txt", "CHESSJS-LICENSE.txt", "THIRD_PARTY.md",
  ]) {
    assert.equal(await exists(path.join(out, file)), true, file);
  }
  const wasm = await readFile(path.join(out, "engine/stockfish-19-lite-single.wasm"));
  assert.ok(WebAssembly.validate(wasm));
  const notices = await readFile(path.join(out, "THIRD_PARTY.md"), "utf8");
  assert.match(notices, /Stockfish/);
  assert.match(notices, /GPL/);
});

test("the generated classic engine runtime exposes working hint formatting without ESM", async () => {
  const source = await readFile(new URL("../extension/engine-runtime.js", import.meta.url), "utf8");
  assert.equal(/^\s*(?:import|export)\s/m.test(source), false);
  const context = {};
  runInNewContext(source, context);
  const hint = context.__kibitzHint;
  assert.equal(typeof hint?.hintPosition, "function");
  assert.equal(typeof hint?.formatHint, "function");
  const params = new URLSearchParams({
    fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
  });
  const position = hint.hintPosition(params);
  assert.equal(position.turn, "b");
  assert.equal(position.terminal, null);
  const formatted = hint.formatHint(position.fen, position.turn, {
    uci: "e7e5",
    lines: [
      { rank: 1, cp: -25, pv: ["e7e5", "g1f3"] },
      { rank: 2, cp: -40, pv: ["c7c5", "g1f3"] },
    ],
  }, 2, false);
  assert.equal(formatted.best.san, "e5");
  assert.equal(formatted.variation, "e5 Nf3");
  assert.equal(formatted.lines.length, 2);
  assert.equal(formatted.eval.whitePovCp, 25);
  assert.equal(formatted.eval.text, "+0.3");
  assert.throws(() => hint.hintPosition(new URLSearchParams({ fen: "bad" })), /invalid position/);
});
