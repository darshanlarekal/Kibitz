// Builds the Chromium package from the shared extension runtime.
import path from "node:path";
import { distDir, readProject, stage, zipDir } from "./package-utils.mjs";

const { manifest } = await readProject();
const out = path.join(distDir, "chromium");

await stage(out, manifest);
const zipPath = await zipDir(out, `kibitz-chromium-${manifest.version}.zip`);

console.log(`Chromium folder: ${path.relative(process.cwd(), out)}`);
if (zipPath) console.log(`Chromium package: ${path.relative(process.cwd(), zipPath)}`);
