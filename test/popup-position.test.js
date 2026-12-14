import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

class Control extends EventTarget {
  options = [];
  attributes = new Map();
  setAttribute(key, value) { this.attributes.set(key, value); }
  hasAttribute(key) { return this.attributes.has(key); }
  removeAttribute(key) { this.attributes.delete(key); }
  append(option) { this.options.push(option); }
  add(option) { this.append(option); }
  querySelector() { return null; }
  click() { this.dispatchEvent(new Event("click")); }
}

async function mountPopup(t) {
  const controls = new Map();
  const reads = [];
  const opened = [];
  const writes = [];
  const tabs = {
    query(_filter, done) { done([{ id: 1 }]); },
    sendMessage(_id, _message, done) { reads.push(done); },
    create({ url }) { opened.push(url); },
  };
  const document = {
    getElementById(id) {
      if (!controls.has(id)) controls.set(id, new Control());
      return controls.get(id);
    },
    querySelectorAll: () => [],
    createElement: () => new Control(),
  };
  const clipboard = { async writeText(text) { writes.push(text); } };
  const storage = { local: { get(_key, done) { done({}); } } };
  const globals = {
    chrome: { tabs, runtime: {}, storage }, document, crypto: { randomUUID }, navigator: { clipboard },
    Option: class {}, fetch: async () => ({ ok: false }), setInterval() {}, setTimeout() {},
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  await import("../extension/popup.js");
  await new Promise(setImmediate);
  return { copy: controls.get("copy-fen"), link: controls.get("open-analysis"), reads, opened, writes, clipboard };
}

test("popup actions use the current position, not a stale link or an earlier successful copy", async (t) => {
  const { copy, link, reads, opened, writes, clipboard } = await mountPopup(t);
  const initial = reads.shift();
  const old = { fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", color: "w" };
  const current = { fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1", color: "b" };
  const analysis = "https://lichess.org/analysis";
  link.click();
  reads.shift()(current);
  initial(old);
  assert.equal(opened[0], `${analysis}/${current.fen.replaceAll(" ", "_")}?color=black`);
  assert.equal(link.href, opened[0]);

  for (const unavailable of [{ fen: null, color: "w" }, null]) {
    copy.click();
    reads.shift()(unavailable);
    assert.equal(copy.textContent, "No FEN");
    assert.equal(link.href, analysis);
    link.click();
    reads.shift()(unavailable);
    assert.equal(opened.at(-1), analysis);
  }
  assert.deepEqual(writes, []);

  for (const api of [undefined, { async writeText() { throw new Error("denied"); } }, clipboard]) {
    navigator.clipboard = api;
    copy.click();
    reads.shift()(current);
    await new Promise(setImmediate);
    assert.equal(copy.textContent, api === clipboard ? "Copied" : "Copy failed");
  }
  assert.deepEqual(writes, [current.fen]);
});
