import assert from "node:assert/strict";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkpointPath } from "../scripts/engine-pins.js";
import { startTestServer } from "./fixtures/server.js";

async function setup(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "kibitz-engine-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const checkpoint = checkpointPath(root, "maia3-5m");
  const ready = path.join(root, "maia3.ready");
  const weights = path.join(root, "maia-1500.pb.gz");
  const log = path.join(root, "searches");
  const python = path.join(root, "python");
  await mkdir(path.dirname(checkpoint), { recursive: true });
  for (const file of [weights, path.join(root, "libopenblas.so.0"), checkpoint, ready, log]) {
    await writeFile(file, "");
  }
  await copyFile(new URL("./fixtures/maia3-engine.cjs", import.meta.url), python);
  await chmod(python, 0o755);
  const base = await startTestServer(t, {
    KIBITZ_DEBUG: "", KIBITZ_MAIA_DIR: root, KIBITZ_LC0: process.execPath, KIBITZ_LC0_LIBS: root,
    KIBITZ_MAIA3_PYTHON: python, KIBITZ_MAIA3_HF: root, KIBITZ_MAIA3_READY: ready, KIBITZ_TEST_ENGINE_LOG: log,
  });
  async function request(endpoint) {
    const res = await fetch(base + endpoint, {
      headers: { "x-kibitz-client": "engine-test" }, signal: AbortSignal.timeout(5000),
    });
    assert.equal(res.status, 200, endpoint);
    return { body: await res.json(), cache: res.headers.get("cache-control") };
  }
  const searches = async () => (await readFile(log, "utf8")).trim().split("\n").filter(Boolean);
  return { checkpoint, weights, ready, request, searches };
}

test("engine inventory and switching follow the installed Maia weights and readiness gates", async (t) => {
  const { weights, ready, checkpoint, request } = await setup(t);
  const inventory = async () => Object.fromEntries((await request("engines")).body.engines.map(({ id, available }) => [id, available]));
  const installed = await inventory();
  assert.equal(installed.lite, true);
  assert.equal(installed["maia-1100"], false);
  assert.equal(installed["maia-1500"], true);
  assert.equal(installed["maia3-5m"], true);
  assert.equal(installed["maia3-23m"], false);
  assert.equal(installed["maia3-79m"], false);

  for (const [file, engine] of [[weights, "maia-1500"], [ready, "maia3-5m"], [checkpoint, "maia3-5m"]]) {
    await unlink(file);
    assert.equal((await inventory())[engine], false, file);
    const { body } = await request(`engine?name=${engine}`);
    assert.equal(body.requested, engine);
    assert.equal(body.available, false);
    assert.equal(body.switched, false);
    assert.equal(body.engine, "lite");
    assert.equal((await request("health")).body.engine, "lite");
    await writeFile(file, "");
    assert.equal((await inventory())[engine], true, file);
  }
});

test("HTTP caches cannot replay a hint from a previous engine, even for terminal positions", async (t) => {
  const { request } = await setup(t);
  for (const engine of ["lite", "full"]) {
    assert.equal((await request(`engine?name=${engine}`)).body.engine, engine);
    const hint = await request("hint?depth=6");
    assert.equal(hint.body.engine, engine);
    assert.equal(hint.body.best.san, "e4");
    assert.equal(hint.cache, "no-store");
    const mate = await request("hint?moves=f3,e5,g4,Qh4%23");
    assert.equal(mate.body.engine, engine);
    assert.equal(mate.body.terminal, "checkmate");
    assert.equal(mate.cache, "no-store");
  }
});

// Only the search test needs to execute the fixture through its POSIX shebang.
test("Maia 3 separates Elo and Top P cache entries and never caches a sample", { skip: process.platform === "win32" }, async (t) => {
  const { request, searches } = await setup(t);
  assert.equal((await request("engine?name=maia3-5m")).body.switched, true);
  const hint = (elo, topP, temperature = 0) =>
    request(`hint?moves=f3&depth=6&multipv=3&elo=${elo}&topP=${topP}&temperature=${temperature}`);
  const first = await hint(1300, 0.5);
  assert.equal(first.body.engine, "maia3-5m");
  assert.equal(first.body.best.san, "a6");
  assert.equal(first.body.eval.whitePovCp, -44);
  assert.deepEqual(await hint(1300, 0.5), first);
  assert.deepEqual(await searches(), ["1300 0.5 0"]);

  assert.equal((await hint(1500, 0.5)).body.best.san, "b6");
  assert.equal((await hint(1300, 1)).body.best.san, "c5");
  const sample = await hint(1300, 0.5, 0.7);
  const next = await hint(1300, 0.5, 0.7);
  for (const { body, cache } of [sample, next]) {
    assert.equal(cache, "no-store");
    assert.equal(body.stochastic, true);
    assert.equal(body.temperature, 0.7);
    assert.equal(body.best.whitePovCp, null);
    assert.equal(body.lines[1].whitePovCp, -44);
    assert.deepEqual(body.eval, first.body.eval);
  }
  assert.notEqual(next.body.best.uci, sample.body.best.uci);
  assert.deepEqual(await hint(1300, 0.5), first);
  assert.deepEqual(await searches(), ["1300 0.5 0", "1500 0.5 0", "1300 1 0", "1300 0.5 0.7", "1300 0.5 0.7"]);

  assert.equal((await request("engine?name=lite")).body.switched, true);
  const { body } = await request("hint?depth=6");
  assert.equal(body.engine, "lite");
  assert.equal(body.best.san, "e4");
});
