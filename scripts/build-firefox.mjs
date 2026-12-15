// Builds the Firefox package from the shared extension runtime.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FIREFOX_GECKO_ID, distDir, readProject, stage, zipDir } from "./package-utils.mjs";

export function buildFirefoxManifest(manifest) {
  const firefoxManifest = {
    ...manifest,
    permissions: manifest.permissions.filter((permission) => permission !== "offscreen"),
    background: {
      scripts: ["engine-runtime.js", "engine-host.js", "background.js"],
    },
    browser_specific_settings: {
      gecko: {
        id: FIREFOX_GECKO_ID,
        strict_min_version: "140.0",
        data_collection_permissions: {
          required: ["none"],
        },
      },
      gecko_android: {
        strict_min_version: "142.0",
      },
    },
  };
  delete firefoxManifest.minimum_chrome_version;
  return firefoxManifest;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { manifest } = await readProject();
  const out = path.join(distDir, "firefox");
  await stage(out, buildFirefoxManifest(manifest));
  const zipPath = await zipDir(out, `kibitz-firefox-${manifest.version}.zip`);

  console.log(`Firefox folder: ${path.relative(process.cwd(), out)}`);
  if (zipPath) console.log(`Firefox package: ${path.relative(process.cwd(), zipPath)}`);
}
