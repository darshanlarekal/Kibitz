# Contributing to Kibitz

Thanks for taking a look. Kibitz is a local coach for lichess and chess.com,
with separate site adapters and multiple engines. Small, focused changes are
easiest to review.

Use Kibitz for analysis, study, and unrated practice. Read
[DISCLAIMER.md](DISCLAIMER.md). Please do not add features whose purpose is
to hide engine assistance in live rated games.

## Development setup

```
./scripts/setup.sh --standard
npm run build:packages
```

Load `dist/chromium/` once in `chrome://extensions` with Developer mode on.
For Firefox, load `dist/firefox/manifest.json` from
`about:debugging#/runtime/this-firefox` as a temporary add-on. After changing
a source file, run `npm run build:ext` and `npm run build:packages`, then
reload the extension and refresh the site.

The doctor is safe to run at any time:

```
./scripts/setup.sh --verify
```

Run the local checks before opening a pull request:

```
npm test
npm run build:packages
npm run lint:firefox
```

## Structure

- `server.js` runs the static server and the hint API. It launches Stockfish,
  lc0, and the Maia 3 Python engine on demand.
- `overlay.js` and `extension/driver.js` are the lichess adapter.
- `extension/chesscom-overlay.js` and `extension/chesscom-driver.js` are the
  chess.com adapter. Keep the two site readers independent.
- `extension/popup.*` is the toolbar UI. Settings are shared through
  `chrome.storage`.
- `extension/background.js` relays local server requests, because Firefox
  blocks content scripts from reaching localhost, and falls back to the
  bundled Stockfish Lite worker when the server is unreachable.
- `extension/engine-host.js` owns the UCI queue, cancellation and watchdogs
  for that bundled worker. `extension/offscreen.html` and `offscreen.js`
  run it in Chromium MV3; Firefox runs it from the background page.
- `extension/engine-runtime.js` is generated from `hint.js` and chess.js for
  classic-script hint validation and formatting. Do not edit it by hand.
- `training/play.js` and `training/play-panel.js` provide Play vs Stockfish
  using the board's existing analysis pipeline. Keep pure rules in `play.js`.
- `pwa.js` registers the generated offline service worker and install prompt.
  `scripts/build-site.mjs` generates `dist/site/sw.js` with a deterministic
  precache of the complete site and Stockfish WASM.
- `scripts/build-extension.mjs` builds both content scripts and the engine
  runtime.
- `scripts/build-chromium.mjs` and `scripts/build-firefox.mjs` build the
  browser packages. `scripts/package-utils.mjs` stages the bundled engine
  files and licenses into both packages.
- `scripts/checksums.mjs` writes `dist/SHA256SUMS.txt`.
- `scripts/sign-firefox.sh` signs the Firefox build through AMO.
- `scripts/setup.sh`, `setup-maia.sh`, and `setup-maia3.sh` handle installation.
- `engines/` contains local engine builds and networks. It is gitignored.

## Adding or changing a site adapter

- Read pieces from stable DOM classes, not colors or theme styles.
- Prefer the site's move list for the side to move when it is available.
- Treat drags and animations as transient. Never cache a half-moved read.
- Reset position state when the route or board element changes.
- Keep reviewer behavior separate from live game behavior.
- Test on a real game, not only an empty board.

## Engines

- Do not commit `engines/` or model weights.
- Keep setup reproducible through the scripts.
- The API must remain UCI-like: FEN or SAN moves in, ranked lines out.
- Impossible positions must be rejected before an engine sees them. Some
  engines abort on adjacent kings or a side that just moved while in check.
- Engine processes are separate from the MIT code. Their own licenses apply,
  see `THIRD_PARTY.md`.

## Testing

- Run `./scripts/setup.sh --verify`.
- Run `node --check server.js` and `node --check extension/content.js`.
- Run `node --check extension/chesscom-content.js`.
- Run `node --check extension/engine-host.js` and `node --check extension/background.js`.
- Test Stockfish Lite hints with the local server stopped, then start the
  server and confirm the selected server engine recovers.
- Test a lichess analysis board and a chess.com bot game.
- Test a drag that returns a piece to its original square.
- Test a page refresh and a board flip.
- For UI changes, include a screenshot or a short GIF in the pull request.

## Pull requests

- Keep changes focused and explain the behavior before and after.
- Mention the engine and site used for testing.
- Do not include engine binaries, model weights, logs, or personal data.
- By contributing, you agree that your changes are released under the MIT
  license.
