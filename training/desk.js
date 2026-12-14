export const byId = id => document.getElementById(id);
export const sideName = color => color === "w" ? "White" : "Black";
export const moveLabel = move => `${move.number}${move.color === "w" ? "." : "..."} ${move.san}`;
export const percent = value => Number.isFinite(value) ? `${Number(value.toFixed(1))}%` : "–";

export function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function action(label, onClick, className = "btn") {
  const button = element("button", label, className);
  button.type = "button";
  button.addEventListener("click", onClick);
  return button;
}

export function createDesk(board) {
  const nav = byId("tools");
  const views = new Map([["board", { button: nav.firstElementChild, panel: byId("panel-board"), playable: true }]]);
  nav.firstElementChild.addEventListener("click", () => show("board"));
  let active = "board";

  function add(id, label, handlers) {
    const panel = element("section", null, "coach tool");
    panel.id = `panel-${id}`;
    panel.hidden = true;
    panel.setAttribute("aria-label", label);
    const button = action(label, () => show(id), "");
    button.setAttribute("aria-pressed", "false");
    button.setAttribute("aria-controls", panel.id);
    nav.append(button);
    byId("panels").append(panel);
    views.set(id, { button, panel, ...handlers });
    return panel;
  }

  function show(id) {
    if (!board.canSwitch() || !views.has(id) || active === id) return;
    board.cancelInput();
    const previous = views.get(active);
    previous.leave?.();
    previous.panel.hidden = true;
    previous.button.setAttribute("aria-pressed", "false");
    active = id;
    const next = views.get(id);
    document.body.dataset.tool = id;
    next.panel.hidden = false;
    next.button.setAttribute("aria-pressed", "true");
    next.open?.();
    board.render();
    if (document.activeElement === document.body) next.button.focus({ preventScroll: true });
  }

  return {
    board, add, show, busy: false,
    get active() { return active; },
    get playable() { return !this.busy && views.get(active).playable; },
    update() { views.get(active).update?.(); },
  };
}
