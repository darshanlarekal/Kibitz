// Builds the Firefox package from the shared extension runtime.
// The content scripts are shared; only the manifest and package layout differ.
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const extension = path.join(root, "extension");
const dist = path.join(root, "dist");
const out = path.join(dist, "firefox");

const [manifestRaw, packageRaw] = await Promise.all([
  readFile(path.join(extension, "manifest.json"), "utf8"),
  readFile(path.join(root, "package.json"), "utf8"),
]);
const manifest = JSON.parse(manifestRaw);
const pkg = JSON.parse(packageRaw);

if (manifest.version !== pkg.version) {
  throw new Error(`manifest ${manifest.version} does not match package ${pkg.version}`);
}

const firefoxManifest = {
  manifest_version: 3,
  name: manifest.name,
  version: manifest.version,
  description: manifest.description,
  permissions: manifest.permissions,
  background: {
    scripts: ["background.js"],
  },
  action: manifest.action,
  icons: manifest.icons,
  content_scripts: manifest.content_scripts,
  host_permissions: [...new Set([...(manifest.host_permissions || []), "http://127.0.0.1:4173/*"])],
  browser_specific_settings: {
    gecko: {
      id: "kibitz@darshanlarekal.com",
      strict_min_version: "140.0",
      data_collection_permissions: {
        required: ["none"],
      },
    },
  },
};

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

for (const file of ["background.js", "content.js", "chesscom-content.js", "popup.html", "popup.css", "popup.js"]) {
  await cp(path.join(extension, file), path.join(out, file));
}
await cp(path.join(extension, "icons"), path.join(out, "icons"), { recursive: true });
await writeFile(path.join(out, "manifest.json"), `${JSON.stringify(firefoxManifest, null, 2)}\n`);

const zipPath = path.join(dist, `kibitz-firefox-${manifest.version}.zip`);
await rm(zipPath, { force: true });
try {
  execFileSync("zip", ["-qr", zipPath, "."], { cwd: out, stdio: "pipe" });
  console.log(`Firefox package: ${path.relative(root, zipPath)}`);
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
  console.log("zip not found; the Firefox folder is ready for temporary loading.");
}

console.log(`Firefox folder: ${path.relative(root, out)}`);
