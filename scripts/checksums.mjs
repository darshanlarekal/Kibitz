// Hash and verify the exact artifacts selected for upload.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { FIREFOX_GECKO_ID, distDir, readProject } from "./package-utils.mjs";

const options = process.argv.slice(2);
if (options.some((option) => option !== "--signed" && option !== "--verify")) {
  throw new Error("Usage: node scripts/checksums.mjs [--signed] [--verify]");
}
const signed = options.includes("--signed");
const { manifest } = await readProject();
const version = manifest.version;
const chromiumPackage = `kibitz-chromium-${version}.zip`;
const firefoxPackage = `kibitz-firefox-${version}.${signed ? "xpi" : "zip"}`;
const browserPackages = [chromiumPackage, firefoxPackage];
const digests = new Map();
for (const name of browserPackages) {
  const data = await readFile(path.join(distDir, name));
  digests.set(name, createHash("sha256").update(data).digest("hex"));
}

function verifyPackageIdentity(name) {
  const archive = path.join(distDir, name);
  const raw = execFileSync("unzip", ["-p", archive, "manifest.json"], { encoding: "utf8" });
  const metadata = JSON.parse(raw);
  if (metadata.name !== manifest.name) throw new Error(`${name} is not a ${manifest.name} package`);
  if (metadata.version !== version) {
    throw new Error(`${name} contains version ${metadata.version ?? "unknown"}, expected ${version}`);
  }
  const { background, browser_specific_settings: settings } = metadata;
  if (name === chromiumPackage) {
    if (background?.service_worker !== manifest.background.service_worker || background.scripts || settings?.gecko) {
      throw new Error(`${name} is not a Chromium package`);
    }
    return;
  }
  if (!Array.isArray(background?.scripts) || !background.scripts.includes("background.js") || background.service_worker) {
    throw new Error(`${name} is not a Firefox package`);
  }
  if (settings?.gecko?.id !== FIREFOX_GECKO_ID) throw new Error(`${name} is not the Kibitz Firefox package`);
  if (!signed) return;

  // Check the AMO archive layout. Firefox verifies the actual signature at install time.
  const entries = execFileSync("unzip", ["-Z1", archive], { encoding: "utf8" }).split(/\r?\n/);
  const pkcs7 = ["manifest.mf", "mozilla.sf", "mozilla.rsa"].every(file => entries.includes(`META-INF/${file}`));
  const cose = entries.includes("META-INF/cose.manifest") && entries.includes("META-INF/cose.sig");
  if (!pkcs7 && !cose) throw new Error(`${name} has no complete AMO signature entries`);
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
    verifyPackageIdentity(name);
  }
  console.log("Release assets verified.");
} else {
  const lines = [...digests].map(([name, hash]) => `${hash}  ${name}`);
  await writeFile(output, `${lines.join("\n")}\n`);
  console.log(`Checksums: ${path.relative(process.cwd(), output)}`);
}
