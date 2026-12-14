import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const linux = { skip: process.platform !== "linux" };
const digest = (body) => createHash("sha256").update(body).digest("hex");

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "kibitz assets "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = (name) => path.join(root, name);
  const script = async (name, body) => writeFile(file(name), `#!/bin/sh\nset -eu\n${body}\n`, { mode: 0o755 });
  for (const dir of ["bin", "scripts", "engines/lc0", "engines/deps/usr/lib", "engines/maia", "engines/maia3-venv/bin"]) {
    await mkdir(file(dir), { recursive: true });
  }
  for (const name of ["engine-assets.mjs", "setup-maia3.sh"]) {
    await cp(new URL(`../scripts/${name}`, import.meta.url), file(`scripts/${name}`));
  }
  await writeFile(file("package.json"), '{"type":"module"}');
  await writeFile(file("scripts/engine-pins.js"), `
    export const lc0Revision = "lc0-pin", weightsRevision = "network-pin", maia3Revision = "python-pin";
    export const openblas = { filename: "test.zst", sha256: "${digest("archive")}", library: "${digest("library")}" };
    export const networks = { "maia-1500": "${digest("network")}" };
    export const checkpoints = { "maia3-5m": { revision: "model-pin", sha256: "${digest("model")}" } };
    export const checkpointPath = (home, model) => home + "/" + model + ".pt";
  `);
  await script("bin/git", 'echo "$COMMIT"');
  await script("bin/curl", 'while [ "$1" != -o ]; do shift; done; printf %s "$DOWNLOAD" > "$2"');
  await script("bin/bsdtar", 'touch extracted');
  function run(args, env = {}) {
    return spawnSync(args[0], args.slice(1), {
      cwd: root, encoding: "utf8", timeout: 5000,
      env: { ...process.env, PATH: `${file("bin")}:${process.env.PATH}`, COMMIT: "lc0-pin", ...env },
    });
  }
  const check = (target, env) => run([process.execPath, "scripts/engine-assets.mjs", target, "--install"], env);
  return { file, script, run, check };
}

test("a corrupt archive is rejected before extraction, and a wrong lc0 checkout fails", linux, async (t) => {
  const { check, file } = await fixture(t);
  const bad = check("openblas", { DOWNLOAD: "truncated" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /SHA-256 mismatch/);
  await assert.rejects(readFile(file("extracted")), { code: "ENOENT" });
  const checkout = check("lc0", { COMMIT: "other" });
  assert.equal(checkout.status, 1);
  assert.match(checkout.stderr, /lc0 revision other, expected lc0-pin/);
});

test("only verified weights are published, and an altered local file is not overwritten", linux, async (t) => {
  const { check, file } = await fixture(t);
  await writeFile(file("engines/deps/usr/lib/libopenblas.so.0"), "library");
  const weights = file("engines/maia/maia-1500.pb.gz");
  assert.equal(check("maia1", { DOWNLOAD: "wrong" }).status, 1);
  assert.deepEqual(await readdir(file("engines/maia")), []);
  assert.equal(check("maia1", { DOWNLOAD: "network" }).status, 0);
  assert.equal(await readFile(weights, "utf8"), "network");
  assert.equal(check("maia1", { DOWNLOAD: "offline" }).status, 0);
  await writeFile(weights, "changed");
  assert.equal(check("maia1", { DOWNLOAD: "network" }).status, 1);
  assert.equal(await readFile(weights, "utf8"), "changed");
});

test("a mismatched Maia 3 checkout or checkpoint never marks an install ready", linux, async (t) => {
  const { file, script, run } = await fixture(t);
  await script("bin/uv", 'case "$*" in *torch|*maia3.git@python-pin) exit 0;; *) exit 1;; esac');
  await script("engines/maia3-venv/bin/python", `printf '{"vcs_info":{"commit_id":"%s"}}' "$REVISION"`);
  await script("engines/maia3-venv/bin/maia3-cache", `
    [ "$3" = "--revision" ] && [ "$4" = "model-pin" ] || exit 1
    printf %s "$DOWNLOAD" > "$HF_HOME/$2.pt"`);
  const setup = (revision, body) => run(["bash", "scripts/setup-maia3.sh"], { REVISION: revision, DOWNLOAD: body });
  const marker = file("engines/maia3.ready");
  assert.equal(setup("other", "model").status, 1);
  await assert.rejects(readFile(marker), { code: "ENOENT" });
  const bad = setup("python-pin", "incomplete");
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /SHA-256 mismatch/);
  await assert.rejects(readFile(marker), { code: "ENOENT" });
  await rm(file("engines/maia3-hf/maia3-5m.pt"));
  const installed = setup("python-pin", "model");
  assert.equal(installed.status, 0, installed.stderr);
  assert.equal(await readFile(marker, "utf8"), "");
  await writeFile(file("engines/maia3-hf/maia3-5m.pt"), "modified");
  assert.equal(setup("python-pin", "model").status, 1);
  await assert.rejects(readFile(marker), { code: "ENOENT" });
});
