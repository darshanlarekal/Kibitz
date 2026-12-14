# Privacy

Kibitz is local-first. It has no accounts, telemetry, analytics, advertising,
or remote Kibitz service.

## What stays on your machine

- For automatic hints, the browser extension sends board positions and move
  lists only to the local Kibitz server on port `4173`.
- The server passes positions to engines running on the same machine:
  Stockfish, lc0, or Maia 3.
- Engine settings, depth, color, and panel position are stored in browser
  extension storage. The overlay also keeps a copy in the site's
  `localStorage` so it can load quickly. Kibitz does not sync these settings
  to a server.
- On the standalone board, **Save this review in this browser** is checked by
  default. Uncheck it to skip history. **Progress** keeps up to 30 reviewed
  games in local storage, including the side you played, positions, moves,
  date, opening, scores and puzzle results. It doesn't store PGN headers or comments.
  Remove a single game or clear the history in **Progress**. This does not
  reset the current board. The example is not saved by default.

## Network requests

- The extension requests hints from `127.0.0.1` or `localhost` on port `4173`.
- **Copy FEN** writes the current position to your clipboard. **Copy line**
  writes the suggested moves and available score. Neither action reads the clipboard.
- **Open analysis** sends the current position (FEN) and board orientation
  to `lichess.org` in the URL when you click it. The URL may also appear
  in your browser history.
- **Copy diagnostics** writes extension and browser versions, extension ID,
  permission state, local server and engine details, and hint request status
  to the clipboard. It excludes positions, moves, page URLs and raw errors.
  **Copy with FEN** adds the current position to that copy only. Kibitz
  doesn't save or upload either report.
- The setup scripts download engines and model weights from their upstream
  projects. Those requests are setup downloads, not telemetry.
- The standalone board loads its assets and Stockfish from the same origin.
  Imported PGNs and analysis stay in your browser. Alternative lines open
  with the position in a URL fragment, which can appear in browser history.
  Older `?fen=` and `?moves=` links send the query to the hosting server.

## Browser permissions

- `storage`: save Kibitz settings.
- Access to lichess.org and chess.com: read the board and draw the overlay.
- Access to localhost: reach the Kibitz server.
- Firefox may ask for site access. The popup can request it if it was not
  granted during installation.

## Future features

Optional LLM coaching is planned for a later release. If it ships, it will be
off by default, require an explicit opt-in, use a local provider by default,
and disclose exactly what leaves the machine before any request is made.

## Contact

Questions or concerns: open an issue at
https://github.com/darshanlarekal/Kibitz/issues.

Effective date: 2026-12-07.
