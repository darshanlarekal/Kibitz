import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("setup recognizes Kibitz but rejects an unrelated successful health endpoint", { skip: process.platform === "win32" }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "kibitz-setup-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "scripts"));
  await mkdir(path.join(root, "bin"));
  await cp(new URL("../scripts/setup.sh", import.meta.url), path.join(root, "scripts/setup.sh"));
  const preload = path.join(root, "health.cjs");
  await writeFile(preload, "globalThis.fetch = async () => new Response(process.env.TEST_HEALTH);\n");
  await writeFile(path.join(root, "bin/ss"), "#!/bin/sh\necho 'LISTEN 0 8 127.0.0.1:4173 0.0.0.0:*'\n", { mode: 0o755 });
  function start(body) {
    return spawnSync("bash", ["scripts/setup.sh", "--start", "--no-color"], {
      cwd: root, timeout: 5000, encoding: "utf8", env: {
        ...process.env, TMPDIR: root, NODE_OPTIONS: `--require=${preload}`,
        PATH: `${path.join(root, "bin")}${path.delimiter}${process.env.PATH}`,
        TEST_HEALTH: JSON.stringify(body),
      },
    });
  }
  const other = start({ ok: true, ready: true, label: "Other app" });
  assert.equal(other.status, 1, other.stderr);
  assert.match(other.stdout, /not answering as Kibitz/);
  assert.doesNotMatch(other.stdout, /Already running/);
  const kibitz = start({ service: "kibitz", ok: true, ready: true, label: "Stockfish Lite" });
  assert.equal(kibitz.status, 0, kibitz.stderr);
  assert.match(kibitz.stdout, /Already running: Stockfish Lite ready/);
});
