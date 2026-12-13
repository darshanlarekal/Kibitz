import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkpointPath, checkpoints, lc0Revision, maia3Revision, networks, openblas, weightsRevision } from "./engine-pins.js";

const engines = fileURLToPath(new URL("../engines/", import.meta.url));
const install = process.argv[3] === "--install";

async function verify(file, expected) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (hash.digest("hex") !== expected) throw new Error(`SHA-256 mismatch: ${file}`);
}

async function download(url, file, digest) {
  execFileSync("curl", ["--proto", "=https", "-fsSL", "-o", file, url], { stdio: "inherit" });
  await verify(file, digest);
}

async function checkOpenblas() {
  const deps = path.join(engines, "deps");
  const library = path.join(deps, "usr/lib/libopenblas.so.0");
  if (install && !existsSync(library)) {
    const temp = mkdtempSync(path.join(deps, ".openblas-"));
    try {
      const file = path.join(temp, openblas.filename);
      await download(`https://archive.archlinux.org/packages/o/openblas/${openblas.filename}`, file, openblas.sha256);
      execFileSync("bsdtar", ["-xf", file, "-C", deps], { stdio: "inherit" });
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }
  await verify(library, openblas.library);
  console.log(`OpenBLAS: ${openblas.filename}`);
}

function checkLc0() {
  const cwd = path.join(engines, "lc0");
  const actual = execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
  if (actual !== lc0Revision) throw new Error(`lc0 revision ${actual}, expected ${lc0Revision}`);
  execFileSync("git", ["diff", "--exit-code", "--no-ext-diff", "--stat", "HEAD", "--"], { cwd, stdio: "inherit" });
  console.log(`lc0: ${actual}`);
}

async function checkNetworks() {
  const dir = path.join(engines, "maia");
  for (const [name, digest] of Object.entries(networks)) {
    const filename = `${name}.pb.gz`;
    const file = path.join(dir, filename);
    if (install && !existsSync(file)) {
      const temp = mkdtempSync(path.join(dir, ".network-"));
      try {
        const staged = path.join(temp, filename);
        await download(`https://raw.githubusercontent.com/CSSLab/maia-chess/${weightsRevision}/maia_weights/${filename}`, staged, digest);
        renameSync(staged, file);
      } finally {
        rmSync(temp, { recursive: true, force: true });
      }
    } else {
      await verify(file, digest);
    }
  }
  console.log(`Maia 1: ${Object.keys(networks).length} networks at ${weightsRevision}`);
}

async function checkMaia3() {
  const bin = path.join(engines, "maia3-venv/bin");
  const home = path.join(engines, "maia3-hf");
  const metadata = execFileSync(path.join(bin, "python"), ["-I", "-c",
    'from importlib.metadata import distribution; print(distribution("maia3").read_text("direct_url.json"))',
  ], { encoding: "utf8" });
  const actual = JSON.parse(metadata).vcs_info?.commit_id;
  if (actual !== maia3Revision) throw new Error(`maia3 revision ${actual}, expected ${maia3Revision}`);
  console.log(`maia3: ${actual}`);
  for (const [name, { revision, sha256 }] of Object.entries(checkpoints)) {
    const file = checkpointPath(home, name);
    if (install && !existsSync(file)) {
      execFileSync(path.join(bin, "maia3-cache"), ["--model", name, "--revision", revision, "--cache-dir", path.join(home, "hub")], {
        env: { ...process.env, HF_HOME: home }, stdio: "inherit",
      });
    }
    await verify(file, sha256);
    console.log(`${name}: ${revision}`);
  }
}

try {
  switch (process.argv[2]) {
    case "lc0": checkLc0(); break;
    case "openblas": await checkOpenblas(); break;
    case "maia1": checkLc0(); await checkOpenblas(); await checkNetworks(); break;
    case "maia3": await checkMaia3(); break;
    case "maia3-revision": console.log(maia3Revision); break;
    case "versions":
      if (process.argv[3] === "maia1") {
        console.log(`lc0: ${lc0Revision}; OpenBLAS: ${openblas.filename}`);
        console.log(`Maia 1 networks: ${weightsRevision}`);
      } else {
        console.log(`maia3: ${maia3Revision}`);
        for (const [name, { revision }] of Object.entries(checkpoints)) console.log(`${name}: ${revision}`);
      }
      break;
    default: throw new Error("Unknown engine asset command");
  }
} catch (error) {
  console.error(`Engine verification failed: ${error.message}`);
  process.exitCode = 1;
}
