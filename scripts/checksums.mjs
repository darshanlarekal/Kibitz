// Writes SHA256SUMS.txt for the browser packages in dist/.
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { distDir, readProject } from "./package-utils.mjs";

const { manifest } = await readProject();
const names = (await readdir(distDir))
  .filter((name) => {
    if (!/^kibitz-(chromium|firefox)-.+\.(zip|xpi)$/.test(name)) return false;
    return name.includes(`-${manifest.version}.`) || name.includes(`-${manifest.version}-`);
  })
  .sort();

if (!names.length) {
  throw new Error("No browser packages found in dist/. Run npm run build:packages first.");
}

const lines = [];
for (const name of names) {
  const data = await readFile(path.join(distDir, name));
  const hash = createHash("sha256").update(data).digest("hex");
  lines.push(`${hash}  ${name}`);
}

const output = path.join(distDir, "SHA256SUMS.txt");
await writeFile(output, `${lines.join("\n")}\n`);
console.log(`Checksums: ${path.relative(process.cwd(), output)}`);
for (const line of lines) console.log(line);
