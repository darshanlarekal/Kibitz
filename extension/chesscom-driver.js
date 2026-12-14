// Chess.com board change evidence. Its clock classes can be stale during review.
(() => {

  // Chess.com mutates the page constantly (clocks, chat, ratings), so only
  // board and move-list changes are worth reacting to.
  function boardMutation(record) {
    const target = record.target;
    const element = target.nodeType === 1 ? target : target.parentElement;
    if (element?.closest?.(".kibitz-overlay, .kibitz-toggle, .kibitz-panel, .kibitz-announcement, .kibitz-eval-bar")) return false;
    if (element?.closest?.("wc-chess-board, chess-board, .play-controller-moveList, .move-list")) return true;
    if (element === document.body) return true;
    for (const node of record.addedNodes || []) {
      if (
        node.nodeType === 1 &&
        (node.matches?.("wc-chess-board, chess-board, .piece, .highlight, .move-list") ||
          node.querySelector?.("wc-chess-board, .piece, .move-list"))
      ) {
        return true;
      }
    }
    return false;
  }

  // Cheap fingerprint of what the board shows. Used as a polling fallback so
  // a missed mutation cannot leave the arrows stuck on an old position.
  function boardSignature() {
    const board = document.querySelector("wc-chess-board, chess-board");
    if (!board) return "";
    const pieces = [...board.querySelectorAll(".piece")]
      .map((piece) => `${piece.className}|${piece.getAttribute("style") || ""}`)
      .join(";");
    const last = [...board.querySelectorAll(".highlight")]
      .map((square) => square.className || "")
      .join(";");
    return `${pieces}#${last}`;
  }

  globalThis.__kibitzStartDriver({ boardSelector: "wc-chess-board, chess-board", boardMutation, boardSignature });
})();
