const version = (value) => typeof value === "string" && /^\d+(?:\.\d+){1,3}$/.test(value) ? value : null;
const flag = (value) => typeof value === "boolean" ? value : null;
const count = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
const fenPattern = /^(?:[prnbqkPRNBQK1-8]{1,8}\/){7}[prnbqkPRNBQK1-8]{1,8} [wb] (?:[KQkq]{1,4}|-) (?:[a-h][36]|-) \d+ \d+$/;

const hintStates = new Set([
  "waiting", "requesting", "drawn", "drawn-quick", "game-over", "transient", "paused", "cancelled",
  "no-position", "invalid-position", "engine-unavailable", "engine-mismatch", "deep-failed", "fetch-failed",
]);
const errors = new Set(["timeout", "invalid-position", "http", "invalid-response", "connection"]);

function serverState(health, selected, engines) {
  if (!health) return "unreachable";
  if (engines?.[selected] === false) return "engine-missing";
  if (health.engine !== selected) return "switching";
  if (health.searchTimedOut) return "search-timeout";
  if (!health.ready) return "loading";
  return health.searching ? "searching" : "ready";
}

// Build the public report field by field. Never copy raw responses, browser strings or error messages.
export function diagnostics({ manifest, extensionId, userAgent, siteAccess, selected, labels, health, inventory, tab, includeFen }) {
  const known = (id) => typeof id === "string" && Object.hasOwn(labels, id) ? id : null;
  const engines = Array.isArray(inventory?.engines) ? {} : null;
  if (engines) {
    for (const item of inventory.engines) {
      if (known(item?.id)) engines[item.id] = flag(item.available);
    }
  }
  const server = health?.service === "kibitz" ? {
    version: version(health.version),
    engine: known(health.engine),
    builtin: flag(health.builtin),
    ready: flag(health.ready),
    searching: flag(health.searching),
    searchMs: count(health.searchMs),
    searchTimedOut: flag(health.searchTimedOut),
    queued: count(health.queued),
  } : null;
  const request = tab?.request;
  const report = {
    version: manifest?.version ?? null,
    manifestVersion: manifest?.manifest_version ?? null,
    extensionId: extensionId ?? null,
    contentBuild: version(tab?.build),
    browser: userAgent.match(/\b(?:Edg|OPR|Firefox)\/[\d.]+/)?.[0] ?? userAgent.match(/\b(?:Chrome|Chromium)\/[\d.]+/)?.[0] ?? null,
    siteAccess: flag(siteAccess),
    selectedEngine: known(selected),
    state: serverState(server, known(selected), engines),
    server,
    engines,
    hint: tab ? {
      state: hintStates.has(tab.state) ? tab.state : null,
      httpStatus: count(request?.status),
      error: errors.has(request?.error) ? request.error : null,
      viaRelay: flag(request?.viaRelay),
    } : null,
  };
  if (includeFen && typeof tab?.fen === "string" && fenPattern.test(tab.fen)) report.fen = tab.fen;
  return report;
}
