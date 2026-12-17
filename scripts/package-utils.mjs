// Shared helpers for the Chromium and Firefox release packages.
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const root = path.dirname(here);
export const extensionDir = path.join(root, "extension");
export const distDir = path.join(root, "dist");
export const FIREFOX_GECKO_ID = "kibitz@darshanlarekal.com";

const RUNTIME_FILES = [
  "background.js",
  "content.js",
  "chesscom-content.js",
  "engine-runtime.js",
  "engine-host.js",
  "offscreen.html",
  "offscreen.js",
  "opening-guide.js",
  "popup.html",
  "popup.css",
  "popup.js",
  "diagnostics.js",
];

const ENGINE_ASSETS = [
  "stockfish-19-lite-single.js",
  "stockfish-19-lite-single.wasm",
];

export async function readProject() {
  const [manifestRaw, packageRaw] = await Promise.all([
    readFile(path.join(extensionDir, "manifest.json"), "utf8"),
    readFile(path.join(root, "package.json"), "utf8"),
  ]);
  const manifest = JSON.parse(manifestRaw);
  const pkg = JSON.parse(packageRaw);
  if (manifest.version !== pkg.version) {
    throw new Error(`manifest ${manifest.version} does not match package ${pkg.version}`);
  }
  return { manifest, pkg };
}

let openingBookPromise = null;

export async function openingBookText() {
  if (!openingBookPromise) {
    openingBookPromise = (async () => {
      const [{ OPENING_BOOK_TSV }, { Chess }] = await Promise.all([
        import("../training/openings-data.js"),
        import("chess.js"),
      ]);
      const rows = [];
      for (const row of OPENING_BOOK_TSV.split("\n")) {
        if (!row) continue;
        const [eco, name, movesText, position] = row.split("\t");
        const moves = movesText.split(" ");
        const chess = new Chess();
        const ucis = moves.map((san) => {
          const move = chess.move(san, { strict: true });
          if (!move) throw new Error(`Illegal opening book move ${san} in ${name}`);
          return `${move.from}${move.to}${move.promotion ?? ""}`;
        });
        rows.push([eco, name, movesText, position, ucis.join(" ")].join("\t"));
      }
      return `${rows.join("\n")}\n`;
    })().catch((error) => {
      openingBookPromise = null;
      throw error;
    });
  }
  return openingBookPromise;
}

export async function stage(out, manifest) {
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  for (const file of RUNTIME_FILES) {
    await cp(path.join(extensionDir, file), path.join(out, file));
  }
  const engineOut = path.join(out, "engine");
  await mkdir(engineOut, { recursive: true });
  for (const file of ENGINE_ASSETS) {
    await cp(path.join(root, "node_modules", "stockfish", "bin", file), path.join(engineOut, file));
  }
  await cp(path.join(extensionDir, "icons"), path.join(out, "icons"), { recursive: true });
  for (const notice of ["LICENSE", "THIRD_PARTY.md"]) await cp(path.join(root, notice), path.join(out, notice));
  await cp(path.join(root, "node_modules", "stockfish", "Copying.txt"), path.join(out, "Stockfish-LICENSE.txt"));
  await cp(path.join(root, "node_modules", "chess.js", "LICENSE"), path.join(out, "CHESSJS-LICENSE.txt"));
  await cp(path.join(root, "training", "openings-LICENSE.txt"), path.join(out, "OPENINGS-LICENSE.txt"));
  await writeFile(path.join(out, "openings-book.tsv"), await openingBookText());
  await writeFile(path.join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

export async function zipDir(out, name) {
  const zipPath = path.join(distDir, name);
  await rm(zipPath, { force: true });
  try {
    execFileSync("zip", ["-qr", zipPath, "."], { cwd: out, stdio: "pipe" });
    return zipPath;
  } catch (error) {
    if (error?.code === "ENOENT") {
      console.log(`zip not found; ${path.relative(root, out)} is ready as a folder.`);
      return null;
    }
    throw error;
  }
}
