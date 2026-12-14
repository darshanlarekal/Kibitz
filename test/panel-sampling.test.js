import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

// Exercise the adapters' own form construction and change handlers, without a layout engine.
class Element extends EventTarget {
  children = [];
  style = {};
  dataset = {};
  classList = { toggle() {} };
  setAttribute(name, value) { this[name === "class" ? "className" : name] = value; }
  append(...children) { this.children.push(...children); }
  appendChild(child) { this.append(child); }
  replaceChildren(...children) { this.children = children; }
  get options() { return this.children; }
  add(option) { this.append(option); }
  querySelectorAll(selector) {
    const matches = [];
    for (const child of this.children) {
      const match = selector === `#${child.id}` || selector === `.${child.className}`;
      if (match) matches.push(child);
      matches.push(...child.querySelectorAll(selector));
    }
    return matches;
  }
  querySelector(selector) { return this.querySelectorAll(selector.replace(":scope > ", ""))[0] ?? null; }
  select(value) {
    assert.ok(this.options.some((option) => option.value === value), `missing option ${value}`);
    this.value = value;
    this.dispatchEvent(new Event("change"));
  }
}

async function mount(script, selector, storage) {
  const body = new Element();
  const board = {
    parentElement: body, isConnected: true,
    closest: () => null, classList: { contains: () => false }, querySelector: () => null,
  };
  const env = {
    location: new URL("https://example.test/board"),
    chrome: { storage },
    document: {
      body, head: new Element(), addEventListener() {}, getElementById: () => null,
      createElement: () => new Element(), createElementNS: () => new Element(),
      querySelectorAll: (query) => query === selector ? [board] : [],
      querySelector: (query) => body.querySelector(query),
    },
    Option: class extends Element {
      constructor(label, value) { super(); this.textContent = label; this.value = value; }
    },
    MutationObserver: class { observe() {} },
    ResizeObserver: class { observe() {} },
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ position: "relative" }),
    setInterval() {},
  };
  runInNewContext(await readFile(new URL(script, import.meta.url), "utf8"), env);
  await new Promise((resolve) => setImmediate(resolve));
  const control = (suffix) => body.querySelector(`#kibitz-maia3-${suffix}`);
  return {
    temp: control("temp"), topP: control("topp"),
    tempRow: control("temp-row"), topPRow: control("topp-row"),
    engine: body.querySelector("#kibitz-engine"),
  };
}

function sharedSettings() {
  const listeners = [];
  const data = { "kibitz.config": { engine: "lite" } };
  return {
    local: {
      get(key, callback) { callback({ [key]: data[key] }); },
      set(values) {
        Object.assign(data, values);
        const change = { "kibitz.config": { newValue: data["kibitz.config"] } };
        for (const notify of listeners) notify(change, "local");
      },
    },
    onChanged: { addListener(listener) { listeners.push(listener); } },
    get config() { return data["kibitz.config"]; },
  };
}

for (const [site, script, selector] of [
  ["lichess", "../overlay.js", "cg-board"],
  ["chess.com", "../extension/chesscom-overlay.js", "wc-chess-board, chess-board"],
]) {
  test(`${site}: Maia 3 controls preserve Top P when switching temperature and engine`, async () => {
    const storage = sharedSettings();
    const { engine, temp, topP, tempRow, topPRow } = await mount(script, selector, storage);
    assert.equal(tempRow.hidden, true);
    assert.equal(topPRow.hidden, true);
    engine.value = "maia3-5m";
    engine.dispatchEvent(new Event("change"));
    assert.equal(tempRow.hidden, false);
    assert.equal(topPRow.hidden, false);
    assert.equal(topP.disabled, true);
    assert.equal(topP.title, "Top P only applies when temperature is above 0.");
    temp.select("0.5");
    assert.equal(topP.disabled, false);
    topP.select("0.8");
    assert.equal(storage.config.maia3Temp, 0.5);
    assert.equal(storage.config.maia3TopP, 0.8);
    temp.select("0");
    assert.equal(topP.disabled, true);
    assert.equal(storage.config.maia3TopP, 0.8);
    storage.local.set({ "kibitz.config": { ...storage.config, engine: "maia-1500" } });
    assert.equal(tempRow.hidden, true);
    assert.equal(topPRow.hidden, true);
    storage.local.set({ "kibitz.config": { ...storage.config, engine: "maia3-79m", maia3Temp: 1.5 } });
    assert.equal(topPRow.hidden, false);
    assert.equal(temp.value, "1.5");
    assert.equal(topP.value, "0.8");
    assert.equal(topP.disabled, false);
    assert.equal(topP.title, "");
  });
}

test("open boards receive popup and other board changes without a reload", async () => {
  const storage = sharedSettings();
  const first = await mount("../overlay.js", "cg-board", storage);
  const second = await mount("../extension/chesscom-overlay.js", "wc-chess-board, chess-board", storage);
  storage.local.set({ "kibitz.config": { engine: "maia3-5m", maia3Temp: 1, maia3TopP: 0.95 } });
  for (const panel of [first, second]) {
    assert.equal(panel.temp.value, "1");
    assert.equal(panel.topP.value, "0.95");
    assert.equal(panel.topP.disabled, false);
  }
  first.topP.select("0.9");
  assert.equal(second.topP.value, "0.9");
  second.temp.select("0");
  assert.equal(first.topP.disabled, true);
  assert.equal(first.topP.value, "0.9");
});
