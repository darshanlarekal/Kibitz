# Changelog

All notable changes to Kibitz are documented here. The project follows
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Opening focus in Play: search the bundled opening book by name or ECO from
  setup, follow the selected line with next-move guidance, optionally let
  Stockfish follow book replies, and choose a new named direction when the
  opponent leaves the line.
- Opening focus in the browser extension: choose an opening in the toolbar
  popup or from the K panel's searchable list of opening plans compatible
  with the moves already played. Follow the selected line with a dashed book
  arrow and K-panel guidance, and pick named directions after a deviation on
  Lichess or Chess.com. A persistent warning marks it for unrated games and
  study only.

## [1.0.0] - 2026-12-15

### Added

- Play Stockfish on the standalone board with four levels, side selection,
  live coach hints and move verdicts, takeback, resignation, review handoff
  and PGN result preservation.
- Installable offline web coach: a generated service worker precaches the
  app shell, opening book, chessboard assets and Stockfish WASM under the
  Pages path, with an install prompt and Available offline status.
- Stockfish Lite hints in the browser extension now fall back to a bundled
  Stockfish 19 Lite browser engine when the local server is unreachable.
  The popup shows built-in readiness, marks server-only engines, and links
  the hosted Web coach board.
- Open in Kibitz Web from both extension overlays with the current position
  in the URL fragment.
- Copy PGN and Copy position link controls on the standalone coaching board.

### Fixed

- Replace the misleading localhost blocked error with distinct server offline
  and local server access messages. Keep the selected engine retryable so
  starting the server restores server-only engines automatically.
- Report built-in engine readiness, queue and diagnostics separately from
  the local server so server-only engines never silently use Lite, and keep
  Play level depths available in Review.

## [0.10.1]

### Added

- [Open the standalone board](https://darshanlarekal.github.io/Kibitz/) without installing the extension or a server.
- Review a finished PGN with Stockfish, replay alternatives and practice
  missed moves as personal puzzles.
- Explore named openings and track accuracy and puzzle results in this browser.
- Use a local study plan or request a separate AI explanation from your
  chosen provider. AI is off by default.
- Open a study link with move history or launch Review, Puzzles and Coach
  from the home screen on supported browsers.
- Choose high-contrast or color-blind safe arrows on Lichess and Chess.com.

### Fixed

- Give forced mate priority over material when grading moves. Recalculate
  the selected move's grade and annotation after a depth change.
- Accept castling written with zeros and preserve resignations and agreed
  draws in complete PGN exports.
- Keep older tabs from overwriting newer reviews or undoing deletions.
- Report stalled Stockfish searches and resume extension hints after an
  engine install or restart.
- Copy and open the current board position rather than a stale one. Report
  failed clipboard writes and keep engine controls within narrow boards.
- Keep verified Maia 3 installations available offline.

## [0.10.0] - 2026-12-14

The [release notes](docs/releases/0.10.0.md) include installation instructions
for the Chromium ZIP and Mozilla-signed Firefox XPI. LLM coaching is deferred.

### Added

- Open the standalone board from a FEN link, type moves, review the line
  with Undo, Redo or the move list, and save an annotated PGN through the
  selected move. Reviewing an earlier position keeps later moves and grades
  until you play a different move.
- Copy the displayed engine continuation and score from either site's
  K panel. The panel also shows engine readiness, queue length and Maia 3
  sampling controls.
- Show win odds along the board edge with the optional Eval bar. Pause and
  resume hints with `X`, and find all five shortcuts in the toolbar popup.
- Reset preferences or copy diagnostics from the popup. Diagnostics exclude
  the position by default.

### Changed

- Both panels support keyboard focus and announce new hints to screen
  readers. On small boards the controls stay within reach.
- The installer pins engine sources and verifies model downloads. The
  doctor checks locally installed models without downloading them.

### Fixed

- Reject impossible castling and en passant rights, skipped turns in move
  histories and material that would require too many promotions.
- Keep the side and move number of imported studies. Restore promotion
  choices, move frames and arrows on the standalone board.
- Cancel obsolete searches, release abandoned queue slots and recover
  when an engine closes its input instead of crashing the local server.
- Preserve the configured depth on analysis boards and avoid repainting
  unchanged win odds.
- Both site adapters use the shown FEN or verified move history for castling.
  A board without reliable history no longer guesses castling rights from
  where the rooks stand. Rewinding a game uses the rights for that ply.
- Win odds use the configured depth on the opponent's turn even when Opponent
  hints is off, so toggling the arrows no longer changes the prediction.
- Show the quick win-odds estimate immediately on the opponent's turn, then
  settle at the configured depth, instead of leaving the panel blank until
  the full-depth search returns.
- Clear the previous side's arrows immediately when it becomes a side whose
  hints are hidden, instead of waiting for the odds search to return.
- Analysis and review boards use the board's last move for the side to move;
  a stale clock no longer makes the overlay analyze the wrong side after
  navigating back through the move list.
- Chess.com shows win odds on the opponent's turn and draws them before the
  arrow gate.
- Chess.com uses the board FEN when the move list is incomplete, fixing
  `position unsupported` on the current UI; the last-move highlight decides
  the side to move.
- Both sites keep their hints and win odds while a piece is lifted. A
  cancelled hint is requested again when the board settles.
- Maia 3 keeps showing win odds when its sample is outside the ranked moves.
- Known variants show `position unsupported` without querying an engine.
- The hint API keeps the repetition history when it replays SAN moves.
- The standalone board completes the final move verdict and loads assets on
  Windows.
- The installer rebuilds both browser packages and checks that port 4173
  belongs to Kibitz. Signed XPIs are preserved if signing fails. Release
  verification checks both checksums and archives, and both packages include
  the MIT license notice.

## [0.9.2] - 2026-12-08

### Changed

- Win odds update on the opponent's turn even when Opponent hints is off.
  The toggle still hides their arrows and chips.
- Overlay arrows stay visible while a piece is lifted or a move animation
  settles instead of disappearing until the next position.

### Fixed

- Lichess Auto coaching follows the live board orientation. A stale per-game
  color could coach the opponent while the player's own turn showed no
  arrows. The K panel now shows the color Auto picked.

### Notes

- Firefox 0.9.2 is signed by AMO and ships as `kibitz-firefox-0.9.2.xpi` on
  the release page. The signed 0.9.0 XPI remains available.

## [0.9.1] - 2026-12-07

### Added

- Overlay keyboard shortcuts: `H` hides or shows the whole overlay, `A`
  toggles arrows, `P` opens or closes the K panel, and `R` re-samples Maia 3
  when temperature is above 0.
- Low-time adaptive depth for Stockfish: under 20 seconds the hint uses depth
  8, and under 10 seconds it shows only the top move. Configured depth and
  top-move count remain the ceiling.
- A K-panel low-time indicator and a shortcut legend. The indicator shows the
  remaining time and the active fallback.

### Changed

- Low-time Stockfish requests use a single depth-8 search instead of a quick
  search followed by a deeper one, so the hint arrives before the clock runs
  out.
- Shortcuts ignore modifier keys, text inputs, selects, contenteditable
  fields, and focused dialogs.

### Notes

- Firefox remains a temporary-add-on preview in this release. The signed XPI
  is planned for 0.9.2.

## [0.9.0] - 2026-12-07

First public release. Kibitz is a local chess coach for lichess and chess.com,
with Stockfish, Maia 1, and Maia 3 running on the user's machine.

### Added

- Firefox 140+ preview support, including a Gecko manifest and
  `data_collection_permissions: none`. The 0.9.0 Firefox package is a
  temporary add-on; a signed XPI is planned for 0.9.2.
- A shared extension background relay for hints, engine switching, and engine
  lists. This is required because Firefox blocks localhost requests from
  content scripts.
- Clean Chromium and Firefox packages, versioned zips, and
  `dist/SHA256SUMS.txt`.
- `npm run sign:firefox` for unlisted AMO signing.
- CI that runs the tests, builds both browser packages, writes checksums, runs
  `web-ext lint`, and uploads artifacts.
- An optional Firefox site-access prompt in the popup.
- Ranked arrows, win odds, eval scores, and a draggable K panel.
- Stockfish Lite and Full, Maia 1 (1100 to 1900), and Maia 3 (5M, 23M, 79M).
- Maia 3 rating, temperature, and Top P controls that can be changed without
  restarting the engine.
- Separate lichess and chess.com board readers.
- Copy FEN, Open analysis, board flips, opponent hints, and finished-game
  review.
- A standalone local coach board at `http://localhost:4173`.

### Changed

- Extension settings use callback-form `chrome.storage`, which works in both
  Firefox and Chromium.
- Content scripts send local API requests through the extension background
  instead of fetching `127.0.0.1` directly.
- The Chromium manifest requires Chrome 103 or newer.
- Setup builds both browser packages.
- The Firefox build targets Firefox 140+ on desktop.

### Fixed

- Invalid move lists are rejected instead of analyzing a truncated position.
- Checkmate, stalemate, and drawn positions return a terminal payload instead
  of retrying.
- Hidden last-move squares no longer corrupt the FEN.
- Transient, invalid, and unsupported positions no longer request hints or
  loop forever.
- In-flight hints are invalidated when the position, turn, or board changes.
- Board flips redraw the arrows and re-evaluate Auto color.
- chess.com FEN setup positions and move lists are read correctly, and color
  memory uses the real live or daily game ID.
- Engine changes are synchronized once per config change instead of on every
  hint.
- Maia engines no longer run duplicate quick and deep searches, and stochastic
  Maia 3 results are not cached.
- Popup engine state recovers after server startup or restart.
- Maia downloads validate the HTTP response and gzip contents.
- `EADDRINUSE` exits nonzero and cleans up the child engine.
- The generated bundles and manifest version are checked before packaging.

### Security

- `/api/hint` and `/api/engine` require an `x-kibitz-client` header.
- API origins are limited to lichess, chess.com, and browser extensions.
- Static file serving is allowlisted; `.git`, engines, and server source are
  not exposed.
- The hint queue is bounded and expires, and aborted work is dropped.
- The background relay only accepts local API paths, forwards only Kibitz
  headers, caps response size and timeout, and aborts superseded requests.

### Known limitations

- Standard chess only. Chess960, Horde, Crazyhouse, and other variants show an
  unsupported-position chip.
- The setup script targets Linux. The Node server and extensions are portable,
  and a manual Stockfish-only setup works on other systems.
- Auto color follows the board orientation on analysis pages. Set Coach to
  White or Black if you keep the opponent at the bottom.
- Live lichess castling rights still use the home-square heuristic when a king
  or rook moved and returned. Analysis FEN and chess.com move lists are exact.
- The engine choice is global to the local server. Multiple browser profiles
  share it.
- Two tabs changing different settings at the same instant can overwrite each
  other's full config snapshot.
- Sideloaded Chromium builds and temporary Firefox add-ons do not auto-update.
- Firefox 0.9.0 is a temporary add-on preview. It disappears when Firefox
  restarts. A signed XPI is planned for 0.9.2.

### Deferred

- Overlay hotkeys and low-time adaptive depth: `0.9.1`.
- Signed Firefox XPI: `0.9.2`.
- LLM coaching with memory and study guides: `0.10.0`.

[1.0.0]: docs/releases/1.0.0.md
[0.10.1]: docs/releases/0.10.1.md
[0.10.0]: https://github.com/darshanlarekal/Kibitz/releases/tag/v0.10.0
[0.9.2]: https://github.com/darshanlarekal/Kibitz/releases/tag/v0.9.2
[0.9.1]: https://github.com/darshanlarekal/Kibitz/releases/tag/v0.9.1
[0.9.0]: https://github.com/darshanlarekal/Kibitz/releases/tag/v0.9.0
