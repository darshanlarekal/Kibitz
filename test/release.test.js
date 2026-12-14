import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { FIREFOX_GECKO_ID } from "../scripts/package-utils.mjs";

const haveZip = !spawnSync("zip", ["-v"]).error && !spawnSync("unzip", ["-v"]).error;
const version = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")).version;
const chromium = `kibitz-chromium-${version}.zip`;
const firefox = `kibitz-firefox-${version}.zip`;
const signed = `kibitz-firefox-${version}.xpi`;
const chromiumManifest = JSON.parse(await readFile(new URL("../extension/manifest.json", import.meta.url), "utf8"));
const firefoxManifest = {
  ...chromiumManifest,
  background: { scripts: ["background.js"] },
  browser_specific_settings: { gecko: { id: FIREFOX_GECKO_ID, strict_min_version: "140.0" } },
};
delete firefoxManifest.minimum_chrome_version;

async function pack(root, name, extensionManifest, files = {}) {
  const dir = await mkdtemp(path.join(root, "pack-"));
  const contents = {
    "manifest.json": `${JSON.stringify(extensionManifest, null, 2)}\n`,
    "background.js": "",
    ...files,
  };
  for (const [file, content] of Object.entries(contents)) {
    const target = path.join(dir, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  await rm(path.join(root, "dist", name), { force: true });
  const zip = spawnSync("zip", ["-qr", path.join(root, "dist", name), "."], { cwd: dir });
  assert.equal(zip.status, 0, zip.stderr?.toString());
}

async function setup(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "kibitz-release-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const dir of ["scripts", "dist", "extension", "bin"]) await mkdir(path.join(root, dir));
  for (const file of ["package.json", "extension/manifest.json", "scripts/package-utils.mjs", "scripts/checksums.mjs", "scripts/sign-firefox.sh"]) {
    await cp(new URL(`../${file}`, import.meta.url), path.join(root, file));
  }
  await pack(root, chromium, chromiumManifest);
  await pack(root, firefox, firefoxManifest);
  await pack(root, signed, firefoxManifest, {
    "META-INF/manifest.mf": "Manifest-Version: 1.0\n",
    "META-INF/mozilla.sf": "Signature-Version: 1.0\n",
    "META-INF/mozilla.rsa": "Fixture PKCS#7 signature\n",
  });
  return root;
}

const checksums = (root, options = []) => spawnSync(process.execPath, ["scripts/checksums.mjs", ...options], {
  cwd: root, encoding: "utf8",
});

test("signed checksums exclude unsigned builds; verification rejects wrong, duplicate, missing, or damaged assets", { skip: !haveZip }, async (t) => {
  const root = await setup(t);
  const sumPath = path.join(root, "dist/SHA256SUMS.txt");
  const refresh = () => assert.equal(checksums(root, ["--signed"]).status, 0);
  const verify = () => checksums(root, ["--signed", "--verify"]);
  refresh();
  const sums = await readFile(sumPath, "utf8");
  assert.deepEqual(sums.trim().split("\n").map((line) => line.split("  ")[1]), [chromium, signed]);
  assert.equal(verify().status, 0);

  for (const badSums of [sums + sums, sums.replace(signed, "kibitz-firefox-0.0.0.xpi"), sums.split("\n")[0] + "\n"]) {
    await writeFile(sumPath, badSums);
    assert.notEqual(verify().status, 0);
  }
  await writeFile(sumPath, sums);
  const artifact = path.join(root, "dist", signed);
  const original = await readFile(artifact);
  await writeFile(artifact, original.subarray(0, original.length - 20));
  assert.match(verify().stderr, /Checksum mismatch/);
  refresh();
  assert.notEqual(verify().status, 0, "matching hashes do not make a truncated zip valid");
  await rm(artifact);
  assert.notEqual(verify().status, 0);
});

test("verification rejects stale, wrong-browser, and unsigned archives after refreshing checksums", { skip: !haveZip }, async (t) => {
  const root = await setup(t);
  const dist = path.join(root, "dist");
  const refresh = (options = ["--signed"]) => assert.equal(checksums(root, options).status, 0);
  const verify = (options = ["--signed", "--verify"]) => checksums(root, options);
  refresh();
  assert.equal(verify().status, 0);

  await cp(path.join(dist, chromium), path.join(dist, signed));
  refresh();
  assert.match(verify().stderr, /is not a Firefox package/);

  await cp(path.join(dist, firefox), path.join(dist, signed));
  refresh();
  assert.match(verify().stderr, /no complete AMO signature entries/);

  await pack(root, signed, firefoxManifest, { "META-INF/manifest.mf": "Manifest-Version: 1.0\n" });
  refresh();
  assert.match(verify().stderr, /no complete AMO signature entries/);

  const cose = { "META-INF/cose.manifest": "Manifest-Version: 1.0\n", "META-INF/cose.sig": "COSE fixture" };
  await pack(root, signed, firefoxManifest, cose);
  refresh();
  assert.equal(verify().status, 0);
  await pack(root, signed, { ...firefoxManifest, browser_specific_settings: { gecko: { id: "other@example.org" } } }, cose);
  refresh();
  assert.match(verify().stderr, /not the Kibitz Firefox package/);

  await pack(root, signed, { ...firefoxManifest, version: "0.0.0" }, cose);
  refresh();
  assert.match(verify().stderr, /contains version 0\.0\.0, expected/);

  refresh([]);
  assert.equal(verify(["--verify"]).status, 0);
  await cp(path.join(dist, firefox), path.join(dist, chromium));
  refresh([]);
  assert.match(verify(["--verify"]).stderr, /is not a Chromium package/);

  await pack(root, chromium, { ...chromiumManifest, name: "Different extension" });
  refresh([]);
  assert.match(verify(["--verify"]).stderr, /is not a Kibitz package/);
});

test("failed AMO submissions preserve the same-version XPI and all other signed builds", { skip: !haveZip || process.platform === "win32" }, async (t) => {
  const root = await setup(t);
  const oldVersion = "kibitz-firefox-0.0.0.xpi";
  const before = new Map();
  await cp(path.join(root, "dist", signed), path.join(root, "dist", oldVersion));
  for (const name of [signed, oldVersion]) before.set(name, await readFile(path.join(root, "dist", name)));
  await writeFile(path.join(root, "bin/npm"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  await writeFile(path.join(root, "bin/npx"), "#!/bin/sh\nexit 2\n", { mode: 0o755 });
  const result = spawnSync("bash", ["scripts/sign-firefox.sh"], {
    cwd: root, encoding: "utf8", env: {
      ...process.env, PATH: `${path.join(root, "bin")}${path.delimiter}${process.env.PATH}`,
      WEB_EXT_API_KEY: "fixture-key", WEB_EXT_API_SECRET: "fixture-secret",
    },
  });
  assert.equal(result.status, 2, result.stderr);
  for (const [name, expected] of before) assert.deepEqual(await readFile(path.join(root, "dist", name)), expected);
  assert.equal((await readdir(path.join(root, "dist"))).some((name) => name.startsWith(".firefox-sign.")), false);
});
