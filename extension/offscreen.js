// Runs in the Chromium MV3 offscreen document. It owns the bundled
// Stockfish WASM worker and answers requests forwarded by background.js.
(() => {
  const host = globalThis.__kibitzEngineHost.create({
    workerUrl: globalThis.chrome.runtime.getURL("engine/stockfish-19-lite-single.js"),
  });
  host.start();

  globalThis.__kibitzOffscreenHost = host;

  globalThis.chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.target !== "kibitz-offscreen") return undefined;
    if (message.type === "status") {
      sendResponse({ offscreen: true, status: host.status() });
      return false;
    }
    if (message.type === "cancel") {
      host.cancel(String(message.client || ""));
      sendResponse({ offscreen: true, ok: true });
      return false;
    }
    if (message.type === "hint") {
      host.handleHint(String(message.path || ""), {
        client: String(message.client || ""),
        seq: Number(message.seq) || 0,
      }).then(
        (response) => sendResponse({ offscreen: true, response }),
        () => sendResponse({
          offscreen: true,
          response: { ok: false, status: 503, body: JSON.stringify({ error: "engine error" }) },
        })
      );
      return true;
    }
    return undefined;
  });
})();
