import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSite } from "../scripts/build-site.mjs";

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
    assert.ok(["#review", "#puzzles", "#coach"].includes(url.hash));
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
});
