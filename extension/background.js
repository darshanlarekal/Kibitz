// Local server relay. Content scripts cannot reach localhost in Firefox,
// because requests from a content script use the page's principal and are
// subject to local network restrictions. The background page has the host
// permission, so every hint goes through here on both browsers.
const ORIGIN = "http://127.0.0.1:4173";
const PATHS = new Set(["/api/hint", "/api/engine", "/api/engines", "/api/health"]);
const MAX_TIMEOUT = 90000;
const inFlight = new Map();

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "kibitz:abort") {
    const client = String(message.client || "");
    inFlight.get(client)?.abort();
    inFlight.delete(client);
    return undefined;
  }
  if (message?.type !== "kibitz:fetch") return undefined;

  const path = typeof message.path === "string" ? message.path : "";
  const pathname = path.split("?")[0];
  if (!path.startsWith("/api/") || !PATHS.has(pathname)) {
    sendResponse({ ok: false, status: 0, error: "request not allowed" });
    return false;
  }

  const requested = Number(message.timeout);
  const timeout = Math.min(Math.max(Number.isFinite(requested) ? requested : 30000, 1000), MAX_TIMEOUT);
  const client = String(message.client || "").slice(0, 64);
  const headers = {};
  if (client) headers["x-kibitz-client"] = client;
  const seq = Number(message.seq);
  if (Number.isFinite(seq) && seq > 0) headers["x-kibitz-seq"] = String(Math.trunc(seq));

  const controller = new AbortController();
  if (client) {
    inFlight.get(client)?.abort();
    inFlight.set(client, controller);
  }
  const timer = setTimeout(() => controller.abort(), timeout);

  fetch(`${ORIGIN}${path}`, { cache: "no-store", headers, signal: controller.signal })
    .then(async (response) => {
      const body = await response.text();
      if (body.length > 1_000_000) {
        sendResponse({ ok: false, status: response.status, error: "response too large" });
        return;
      }
      sendResponse({ ok: response.ok, status: response.status, body });
    })
    .catch((error) => {
      sendResponse({
        ok: false,
        status: 0,
        error: error?.name === "AbortError" ? "timeout" : String(error?.name || error),
      });
    })
    .finally(() => {
      clearTimeout(timer);
      if (client && inFlight.get(client) === controller) inFlight.delete(client);
    });

  return true;
});
