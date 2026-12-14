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
  get firstChild() { return this.children[0]; }
  removeChild(child) { this.children.splice(this.children.indexOf(child), 1); }
  replaceChildren(...children) { this.children = children; }
  get options() { return this.children; }
  add(option) { this.append(option); }
  querySelectorAll(selector) {
    const matches = [];
    for (const child of this.children) {
      const match = selector === `#${child.id}` || selector === `.${child.className}` ||
        selector === `${child.tagName}.${child.className}` || selector === child.tagName;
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
      createElement: () => new Element(),
      createElementNS: (_namespace, tagName) => Object.assign(new Element(), { tagName }),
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
    palette: body.querySelector("#kibitz-palette"),
    svg: body.querySelector("svg.kibitz-overlay"),
    overlay: env.__kibitzOverlay,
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

function contrast(a, b) {
  function luminance(hex) {
    const [r, g, blue] = hex.slice(1).match(/../g).map((pair) => parseInt(pair, 16) / 255)
      .map((x) => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * blue;
  }
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

test("all five ranks repaint in both open panels and stay legible without another hint", async () => {
  const storage = sharedSettings();
  const lichess = await mount("../overlay.js", "cg-board", storage);
  const chesscom = await mount("../extension/chesscom-overlay.js", "wc-chess-board, chess-board", storage);
  const hint = { lines: ["e2e4", "d2d4", "g1f3", "c2c4", "b2b3"].map((uci) => ({ uci })) };
  for (const board of [lichess, chesscom]) {
    board.overlay.draw(hint);
    assert.equal(board.palette.value, "classic");
  }

  const palettes = new Set();
  for (const [source, preset] of [[lichess, "high"], [chesscom, "cb"], [lichess, "classic"]]) {
    source.palette.select(preset);
    assert.equal(storage.config.palette, preset);
    const colors = [lichess, chesscom].map(({ svg, palette }) => {
      assert.equal(palette.value, preset);
      const discs = svg.querySelectorAll("circle");
      const badges = svg.children.filter((node) => node.tagName === "text");
      const chips = svg.querySelectorAll("g");
      assert.equal(discs.length, 5);
      assert.equal(new Set(discs.map((disc) => disc.fill)).size, 5);
      for (const [index, disc] of discs.entries()) {
        const rect = chips[index].querySelector("rect");
        const number = chips[index].querySelector("tspan");
        assert.equal(badges[index].textContent, String(index + 1));
        assert.equal(number.textContent, badges[index].textContent);
        assert.ok(contrast(badges[index].fill, disc.fill) >= 4.5, `${preset} badge ${index + 1}`);
        assert.ok(contrast(number.fill, rect.fill) >= 4.5, `${preset} chip ${index + 1}`);
      }
      return discs.map((disc) => disc.fill).join();
    });
    assert.equal(colors[0], colors[1]);
    palettes.add(colors[0]);
  }
  assert.equal(palettes.size, 3);
  chesscom.overlay.clear();
  lichess.palette.select("cb");
  assert.equal(chesscom.svg.children.length, 0);
  const reopened = await mount("../overlay.js", "cg-board", storage);
  assert.equal(reopened.palette.value, "cb");
  storage.local.set({ "kibitz.config": { ...storage.config, palette: "__proto__" } });
  assert.equal(reopened.palette.value, "classic");
  assert.equal(lichess.svg.querySelector("circle").fill, "#94c74e");
});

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
