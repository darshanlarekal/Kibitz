// Lichess board change and clock evidence.
(() => {

  // On a live game the running clock is the authoritative side to move.
  // Last-move squares can be ambiguous during castling or animations.
  function turnFromClock() {
    // Analysis and review boards keep a clock on screen, but its running
    // class is stale once you navigate to another ply. The analysis move
    // list is present there, so use the board's last-move turn instead.
    if (document.querySelector(".tview2 move")) return null;
    const running = document.querySelector(".rclock.running");
    if (!running) return null;
    if (running.classList.contains("rclock-white")) return "w";
    if (running.classList.contains("rclock-black")) return "b";
    return null;
  }

  // Lichess mutates the page constantly (clocks, chat, ratings), so only
  // board-related changes are worth reacting to.
  function boardMutation(record) {
    const target = record.target;
    const element = target.nodeType === 1 ? target : target.parentElement;
    if (element?.closest?.(".kibitz-overlay, .kibitz-toggle, .kibitz-panel")) return false;
    if (element?.closest?.("cg-board, .cg-wrap")) return true;
    if (element === document.body || element?.id === "main-wrap") return true;
    for (const node of record.addedNodes || []) {
      if (node.nodeType === 1 && (node.matches?.("cg-board, .cg-wrap") || node.querySelector?.("cg-board"))) return true;
    }
    return false;
  }

  // Cheap fingerprint of what the board shows. Used as a polling fallback so
  // a missed mutation cannot leave the arrows stuck on an old position.
  function boardSignature() {
    const board = document.querySelector("cg-board");
    if (!board) return "";
    const pieces = [...board.querySelectorAll("piece")]
      .map((piece) => `${piece.className}|${piece.getAttribute("style") || ""}`)
      .join(";");
    const last = [...board.querySelectorAll("square.last-move")]
      .map((square) => square.getAttribute("style") || "")
      .join(";");
    return `${pieces}#${last}`;
  }

  globalThis.__kibitzStartDriver({ boardSelector: "cg-board", boardMutation, boardSignature, turnFromClock });
})();
