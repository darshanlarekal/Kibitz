import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const OPENING_TSV = [
  "C50\tItalian Game\te4 e5 Nf3 Nc6 Bc4\tposition-one w KQkq -\te2e4 e7e5 g1f3 b8c6 f1c4",
  "C50\tItalian Game: Giuoco Piano\te4 e5 Nf3 Nc6 Bc4 Bc5\tposition-two w KQkq -\te2e4 e7e5 g1f3 b8c6 f1c4 f8c5",
].join("\n");

class Control extends EventTarget {
  children = [];
  options = [];
  attributes = new Map();
  value = "";
  hidden = false;
  disabled = false;
  checked = false;
  textContent = "";
  className = "";

  constructor(tagName = "div") {
    super();
    this.tagName = tagName;
  }

  setAttribute(key, value) { this.attributes.set(key, value); }
  hasAttribute(key) { return this.attributes.has(key); }
  removeAttribute(key) { this.attributes.delete(key); }
  append(...nodes) {
    this.children.push(...nodes);
    this.options.push(...nodes);
  }
  add(option) { this.append(option); }
  get selectedOptions() { return this.options.filter((option) => option?.value === this.value); }
  replaceChildren(...nodes) {
    this.children = [...nodes];
    this.options = [...nodes];
  }
  querySelector(selector) {
    const match = /^option\[value="(.*)"\]$/.exec(selector);
    if (match) return this.options.find((option) => option?.value === match[1]) ?? null;
    return null;
  }
}

const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve));
};

let imports = 0;

async function mountPopup(t, storedConfig = {}) {
  const controls = new Map();
  const writes = [];
  const sent = [];
  let configState = { ...storedConfig };
  const getControl = (id) => {
    if (!controls.has(id)) controls.set(id, new Control());
    return controls.get(id);
  };
  const storage = {
    local: {
      get(_key, done) { done({ "kibitz.config": configState }); },
      set(values, done) {
        writes.push(values);
        configState = values["kibitz.config"];
        done?.();
      },
    },
    onChanged: { addListener() {} },
  };
  const chrome = {
    runtime: {
      lastError: null,
      getManifest: () => ({ version: "1.0.0" }),
      sendMessage(message, done) {
        sent.push(message);
        if (message.type === "kibitz:opening-book") {
          done({ ok: true, text: OPENING_TSV });
        } else if (message.path === "/api/engines") {
          done({ ok: true, status: 200, body: JSON.stringify({ engines: [] }) });
        } else {
          done({ ok: false, status: 0, error: "connection" });
        }
      },
    },
    storage,
  };
  const document = {
    getElementById: getControl,
    querySelectorAll: () => [],
    createElement: (tagName) => new Control(tagName),
  };
  const globals = {
    chrome,
    document,
    crypto: { randomUUID },
    navigator: { userAgent: "test", clipboard: { async writeText() {} } },
    Option: class { constructor(text, value) { this.textContent = text; this.value = value; } },
    fetch: async () => ({ ok: false, status: 0 }),
    setInterval: () => 0,
    clearInterval() {},
    setTimeout: () => 0,
    clearTimeout() {},
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  await import(`../extension/popup.js?popup-opening=${++imports}`);
  await flush();
  globalThis.__kibitzOpening?.resetBookCache?.();
  return { controls, writes, sent, getControl, getConfig: () => configState };
}

test("popup searches the opening book, stores a selected focus and clears it with a warning", async (t) => {
  const { controls, writes, sent, getConfig } = await mountPopup(t);
  const search = controls.get("opening-search");
  const results = controls.get("opening-results");
  const selected = controls.get("opening-selected");
  const selectedText = controls.get("opening-selected-text");
  const note = controls.get("opening-note");

  assert.equal(selected.hidden, true);
  search.value = "Italian";
  search.dispatchEvent(new Event("input"));
  await flush();
  assert.ok(sent.some((message) => message.type === "kibitz:opening-book"));
  assert.equal(results.hidden, false);
  assert.ok(results.children.length > 0);
  assert.match(results.children[0].textContent, /C50 · Italian Game/);

  const italian = results.children.find((button) => button.textContent.includes("C50 · Italian Game —"));
  assert.ok(italian);
  italian.dispatchEvent(new Event("click"));
  await flush();

  const saved = writes.at(-1)["kibitz.config"];
  assert.equal(saved.openingFocus.name, "Italian Game");
  assert.equal(saved.openingFocus.eco, "C50");
  assert.deepEqual(saved.openingFocus.moves, ["e4", "e5", "Nf3", "Nc6", "Bc4"]);
  assert.deepEqual(saved.openingFocus.ucis, ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4"]);
  assert.equal(selected.hidden, false);
  assert.match(selectedText.textContent, /C50 · Italian Game — e4 e5 Nf3 Nc6 Bc4/);
  assert.match(note.textContent, /Unrated games/);
  assert.equal(results.hidden, true);
  assert.equal(search.value, "");

  controls.get("opening-clear").dispatchEvent(new Event("click"));
  await flush();
  assert.equal(getConfig().openingFocus, null);
  assert.equal(selected.hidden, true);
  assert.equal(selectedText.textContent, "");
  assert.match(note.textContent, /cleared/i);
});

test("popup shows the unrated-only warning and rated-game disclaimer", async () => {
  const html = await readFile(new URL("../extension/popup.html", import.meta.url), "utf8");
  assert.match(html, /Unrated games and study only\. Do not use opening guidance in rated games\./);
  assert.match(html, /Do not use engine or opening guidance in rated games\./);
  assert.match(html, /id="opening-search"/);
});
