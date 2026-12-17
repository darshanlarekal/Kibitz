# Privacy

Kibitz is local-first. It has no accounts, telemetry, analytics, advertising,
or remote Kibitz service.

## What stays on your machine

- For automatic hints, the browser extension sends board positions and move
  lists only to the local Kibitz server on port `4173` when it uses a server
  engine.
- Stockfish Lite can run from the bundled engine inside the extension without
  a local server or network request. The built-in engine stays in the browser
  process.
- Opening focus uses the bundled Lichess opening book shipped inside the
  extension package. Computing progress and directions stays in the browser
  process and sends nothing to the local server or network.
- The server passes positions to engines running on the same machine:
  Stockfish, lc0, or Maia 3.
- Engine settings, depth, color, opening focus, and panel position are stored
  in browser extension storage. The overlay also keeps a copy in the site's
  `localStorage` so it can load quickly. Kibitz does not sync these settings
  to a server.
- The hosted site installs a service worker that caches its static files,
  opening book and Stockfish worker/WASM in browser Cache Storage for offline
  use. It does not cache board positions, saved reviews or coaching profiles.
- On the standalone board, **Save this review in this browser** is checked by
  default. Uncheck it to skip history. **Progress** keeps up to 30 reviewed
  games in local storage, including the side you played, positions, moves,
  date, opening, game result, scores and puzzle results. It doesn't store
  the original PGN headers, player names or comments.
  Remove a single game or clear the history in **Progress**. This does not
  reset the current board. The example is not saved by default.

## Network requests

- The extension requests server-engine hints from `127.0.0.1` or `localhost`
  on port `4173`. If that server is unreachable, Stockfish Lite requests run
  in the bundled browser engine instead. Starting the server switches back.
- **Copy FEN** writes the current position to your clipboard. **Copy line**
  writes the suggested moves and available score. Neither action reads the clipboard.
- **Open analysis** sends the current position (FEN) and board orientation
  to `lichess.org` in the URL when you click it. The URL may also appear
  in your browser history.
- **Open in Kibitz Web** in the extension and **Copy position link** on the
  board put the current position in a `#?fen=` URL fragment. Fragments stay
  in the browser and are not sent in the HTTP request to the hosting server.
- **Copy diagnostics** writes extension and browser versions, extension ID,
  permission state, local server and engine details (including whether the
  built-in engine is active), and hint request status to the clipboard. It
  excludes positions, moves, page URLs and raw errors.
  **Copy with FEN** adds the current position to that copy only. Kibitz
  doesn't save or upload either report.
- The setup scripts download engines and model weights from their upstream
  projects. Those requests are setup downloads, not telemetry.
- The standalone board loads its assets and Stockfish from the same origin.
  Imported PGNs and analysis stay in your browser. Alternative lines open
  with the position in a URL fragment, which can appear in browser history.
  Older `?fen=` and `?moves=` links send the query to the hosting server.
- The hosted board uses GitHub Pages. GitHub receives normal web requests
  including your IP address. Project sites under `darshanlarekal.github.io`
  share a browser origin and therefore local storage. Use the localhost
  board for separate storage. The hosted site needs no local engine server.

## Browser permissions

- `storage`: save Kibitz settings.
- Access to lichess.org and chess.com: read the board and draw the overlay.
- Access to localhost: reach the Kibitz server.
- `offscreen` (Chromium): host the bundled Stockfish Lite worker in an
  offscreen document when the local server is unreachable. Firefox runs the
  same worker in its background page and does not need this permission.
- Firefox may ask for site access. The popup can request it if it was not
  granted during installation.

## Coaching

The local plan works without an AI provider. **Coach → Player profile and
memory** lets you inspect, edit or delete your rating, goal and guidelines
in local storage. **Progress** manages review history separately. Localhost
and other hosts have separate browser storage.

**Ask an AI coach** is off by default. Each request needs your consent.
Your browser sends the chosen model, saved profile and up to three games'
side, opening, counts, accuracy and up to three key lines with evaluations
per game to the selected endpoint. This excludes headers, PGNs, FENs,
comments, usernames, dates and internal IDs. Don't type identifying details
in your profile. The optional key goes in the authorization header, not in
local storage or a URL. Kibitz clears the key field after submission and on
leaving Coach, does not follow redirects and does not save provider replies.
A remote provider can log requests, retain data, and charge you according to
its terms. Cancelling the wait cannot retract a request already received.

## Contact

Questions or concerns: open an issue at
https://github.com/darshanlarekal/Kibitz/issues.

Effective date: 2026-12-15.
