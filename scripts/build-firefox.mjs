// Builds the Firefox package from the shared extension runtime.
import path from "node:path";
import { FIREFOX_GECKO_ID, distDir, readProject, stage, zipDir } from "./package-utils.mjs";

const { manifest } = await readProject();
const out = path.join(distDir, "firefox");
const firefoxManifest = {
  ...manifest,
  background: {
    scripts: ["background.js"],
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

await stage(out, firefoxManifest);
const zipPath = await zipDir(out, `kibitz-firefox-${manifest.version}.zip`);

console.log(`Firefox folder: ${path.relative(process.cwd(), out)}`);
if (zipPath) console.log(`Firefox package: ${path.relative(process.cwd(), zipPath)}`);
