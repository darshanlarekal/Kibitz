import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const board = "node_modules/cm-chessboard";
const engine = "node_modules/stockfish/bin/stockfish-19-lite-single";
const files = [
  "index.html", "styles.css", "app.js", "pwa.js", "engine.js", "study.js", "hint.js", "assets/mark.svg",
  "kibitz.webmanifest", "assets/kibitz-192.png", "assets/kibitz-512.png", "assets/apple-touch-icon.png",
  "node_modules/chess.js/dist/esm/chess.js", `${engine}.js`, `${engine}.wasm`,
  ...["chessboard.css", "pieces/standard.svg", "extensions/promotion-dialog/promotion-dialog.css",
    "extensions/arrows/arrows.css", "extensions/arrows/arrows.svg", "extensions/markers/markers.css",
    "extensions/markers/markers.svg"].map(file => `${board}/assets/${file}`),
];

const SW_TEMPLATE = `const CACHE = __CACHE__;
const PRECACHE = __PRECACHE__;
const SCOPE = self.registration.scope;
const INDEX = new URL("index.html", SCOPE).href;
const PRECACHE_URLS = PRECACHE.map((path) => new URL(path, SCOPE).href);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith("kibitz-site-") && key !== CACHE)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  if (request.headers.has("range")) return;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(
      caches.open(CACHE)
        .then((cache) => cache.match(INDEX))
        .then((cached) => cached || fetch(request))
    );
    return;
  }

  const key = url.origin + url.pathname;
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(key);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.status === 200 && (response.type === "basic" || response.type === "default")) {
        await cache.put(key, response.clone()).catch(() => {});
      }
      return response;
    })
  );
});
`;

async function collectFiles(dir, prefix = "") {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...await collectFiles(join(dir, entry.name), path));
    } else if (entry.isFile() && path !== "sw.js") {
      files.push(path);
    }
  }
  return files;
}

async function siteVersion(dest, paths) {
  const hash = createHash("sha256");
  hash.update(SW_TEMPLATE);
  for (const path of paths) {
    hash.update(path);
    hash.update("\0");
    hash.update(await readFile(join(dest, path)));
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 12);
}

export async function writeServiceWorker(dest) {
  const paths = (await collectFiles(dest)).sort();
  const version = await siteVersion(dest, paths);
  const source = SW_TEMPLATE
    .replace("__CACHE__", JSON.stringify(`kibitz-site-${version}`))
    .replace("__PRECACHE__", JSON.stringify(paths, null, 2));
  await writeFile(join(dest, "sw.js"), source);
}

export async function buildSite(dest) {
  async function copy(file, target = file) {
    await mkdir(dirname(join(dest, target)), { recursive: true });
    await cp(join(root, file), join(dest, target));
  }
  for (const file of files) await copy(file);
  const index = join(dest, "index.html");
  const html = await readFile(index, "utf8");
  await writeFile(index, html.replace("</footer>", '<a href="./THIRD_PARTY.html">Licenses and source</a></footer>'));
  await cp(join(root, board, "src"), join(dest, board, "src"), {
    recursive: true, filter: src => !/\.[^/\\]+$/.test(src) || src.endsWith(".js"),
  });
  for (const entry of await readdir(join(root, "training"), { withFileTypes: true })) {
    if (entry.isFile() && /^[\w-]+\.(js|css|json)$/.test(entry.name)) await copy(`training/${entry.name}`);
  }
  await copy("LICENSE", "licenses/Kibitz.txt");
  await copy("assets/material-symbols-LICENSE.txt", "licenses/Material-Symbols.txt");
  await copy("training/openings-LICENSE.txt", "licenses/chess-openings.txt");
  await copy("node_modules/chess.js/LICENSE", "licenses/chess.js.txt");
  await copy(`${board}/LICENSE`, "licenses/cm-chessboard.txt");
  await copy("node_modules/stockfish/Copying.txt", "licenses/Stockfish.txt");
  const { version } = JSON.parse(await readFile(join(root, "node_modules/stockfish/package.json")));
  await writeFile(join(dest, ".nojekyll"), "");
  await writeFile(join(dest, "THIRD_PARTY.html"), `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Kibitz · Licenses and source</title>
<style>body{font:1rem/1.6 system-ui,sans-serif;max-width:44rem;margin:auto;padding:2rem;background:#14110c;color:#f1e8d5}a{color:#e8bb66}code{overflow-wrap:anywhere}</style>
<main><a href="./">Back to Kibitz</a><h1>Licenses and source</h1>
<p><a href="https://github.com/darshanlarekal/Kibitz">Kibitz</a> is <a href="licenses/Kibitz.txt">MIT licensed</a>.</p>
<h2>Stockfish Lite</h2>
<p>This site distributes the unmodified single-threaded Lite worker and WebAssembly binary from stockfish@${version}, by the Stockfish developers, Nathan Rugg and Chess.com. <a href="licenses/Stockfish.txt">GNU GPL v3</a>.</p>
<p><a href="https://github.com/nmrugg/stockfish.js/archive/refs/tags/v${version}.tar.gz">Download the corresponding Stockfish.js source</a>. Follow the <a href="https://github.com/nmrugg/stockfish.js/tree/v${version}">build instructions</a> and run <code>npm ci &amp;&amp; npm run build-single-lite</code> with Emscripten. The worker includes the <a href="https://tests.stockfishchess.org/nns?network_name=nn-61e7af4bb97d">Stockfish 19 Lite network</a>.</p>
<h2>Board and opening book</h2>
<p><a href="licenses/chess.js.txt">chess.js (BSD-2-Clause)</a> and <a href="licenses/cm-chessboard.txt">cm-chessboard (MIT)</a>. The unmodified standard piece sprite comes from <a href="https://commons.wikimedia.org/wiki/Category:SVG_chess_pieces/Standard">Wikimedia, Cburnett</a> (<a href="https://creativecommons.org/licenses/by-sa/3.0/">CC BY-SA 3.0</a>).</p>
<p><a href="https://github.com/lichess-org/chess-openings">Lichess chess openings</a> (<a href="licenses/chess-openings.txt">CC0</a>). The Kibitz mark uses the chess knight from Google Material Symbols (<a href="licenses/Material-Symbols.txt">Apache 2.0</a>).</p></main></html>`);
  await writeServiceWorker(dest);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dist = join(root, "dist");
  await mkdir(dist, { recursive: true });
  const staged = await mkdtemp(join(dist, ".site-"));
  try {
    await buildSite(staged);
    await rm(join(dist, "site"), { recursive: true, force: true });
    await rename(staged, join(dist, "site"));
    console.log("Built dist/site");
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
}
