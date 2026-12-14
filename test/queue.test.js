import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { startTestServer } from "./fixtures/server.js";

async function startServer(t, env) {
  const base = await startTestServer(t, env);

  async function hint(client, seq, query, signal = AbortSignal.timeout(5000)) {
    const headers = { "x-kibitz-client": client };
    if (seq !== null) headers["x-kibitz-seq"] = String(seq);
    const res = await fetch(`${base}hint?${query}`, { headers, signal });
    return res.json();
  }

  async function waitForQueue(queued, searching = true) {
    const signal = AbortSignal.timeout(5000);
    for (;;) {
      const health = await (await fetch(`${base}health`, { signal })).json();
      if (health.queued === queued && health.searching === searching) return;
      await delay(10, null, { signal });
    }
  }

  async function selectEngine(name) {
    const headers = { "x-kibitz-client": "board" };
    const res = await fetch(`${base}engine?name=${name}`, { headers, signal: AbortSignal.timeout(5000) });
    return res.json();
  }

  async function engines() {
    return (await fetch(`${base}engines`, { signal: AbortSignal.timeout(5000) })).json();
  }
  return { hint, waitForQueue, selectEngine, engines };
}

const mate = "moves=f3,e5,g4,Qh4%23";

test("an engine that crashes after reporting ready falls back to lite", async (t) => {
  const { hint, selectEngine, engines } = await startServer(t, { KIBITZ_TEST_CRASH_FULL: "1" });
  assert.equal((await selectEngine("full")).switched, true);
  for (let seq = 1; seq <= 3; seq++) {
    assert.deepEqual(await hint("board", seq, "depth=6"), { cancelled: true });
  }
  const recovered = await hint("board", 4, "depth=6");
  assert.equal(recovered.engine, "lite");
  assert.equal(recovered.best.san, "e4");
  const inventory = await engines();
  assert.equal(inventory.current, "lite");
  assert.equal(inventory.engines.find(({ id }) => id === "full").available, false);
});

test("a live engine closing its input cancels the hint and the replacement serves the next one", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kibitz-stdin-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { hint, waitForQueue } = await startServer(t, { KIBITZ_TEST_CLOSE_STDIN: join(root, "starts") });
  assert.deepEqual(await hint("board", 1, "depth=6"), { cancelled: true });
  const recovered = await hint("board", 2, "depth=6");
  assert.equal(recovered.engine, "lite");
  assert.equal(recovered.best.san, "e4");
  await waitForQueue(0, false);
});

test("cache hits and terminal positions stop active work, and late sequences cannot override them", async (t) => {
  const { hint, waitForQueue } = await startServer(t);
  const cached = await hint("board", 1, "depth=6");
  assert.equal(cached.best.san, "e4");
  const first = hint("board", 2, "depth=12");
  await waitForQueue(0);
  assert.deepEqual(await hint("board", 4, "depth=6"), cached);
  assert.deepEqual(await first, { cancelled: true });
  assert.deepEqual(await hint("board", 3, "depth=6"), { cancelled: true });
  const second = hint("board", 5, "depth=12");
  await waitForQueue(0);
  assert.equal((await hint("board", 7, mate)).terminal, "checkmate");
  assert.deepEqual(await second, { cancelled: true });
  assert.deepEqual(await hint("board", 6, "depth=12"), { cancelled: true });
  assert.deepEqual(await hint("board", 7, "depth=6"), cached);
  assert.deepEqual(await hint("board", null, "depth=6"), cached);
});

test("disconnect and supersession release waiting slots without stopping another tab", async (t) => {
  const { hint, waitForQueue } = await startServer(t);
  const active = hint("active", 1, "depth=16");
  await waitForQueue(0);
  const controller = new AbortController();
  const abandoned = hint("waiting", 1, "depth=8", controller.signal);
  await waitForQueue(1);
  controller.abort();
  await assert.rejects(abandoned, { name: "AbortError" });
  await waitForQueue(0);
  const superseded = hint("waiting", 2, "depth=10");
  await waitForQueue(1);
  assert.equal((await hint("waiting", 3, mate)).terminal, "checkmate");
  assert.deepEqual(await superseded, { cancelled: true });
  await waitForQueue(0);
  const next = hint("third", null, "depth=6");
  await waitForQueue(1);
  assert.equal((await hint("active", 2, mate)).terminal, "checkmate");
  assert.deepEqual(await active, { cancelled: true });
  assert.equal((await next).best.san, "e4");
  await waitForQueue(0, false);
});
