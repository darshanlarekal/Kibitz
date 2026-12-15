import test from "node:test";
import assert from "node:assert/strict";
import { appendFile, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSite, writeServiceWorker } from "../scripts/build-site.mjs";

async function collectFiles(dir, prefix = "") {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...await collectFiles(join(dir, entry.name), path));
    else if (entry.isFile()) out.push(path);
  }
  return out.sort();
}

test("the Pages package works under a repository path and excludes server and extension code", async t => {
  const dest = await mkdtemp(join(tmpdir(), "kibitz-site-"));
  t.after(() => rm(dest, { recursive: true, force: true }));
  await buildSite(dest);
  const check = async path => {
    const url = new URL(path, "https://example.org/Kibitz/");
    assert.equal(url.origin, "https://example.org");
    assert.ok(url.pathname.startsWith("/Kibitz/"), path);
    assert.ok((await stat(join(dest, url.pathname.slice(8)))).isFile(), path);
  };
  const html = await readFile(join(dest, "index.html"), "utf8");
  for (const [, ref] of html.matchAll(/<(?:img|script|link) [^>]*?(?:src|href)="([^"]+)"/g)) await check(ref);
  const manifestPath = html.match(/<link rel="manifest" href="([^"]+)"/)[1];
  const manifest = JSON.parse(await readFile(join(dest, manifestPath), "utf8"));
  const root = new URL("https://example.org/Kibitz/");
  const base = new URL(manifestPath, root);
  assert.equal(new URL(manifest.start_url, base).href, root.href);
  assert.equal(new URL(manifest.scope, base).href, root.href);
  for (const shortcut of manifest.shortcuts) {
    const url = new URL(shortcut.url, base);
    assert.ok(["#review", "#puzzles", "#coach", "#play"].includes(url.hash));
    url.hash = "";
    assert.equal(url.href, root.href);
  }
  for (const size of [192, 512]) {
    const icon = manifest.icons.find(icon => icon.sizes === `${size}x${size}`);
    await check(icon.src);
    const data = await readFile(join(dest, icon.src));
    assert.equal(data.readUInt32BE(16), size);
    assert.equal(data.readUInt32BE(20), size);
  }
  const map = JSON.parse(html.match(/<script type="importmap">([^<]+)<\/script>/)[1]);
  for (const ref of Object.values(map.imports)) await check(ref);
  await check(html.match(/href="([^"]+)">Licenses and source/)[1]);
  const notices = await readFile(join(dest, "THIRD_PARTY.html"), "utf8");
  for (const [, ref] of notices.matchAll(/href="(licenses\/[^"]+)"/g)) await check(ref);
  const bin = join(dest, "node_modules/stockfish/bin");
  assert.deepEqual((await readdir(bin)).sort(), ["stockfish-19-lite-single.js", "stockfish-19-lite-single.wasm"]);
  assert.ok(WebAssembly.validate(await readFile(join(bin, "stockfish-19-lite-single.wasm"))));
  for (const file of ["server.js", "engines", "extension", "coach.js", "test", ".git", "node_modules/stockfish/index.js"]) {
    await assert.rejects(stat(join(dest, file)), { code: "ENOENT" });
  }
  assert.match(html, /<script type="module" src="\.\/pwa\.js"><\/script>/);
  assert.match(html, /id="install-app"[^>]*hidden/);
  assert.match(html, /id="offline-ready"[^>]*hidden/);
  assert.match(manifest.description, /offline/i);
  assert.deepEqual(manifest.shortcuts.find(shortcut => shortcut.url === "./#play")?.name, "Play Stockfish");
  await stat(join(dest, "sw.js"));
});

test("the built site ships an offline service worker covering the shell and engine", async t => {
  const dest = await mkdtemp(join(tmpdir(), "kibitz-pwa-"));
  t.after(() => rm(dest, { recursive: true, force: true }));
  await buildSite(dest);

  const sw = await readFile(join(dest, "sw.js"), "utf8");
  const cacheName = JSON.parse(sw.match(/const CACHE = ("[^"]+");/)[1]);
  assert.match(cacheName, /^kibitz-site-[0-9a-f]{12}$/);
  const precacheSource = sw.match(/const PRECACHE = (\[[\s\S]*?\]);/)[1];
  const precache = JSON.parse(precacheSource);
  assert.deepEqual(precache, [...precache].sort());
  assert.equal(new Set(precache).size, precache.length);

  for (const required of [
    "index.html", "app.js", "pwa.js", "styles.css", "kibitz.webmanifest", "THIRD_PARTY.html",
    "training/openings-data.js", "training/tools.css",
    "node_modules/chess.js/dist/esm/chess.js",
    "node_modules/cm-chessboard/src/Chessboard.js",
    "node_modules/cm-chessboard/assets/chessboard.css",
    "node_modules/stockfish/bin/stockfish-19-lite-single.js",
    "node_modules/stockfish/bin/stockfish-19-lite-single.wasm",
  ]) {
    assert.ok(precache.includes(required), required);
  }
  assert.ok(precache.some(path => path.startsWith("licenses/")));

  const staged = (await collectFiles(dest)).filter(path => path !== "sw.js");
  assert.deepEqual(precache, staged);
  assert.ok(!precache.includes("sw.js"));
  assert.ok(!precache.includes(".nojekyll"));
  assert.ok(!precache.some(path => path.split("/").some(part => part.startsWith("."))));
  assert.ok((await stat(join(dest, ".nojekyll"))).isFile());
  for (const path of precache) {
    assert.ok(!path.startsWith("/"), path);
    assert.ok(!path.includes(".."), path);
    assert.ok(!/^[a-z]+:/i.test(path), path);
    assert.ok((await stat(join(dest, path))).isFile(), path);
  }

  assert.match(sw, /self\.registration\.scope/);
  assert.match(sw, /cache\.addAll\(PRECACHE_URLS\)/);
  assert.match(sw, /self\.clients\.claim\(\)/);
  assert.match(sw, /request\.method !== "GET"/);
  assert.match(sw, /request\.mode === "navigate"/);
  assert.match(sw, /url\.origin !== self\.location\.origin/);
  assert.match(sw, /response\.status === 200/);
  assert.doesNotMatch(sw, /\/Kibitz\//);
  assert.doesNotMatch(sw, /https?:\/\//);
});

test("the service worker cache version is deterministic and tracks site content", async t => {
  const first = await mkdtemp(join(tmpdir(), "kibitz-pwa-a-"));
  const second = await mkdtemp(join(tmpdir(), "kibitz-pwa-b-"));
  t.after(() => rm(first, { recursive: true, force: true }));
  t.after(() => rm(second, { recursive: true, force: true }));
  await buildSite(first);
  await buildSite(second);
  const cacheName = async dir => JSON.parse(
    (await readFile(join(dir, "sw.js"), "utf8")).match(/const CACHE = ("[^"]+");/)[1]
  );
  assert.equal(await cacheName(first), await cacheName(second));

  await appendFile(join(first, "app.js"), "\n// offline cache version change\n");
  await writeServiceWorker(first);
  const changed = await cacheName(first);
  assert.notEqual(changed, await cacheName(second));
  assert.match(changed, /^kibitz-site-[0-9a-f]{12}$/);
  const sw = await readFile(join(first, "sw.js"), "utf8");
  const precache = JSON.parse(sw.match(/const PRECACHE = (\[[\s\S]*?\]);/)[1]);
  assert.ok(precache.includes("app.js"));
  assert.ok(!precache.includes("sw.js"));
});

test("pwa.js registers the worker and keeps install and offline claims tied to browser signals", async () => {
  const { initPwa } = await import("../pwa.js");
  const element = () => ({
    hidden: true,
    disabled: false,
    handlers: new Map(),
    addEventListener(type, handler) { this.handlers.set(type, handler); },
  });
  const install = element();
  const offline = element();
  const doc = {
    getElementById(id) {
      return id === "install-app" ? install : id === "offline-ready" ? offline : null;
    },
  };
  const listeners = new Map();
  const win = { addEventListener(type, handler) { listeners.set(type, handler); } };
  let registered = null;
  let resolveReady;
  const ready = new Promise(resolve => { resolveReady = resolve; });
  const nav = {
    serviceWorker: {
      register: async (script, options) => {
        registered = { script: script.href, scope: options.scope };
        return {};
      },
      ready,
    },
  };

  const pending = initPwa({ win, nav, doc });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(registered, {
    script: new URL("../sw.js", import.meta.url).href,
    scope: new URL("../", import.meta.url).href,
  });
  assert.equal(install.hidden, true);
  assert.equal(offline.hidden, true);

  let prevented = false;
  let prompts = 0;
  listeners.get("beforeinstallprompt")({
    preventDefault() { prevented = true; },
    async prompt() { prompts += 1; },
    userChoice: Promise.resolve({ outcome: "accepted" }),
  });
  assert.equal(prevented, true);
  assert.equal(install.hidden, false);

  await install.handlers.get("click")();
  assert.equal(prompts, 1);
  assert.equal(install.hidden, true);

  resolveReady({ active: true });
  await pending;
  assert.equal(offline.hidden, false);

  listeners.get("appinstalled")();
  assert.equal(install.hidden, true);

  const failedOffline = element();
  const failed = await initPwa({
    win: { addEventListener() {} },
    nav: {
      serviceWorker: {
        register: async () => { throw new Error("blocked"); },
        ready: Promise.resolve({}),
      },
    },
    doc: { getElementById(id) { return id === "offline-ready" ? failedOffline : null; } },
  });
  assert.equal(failed, null);
  assert.equal(failedOffline.hidden, true);
});
