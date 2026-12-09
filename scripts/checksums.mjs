// Hash and verify the exact artifacts selected for upload.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { distDir, readProject } from "./package-utils.mjs";

const options = process.argv.slice(2);
if (options.some((option) => option !== "--signed" && option !== "--verify")) {
  throw new Error("Usage: node scripts/checksums.mjs [--signed] [--verify]");
}
const { manifest } = await readProject();
const version = manifest.version;
const browserPackages = [
  `kibitz-chromium-${version}.zip`,
  `kibitz-firefox-${version}.${options.includes("--signed") ? "xpi" : "zip"}`,
];
const digests = new Map();
for (const name of browserPackages) {
  const data = await readFile(path.join(distDir, name));
  digests.set(name, createHash("sha256").update(data).digest("hex"));
}

const output = path.join(distDir, "SHA256SUMS.txt");
if (options.includes("--verify")) {
  const lines = (await readFile(output, "utf8")).trimEnd().split(/\r?\n/);
  const remaining = new Set(browserPackages);
  for (const line of lines) {
    const [, hash, name] = /^([a-f0-9]{64})  (\S+)$/.exec(line) || [];
    if (!remaining.delete(name)) throw new Error(`Unexpected or duplicate checksum entry: ${line}`);
    if (digests.get(name) !== hash) throw new Error(`Checksum mismatch: ${name}`);
  }
  if (remaining.size) throw new Error(`Missing checksum entries: ${[...remaining].join(", ")}`);
  for (const name of browserPackages) {
    execFileSync("unzip", ["-tq", path.join(distDir, name)], { stdio: "inherit" });
  }
  console.log("Release assets verified.");
} else {
  const lines = [...digests].map(([name, hash]) => `${hash}  ${name}`);
  await writeFile(output, `${lines.join("\n")}\n`);
  console.log(`Checksums: ${path.relative(process.cwd(), output)}`);
}
