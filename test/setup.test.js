import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("Doctor and standard setup enforce the same Node minimum", { skip: process.platform === "win32" }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "kibitz-node-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "scripts"));
  await cp(new URL("../scripts/setup.sh", import.meta.url), path.join(root, "scripts/setup.sh"));
  await writeFile(path.join(root, "package.json"), "{}");
  await writeFile(path.join(root, "npm"), '#!/bin/sh\n[ "$1" = -v ] && echo 9.0.0\n', { mode: 0o755 });
  await writeFile(path.join(root, "node"), `#!/bin/sh
case "$1" in
  -v) echo "$TEST_VERSION" ;;
  -p) version=\${TEST_VERSION#v}; echo "\${version%%.*}" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  const run = (version, mode) => spawnSync("bash", ["scripts/setup.sh", mode, "--no-color"], {
    cwd: root, timeout: 5000, encoding: "utf8",
    env: { ...process.env, TMPDIR: root, PATH: `${root}:${process.env.PATH}`, TEST_VERSION: version },
  });
  for (const mode of ["--verify", "--standard"]) {
    const old = run("v16.20.2", mode);
    assert.equal(old.status, 1, old.stderr);
    assert.match(old.stdout, /Node v16\.20\.2 is too old\. Node 18 or newer is required/);
    assert.doesNotMatch(old.stdout, /Core looks healthy/);
  }
  const minimum = run("v18.0.0", "--verify");
  assert.equal(minimum.status, 0, minimum.stderr);
  assert.match(minimum.stdout, /Node v18\.0\.0/);
  assert.match(minimum.stdout, /Core looks healthy/);
});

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
