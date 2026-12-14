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
