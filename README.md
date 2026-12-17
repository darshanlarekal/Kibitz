<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.png">
    <img src="assets/logo-light.png" alt="Kibitz" width="420">
  </picture>
</p>

<p align="center">
  <strong>A local chess coach for lichess and chess.com.</strong><br>
  <a href="https://darshanlarekal.github.io/Kibitz/"><strong>Open the coaching board</strong></a>
  · Review a game, find missed moves and practice. No installation needed.
</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-173F35?style=flat-square"></a>
  <img alt="Node 18 or newer" src="https://img.shields.io/badge/node-%E2%89%A518-173F35?style=flat-square">
  <img alt="Chromium and signed Firefox" src="https://img.shields.io/badge/browser-Chromium%20%7C%20Firefox%20signed-D9A84E?style=flat-square">
  <img alt="Stockfish, Maia 1 and Maia 3" src="https://img.shields.io/badge/engines-Stockfish%20%7C%20Maia-173F35?style=flat-square">
  <a href="CONTRIBUTING.md"><img alt="Pull requests welcome" src="https://img.shields.io/badge/PRs-welcome-D9A84E?style=flat-square"></a>
</p>

<p align="center">
  <img src="assets/demo.gif" alt="Kibitz showing ranked arrow hints and the settings panel over a lichess board" width="720">
</p>

<p align="center"><sub>Real Maia 3 hints on lichess. The arrows update after 1.e4.</sub></p>

> **Fair play and risk.** Kibitz is for analysis, study, and unrated
> practice. Do not use engine or opening guidance in rated games, tournaments,
> or any game where outside help is not allowed. Respect your opponents and
> the rules of the sites you use. The authors and contributors are not
> affiliated with lichess or chess.com and accept no responsibility or
> liability for account bans, suspensions, rating loss, or any other
> consequence. You use this software at your own risk. Read the full
> [disclaimer](DISCLAIMER.md).

## Contents

- [What you get](#what-you-get)
- [Standalone coach board](#standalone-coach-board)
- [Install a release](#install-a-release)
- [Quick start](#quick-start)
- [Engines](#engines)
- [Settings](#settings)
- [Maia 1](#maia-1)
- [Maia 3](#maia-3)
- [chess.com](#chesscom)
- [Troubleshooting](#troubleshooting)
- [Hint API](#hint-api)
- [Privacy](#privacy)
- [Changelog](#changelog)
- [Disclaimer](#disclaimer)
- [Contributing](#contributing)
- [License](#license)

---

## What you get

- [Browser coaching](https://darshanlarekal.github.io/Kibitz/): full-game
  review, Play vs Stockfish, personal puzzles, opening explorer, study plans
  and local progress.
- **Installable offline web coach:** after the first visit, the board, opening
  book and Stockfish work without a connection from the hosted site.
- Numbered arrows for the top 1 to 5 moves, with matching chips and three color presets.
- Win odds and eval score in a draggable panel.
- Stockfish Lite and Full, Maia 1 (1100 to 1900), and Maia 3 (5M, 23M, 79M).
- Offline Stockfish Lite in the extension: when the local server is off, the
  default Lite hints use a bundled Stockfish 19 Lite browser engine.
  Stockfish Full, Maia and the local coach page still use `127.0.0.1:4173`.
- **Opening focus in the extension:** the K panel lists every named opening
  plan compatible with the moves already played, filtered as the game
  progresses and searchable by name or ECO. Pick a full line without knowing
  opening names in advance, or browse the full book in the toolbar popup. It
  guides your moves with a dashed book arrow; **Unrated games only — not for
  rated play** is shown in the popup and panel. After a deviation, pick a
  named direction from the panel.
- Maia 3 rating, temperature, and Top P controls in the K panel and toolbar popup.
- Separate board readers for lichess and chess.com.
- Local analysis: the extension talks to your engine at `127.0.0.1:4173` when
  it is available and to the built-in Lite engine otherwise. The standalone
  board uses Stockfish in the browser. AI explanations are optional and off by default.
- **Play Stockfish** on the standalone board with four levels, optional
  opening focus, live coach hints and move verdicts, takeback, resignation and
  Review game.
- Copy PGN and position links from the standalone board.
- **Open in Kibitz Web** from the Lichess or Chess.com K panel with the current
  position in the URL fragment.
- Chromium 103+ and Firefox 140+ from the same extension code. The built-in
  offline engine needs Chromium 113+ or Firefox 140+; older Chromium versions
  fall back to the server. Mozilla signs the Firefox release for installation
  across browser restarts.
- Keyboard shortcuts: `H` hide, `A` arrows, `P` panel, `X` pause, `R` re-sample.
- Low-time Stockfish fallback: depth 8 under 20 seconds, one move under 10.

---

## Install a release

Download **Source code (zip)** and your browser package from the
[latest release](https://github.com/darshanlarekal/Kibitz/releases/latest).
Extract the source for the local server and follow the [quick start](#quick-start)
or [manual setup](#manual-setup). The standalone board needs no extension.

For the overlay, install the package for your browser and refresh any open
Lichess or Chess.com tabs:

- **Chromium:** extract `kibitz-chromium-<version>.zip`,
  open `chrome://extensions`, turn on Developer mode and load the folder.
- **Firefox 140+:** open the signed `kibitz-firefox-<version>.xpi`
  in Firefox, or choose **Install Add-on From File** in `about:addons`.
  It stays installed after Firefox restarts.

To verify both browser packages, download [SHA256SUMS.txt](https://github.com/darshanlarekal/Kibitz/releases/latest/download/SHA256SUMS.txt)
to the same folder and run `sha256sum -c SHA256SUMS.txt`.

The extension works for Stockfish Lite hints immediately after installation.
With the server stopped, the popup shows **Stockfish Lite (built-in) ready**
and marks the other engines **(requires server)**. Start the local server
when you want Stockfish Full, Maia or the local coach page.

**Firefox for Android 142+:** Stockfish Lite hints use the extension's
built-in engine. Stockfish Full, Maia and the local coach page need the server
reachable at `127.0.0.1:4173` on the phone. Installing the extension alone
does not connect to a computer on your network. For a signed release, save
the `.xpi` to the device. Under
Settings → About Firefox, tap the Firefox logo five times, then go back to
Settings → Install Extension from File. Select the XPI and tap Add.
See [Mozilla's Android instructions](https://extensionworkshop.com/documentation/publish/install-self-distributed/#install-addon-from-file-android).
Local builds are unsigned.

---

## Quick start

1. Run the interactive installer:

   ```
   ./scripts/setup.sh
   ```

2. Choose `1` for the standard setup, or `4` for everything including the
   Maia engines.
3. Load the extension when the script shows the browser steps.
4. Start the server with option `6`, or run `npm start`, when you want
   Stockfish Full, Maia or the local coach page. Stockfish Lite hints already
   work with the built-in engine.
5. Open lichess or chess.com and allow local network access if the browser
   asks.

The setup script is the recommended path. It checks the machine, installs
dependencies, builds both browser packages, and can add the Maia engines. It
never uses root and does not load the extension for you, because that last
step happens in the browser. `npm run setup` runs the same script.

---

## Requirements

Core:

- Linux is the supported path for the setup script and Maia builds. The Node
  server and extension are portable, but the one-command installer targets
  Linux. Developed on EndeavourOS and Arch.
- Node 18 or newer, with npm.
- Chromium 103+ (Helium, Chrome, or a compatible browser), or Firefox 140+.
  Built-in offline Stockfish Lite hints need Chromium 113+ or Firefox 140+;
  older Chromium versions use the local server.
- Port `4173` free when running the local server.
- Network access for `npm install`.
- Service Worker support for the offline hosted site; installing the web app
  uses your browser's normal install flow.

The Node server is optional for Stockfish Lite overlay hints, which work from
the extension's built-in engine. It is required for Stockfish Full, Maia, the
local coach page and the server-side setup and verification tools.

Optional Maia 1:

- x86_64 CPU.
- `git`, `curl`, `meson`, `ninja`, `g++`, `bsdtar`.
- No root. The setup downloads the Arch OpenBLAS package into `engines/deps`
  and builds lc0 locally.
- About 900 MB of disk space during the build.

Optional Maia 3:

- `uv` is recommended. It creates a Python 3.12 environment.
- Python 3.12, CPU PyTorch, and the `maia3` package.
- About 4 GB free during setup, including the model cache.
- No GPU required.

The server itself is a small Node process. Engines are launched on demand and
switched from the toolbar popup.

---

## Setup script

```
./scripts/setup.sh
```

Menu:

```
1   Standard setup      Node dependencies + extension
2   Add Maia 1          lc0 + 9 human networks
3   Add Maia 3          PyTorch + 5M / 23M / 79M
4   Everything          standard + both Maia
5   Doctor              inspect, change nothing
6   Start server        http://localhost:4173
7   Repair / reset      rebuild or clear engines
0   Exit
```

It checks Node, npm, disk space, dependencies, generated scripts, the server
port, Maia binaries, Python imports, and checkpoints. Failures print the tail
of the command log. Logs are at `/tmp/kibitz-setup-*.log`.

Non-interactive flags:

```
--standard   Node dependencies and extension build
--maia       Maia 1: lc0, OpenBLAS and 9 networks
--maia3      Maia 3: CPU PyTorch and 5M/23M/79M checkpoints
--all        all three of the above
--verify     doctor, changes nothing
--start      start the coach server
--yes        accept setup prompts
--force      reinstall Node dependencies and rebuild
--no-color   plain output
--help       usage
```

Example:

```
./scripts/setup.sh --all --yes --start
```

The repair menu requires typing `reset` for destructive actions. The reset
actions only remove paths under `engines/`.

---

## Manual setup

If you prefer to do it yourself:

```
npm install
npm run build:packages
npm start
```

Chromium:

1. Open `chrome://extensions` and turn on Developer mode.
2. Choose Load unpacked and select `dist/chromium/`.

Firefox 140+ local build:

1. Open `about:debugging#/runtime/this-firefox`.
2. Choose Load Temporary Add-on and select `dist/firefox/manifest.json`.

With `zip` installed, the build also writes `dist/kibitz-chromium-<version>.zip`
and `dist/kibitz-firefox-<version>.zip`. The local Firefox build is unsigned
and disappears on restart when loaded temporarily. For a persistent install,
use the signed XPI from the [latest release](https://github.com/darshanlarekal/Kibitz/releases/latest).

After changing an overlay or driver, run `npm run build:ext` and
`npm run build:packages`. Reload the extension and refresh the site.

The standalone coach board is at http://localhost:4173 after `npm start`.

### Signing the Firefox build

Maintainers sign each Firefox release through Mozilla before publishing.
Skip this step for local builds.

Create an AMO API key and secret in the
[Firefox developer hub](https://addons.mozilla.org/developers/addons), then
export them in your shell:

```
export WEB_EXT_API_KEY="..."
export WEB_EXT_API_SECRET="..."
npm run sign:firefox
```

The script builds both packages and submits the Firefox folder to AMO as an
unlisted add-on. It replaces `dist/kibitz-firefox-<version>.xpi` only after
successful signing and writes checksums for the Chromium ZIP and signed XPI.
Run `npm run verify:release -- --signed` and upload the Chromium ZIP, signed
XPI and `SHA256SUMS.txt` from that same build, replacing any staged ZIP.
For local unsigned builds only, use `npm run checksums` and
`npm run verify:release` instead.
The API secret is read from the environment and never written to the repo.

---

## Engines

| Engine | ID | Model | Notes |
| --- | --- | --- | --- |
| Stockfish Lite | `lite` | Small WASM NNUE | Fast, low memory, the default; built into the extension when the server is off |
| Stockfish Full | `full` | 95 MB WASM NNUE | Stronger, slower to load, about 600 MB RAM; local server required |
| Maia 1 | `maia-1100` to `maia-1900` | lc0 + one network per rating | One node, human-like, about 110 MB RAM; local server required |
| Maia 3 5M | `maia3-5m` | Chessformer 5M | Fast CPU transformer, rating-conditioned; local server required |
| Maia 3 23M | `maia3-23m` | Chessformer 23M | Better accuracy, larger checkpoint; local server required |
| Maia 3 79M | `maia3-79m` | Chessformer 79M | Best accuracy, about 600 MB RAM; local server required |

When the local server is unreachable, the extension serves Stockfish Lite
hints from its bundled offline engine and marks the other engines as needing
the server. Starting the server restores them automatically. The built-in
engine needs Chromium 113+ or Firefox 140+.

Stockfish uses the configured depth. Maia 1 uses one node, so depth does not
apply. Maia 3 uses a single policy pass, so depth does not apply either.

The engine can be changed while a game is open. Switching between Stockfish,
Maia 1, and Maia 3 restarts the engine process. Changing Maia 3 rating,
temperature, or Top P takes effect on the next hint without a restart.

---

## Settings

Open the toolbar popup for every setting, or the `K` button for the in-game
controls. While the panel is visible, it checks the local server every two
seconds. The line under Engine shows whether the engine is loading, searching
or ready, and how many searches are waiting. It falls back to the built-in
Stockfish Lite engine when the server is unreachable. With the server off,
Lite reads **Stockfish Lite (built-in) ready** and another selected engine
says **Server offline · built-in Lite only**. The popup marks server-only
engines **(requires server)** and links the hosted **Web coach** board.
**Selected engine inactive** means the server is running a different engine,
for example after changing the selection while hints are paused.

- Top moves: 1 to 5.
- Arrow colors: choose **Classic** (the original greens), **High contrast**
  (bright colors with dark outlines), or **Color-blind safe** (an outlined
  Okabe-Ito palette) in the K panel on either site. The current hints change
  color without a new search. The widest arrow and the number 1 always mark
  the top move. Try the outlined presets if the greens blend into the light
  or dark squares on Lichess Brown or Blue, or on Chess.com Green.
- Engine: Stockfish Lite or Full, a Maia 1 rating, or a Maia 3 model.
  Stockfish Lite works built in when the server is off.
- Depth: 8 to 18 for Stockfish.
- Coach: Auto, White, or Black.
- Opening focus: in the K panel, pick from the named openings available at
  the current position (or use **Clear** to return to that list). The toolbar
  popup can also search the bundled opening book by name or ECO and select a
  line such as `Italian Game`. The K panel shows **On line · Play Bc4**, draws
  a dashed ivory book arrow for your next move, and lists named directions
  when you or the opponent leave the line.
  **Unrated games and study only — do not use opening guidance in rated
  games.** Clear it from the panel or popup. The book is shipped inside the
  extension, so this works without a server or network connection.
- Opponent hints: off by default.
- Eval bar: show the panel's win odds along the board edge, with White's share
  on White's side. Off by default. `A` leaves it visible, `H` hides it.
- Maia 3 rating: 600 to 2600.
- Maia 3 Temperature and Top P: change either setting in the K panel or
  toolbar popup. At temperature 0, Maia chooses its best move and disables
  Top P. Raising the temperature restores your last Top P setting.
- Copy FEN, Open analysis and Open in Kibitz Web: K panel and toolbar popup.
  Open in Kibitz Web carries the current position in the URL fragment.
- Copy line: in the extension's K panel, copy the first hint and its
  continuation in algebraic notation, with the position score when available.
  For example: `Nf3 Nc6 Bb5 (+0.3)`. Maia may return just one move. The
  button is unavailable when there is no current hint for the coached side.
- Hints (Active / Paused): K panel toggle to pause or resume hint requests.

On touchscreens and narrow boards, tap `K` to open or close the panel.
Tap **Active** to pause hints or **Hide arrows** to keep the odds without
the arrows. With Maia 3 temperature above zero, tap **Re-sample** for
another suggestion. Scroll inside the panel for the remaining controls.

Keyboard shortcuts:

- `H` hides or shows the whole overlay.
- `A` toggles the arrows while leaving the K button and panel.
- `P` opens or closes the K panel. Focus moves to the Hints button.
- `Escape` inside the panel closes it and returns focus to `K`.
- `X` pauses or resumes hint requests (clears existing arrows and stops new requests until resumed).
- `R` re-samples Maia 3 when temperature is above 0.

Letter shortcuts are ignored while typing in an input, textarea, select,
or contenteditable element, and when a modifier key is held.

Screen readers announce the recommended move and evaluation without moving
focus. You also hear errors such as “engine timed out”. Opponent moves are
announced only when Opponent hints is on. Hiding the arrows silences the
announcements.

Low-time behavior:

- With Stockfish, under 20 seconds Kibitz uses depth 8.
- Under 10 seconds it shows only the top move.
- The configured depth and top-move count remain the ceiling.
- The K panel shows the remaining time and the active fallback.
- Analysis pages and Maia engines are unchanged.

The popup, the K panel, and every open tab share settings through
`chrome.storage`. Dragging the K button moves the panel and the position is
remembered.

Settings are also available from the page console:

```js
__kibitzOverlay.configure({
  engine: "maia3-5m",
  maia3Elo: 1800,
  maia3Temp: 0,
  maia3TopP: 0.9,
  multiPv: 3,
  showOpponent: false,
  myColor: "auto",
  depth: 12,
});
```

`myColor` defaults to `"auto"`, which follows the side at the bottom of the
board. Set `"white"` or `"black"` to pin a side.

---

## Maia 1

Maia 1 is lc0 plus one human-trained network per rating from 1100 to 1900.
Set it up once:

```
npm run setup:maia
```

or choose option `2` in the setup menu.

This downloads the pinned Arch OpenBLAS package into `engines/deps`, builds
lc0 v0.32.1 in `engines/lc0`, and fetches the nine networks into
`engines/maia`. Setup checks the package before extraction, checks the lc0
revision before building, and verifies the SHA-256 of each compressed network
before installing it.

Maia 1 runs at one node, which is its intended operating point. Results are
deterministic and human-like. Its eval scores are not a Stockfish search.

---

## Maia 3

Maia 3 is a rating-conditioned Chessformer from the same lab, running through
a small Python and PyTorch UCI engine. Set it up once:

```
npm run setup:maia3
```

or choose option `3` in the setup menu.

This creates a Python 3.12 venv in `engines/maia3-venv`, installs CPU
PyTorch and the `maia3` package, and caches the 5M, 23M, and 79M checkpoints
in `engines/maia3-hf`. Setup pins the maia3 Git commit and each model
revision, then checks the checkpoint SHA-256 values. The server opens those
local snapshots directly. It does not fetch a newer model when you switch
engines.

The 5M model is the fastest on CPU. The 79M model is the most accurate. A
model load takes about two seconds on this machine; hints are usually under
half a second.

Maia 3's eval chip comes from its WDL head, not a search. It is a
human-outcome estimate, not a Stockfish centipawn score. The extension sends
a FEN, so the transformer history is padded with the current position rather
than the full game. Analysis pages use the FEN field too.

### Sampling

Temperature and Top P only apply to Maia 3.

- Temperature `0` is argmax and deterministic.
- Above `0`, Maia 3 samples a move from its policy.
- Top P keeps the smallest set of moves whose probabilities add up to P,
  renormalizes, and samples from that set. `1.0` keeps all moves. Lower
  values cut the unlikely tail. It only matters when temperature is above 0.
- The sample becomes the primary arrow; the others are the top policy
  alternatives. A sample outside the ranked list has a `·` score. Win odds
  still use the position evaluation, not the sampled arrow.

---

## chess.com

Chess.com and lichess use separate board readers and share the request
lifecycle. Chess.com reads piece and square classes, last-move highlights,
and the move list when it is available.

Kibitz coaches one side at a time. With Opponent hints off, only your side
gets arrows on live games, analysis, and review. Bot games work. Board and
piece themes do not break the reader, because it uses DOM classes rather than
colors.

If the browser asks for local network access on chess.com, allow it. The
extension background makes the request to `localhost:4173`, so Firefox local
network rules do not block the board reader.

---

## Live games vs analysis

Lichess uses the running clock on live boards. On analysis and review boards,
and on Chess.com, the board reader uses the position and move information
instead. Both sites update win odds on either turn. Opponent hints only
controls whether the opponent's arrows and chips are drawn.

On lichess, Auto coaches the side at the bottom of the board and the K panel
shows the detected color next to Auto. Flipping the board switches Auto, so
set Coach to White or Black to pin your side. On chess.com, Auto remembers the
coached color per `/game/` URL, and bot games follow the current board
orientation. The Coach setting always wins.

Kibitz targets standard chess. Chess960, Horde, Crazyhouse, and other variants
are not supported; an unsupported position shows a short error chip instead of
hints.

Kibitz uses castling rights from the shown FEN or replays moves when they
match the shown board. If neither source proves castling rights, the fallback
does not suggest castling.

---

## Reliability and performance

- The overlay only reacts to board and move-list changes, not clocks or chat.
- Moves and drags are allowed to settle before a position is read.
- Arrows stay visible while a piece is lifted and update after the read
  settles.
- A transient or mid-animation read is never cached.
- Navigation to a new game or analysis board resets the position state.
- Each tab tags its hints with a client id and sequence number. A newer
  request cancels the older search for that tab.
- Impossible positions are rejected before they reach an engine, including
  adjacent kings and a side that just moved still in check.
- A crashed engine is restarted automatically, and a hung search is stopped
  by a watchdog.
- When the local server is unreachable, Stockfish Lite hints run in a bundled
  Stockfish 19 Lite worker inside the extension: an offscreen document on
  Chromium 113+ and the background page on Firefox. Starting the server
  switches back automatically.
- The built-in engine has its own queue, per-tab cancellation, search and
  startup watchdogs, worker crash recovery and a 300-result cache for the
  same position, depth and Top moves.
- Play uses the same local Stockfish engine and cached analysis pipeline as
  the board, so replies, hints and move verdicts stay consistent offline.
- The hosted site's service worker precaches the app shell, opening book,
  chessboard assets and Stockfish WASM under the Pages scope. Offline
  navigation serves the cached board, and only same-origin GET responses are
  cached.
- The server reuses results for the same position, engine and settings.
  Browsers don't cache hint responses, so each request uses the current
  engine and can cancel older work. Maia 3 samples are never cached.

The server binds `127.0.0.1` only. Model downloads during setup come from
GitHub and Hugging Face. Built-in Stockfish Lite analysis stays inside the
browser process and needs no server. See [Privacy](#privacy) for what happens
when you open a position on lichess.org.

---

## Troubleshooting

To report a problem, open the toolbar popup on the affected tab and choose
**Copy diagnostics**. Paste the JSON into the bug report after reviewing it.
It includes versions, site access, available engines, queue and search state,
and the last hint request status. A `null` value means the information wasn't
available. `search-timeout` means a search hit the server's time limit and
the engine hasn't completed another search since.

The default report excludes positions, moves and page URLs. **Copy with FEN**
adds the current position for cases you can share. Neither button uploads
the report.

No arrows:

1. Stockfish Lite (the default) runs without a server. If the panel says
   **Server offline · built-in Lite only** or shows a `server offline` chip,
   the selected engine needs the local server: switch to Stockfish Lite, or
   start the server with `npm start` (or option `6` in the setup script).
2. Check the K panel or popup version. If it does not match the build, reload
   the Kibitz card and refresh the site.
3. Allow local network access for lichess and chess.com.
4. Check the server status with `./scripts/setup.sh --verify`.

`server offline` chip:

The selected engine needs the local server, or the built-in engine could not
start. Switch to Stockfish Lite for offline hints, or start the server with
`npm start` and check its status with `./scripts/setup.sh --verify`. The
built-in engine needs Chromium 113+ or Firefox 140+; Chromium 103–112 falls
back to the server.

`allow local server access` chip:

The extension does not have permission to reach `127.0.0.1:4173`. Allow local
network or site access for the extension, reload the game tab and retry.

Other error chips:

| Chip | What it means | First fix to try |
| --- | --- | --- |
| `server offline` | The selected engine needs the local server, or the built-in engine could not start. | Switch to Stockfish Lite for built-in hints, or start the server with `npm start` and run [`./scripts/setup.sh --verify`](#setup-script). The built-in engine needs Chromium 113+ or Firefox 140+. |
| `allow local server access` | The extension is missing permission to reach `127.0.0.1:4173`. | Allow local network or site access for the extension, then reload the game tab. |
| `coach error` | The hint request failed, for example because the engine failed (HTTP 500), the built-in engine failed, or the server was busy (HTTP 503). | Wait for other searches to finish. If the error persists, restart the server with `npm start` and run [`./scripts/setup.sh --verify`](#setup-script). |
| `engine timed out` | A hint took longer than 30 seconds for Stockfish or Maia 1, or 60 seconds for Maia 3. | Lower Depth or Top moves for Stockfish, or let Maia finish warming up. |
| `position unsupported` | The board could not be read as a legal standard position, or the server rejected the position. | Check that the game is standard chess, not a variant such as Chess960. Refresh if the board was still loading. |
| `engine not installed` | The selected engine is unavailable. | Switch to Stockfish Lite or run [`./scripts/setup.sh --verify`](#setup-script) to check the engine files. |

Port 4173 is busy:

Another program owns the port. Find it with `ss -ltnp | grep 4173`. The
extension expects `4173`, so stop the other program or restart your machine's
service.

Maia 1 does not start:

- Check `libgfortran.so.5` is installed. On Arch: `sudo pacman -S gcc-fortran`.
- Run option `7`, reset Maia 1, and install again.
- The build log is at `/tmp/kibitz-setup-*.log`.

Maia 3 does not start:

- Run `./scripts/setup.sh --verify` to check the Python environment and
  checkpoints.
- The first use of 23M or 79M can download a checkpoint. The setup caches all
  three, so this normally does not happen.
- If the venv is broken, use option `7` to reset Maia 3 and install again.

Extension changes do not appear:

Content scripts are cached until the extension reloads. Reload the Kibitz
card in Chromium, or the temporary add-on in `about:debugging` for Firefox,
then refresh every open lichess and chess.com tab.

Server code changes do not appear:

Restart `node server.js`. The setup script can start it and prints the PID and
log path.

---

## Hint API

```
GET /api/health
GET /api/engines
GET /api/engine?name=lite|full|maia-1500|maia3-5m    (x-kibitz-client required)
GET /api/hint?fen=<fen>&depth=12&multipv=3             (x-kibitz-client required)
GET /api/hint?moves=e4,e5,Nf3&depth=12&multipv=3&elo=1500&temperature=0&topP=1
```

`/api/engine` accepts `lite`, `full`, `maia-1100` through `maia-1900`, and
`maia3-5m`, `maia3-23m`, or `maia3-79m`. The engine choice is global and
persists until another switch. Hints use the active engine; the `engine` query
parameter on `/api/hint` is no longer used. Hints accept `elo` for Maia 3 and
`temperature` and `topP` for Maia 3. `/api/health` identifies the Kibitz
server and reports the active engine and readiness. `/api/engines` lists
every engine and whether its files are installed.

`/api/engine` and `/api/hint` require an `x-kibitz-client` header and are
limited to the lichess, chess.com, and extension origins. `/api/health` and
`/api/engines` are read-only. For manual requests, add
`-H "x-kibitz-client: local"` to curl.

Send `fen` for a known position, or `moves` for SAN history from the standard
start. The site adapters send `boardFen` with move history when they can
read the layout and turn but cannot verify all of the FEN fields locally.
Only a replay that reaches the shown position can supply the missing rights.

The response includes the FEN, turn, engine id, best move, ranked lines, and
a separate position `eval`. Terminal positions have a `terminal` reason
instead of engine lines.

---

## Standalone coach board

[Open the coaching board](https://darshanlarekal.github.io/Kibitz/), or use
http://localhost:4173 after `npm start` from the current source. Choose
**Try an example game** to start with a short checkmate. The board uses
Stockfish Lite in a browser worker. No extension, local server, account or
AI provider is needed on the hosted site. Maia engines and live overlays are
not part of the website. See the [hosting and storage policy](PRIVACY.md).

After the first visit, the hosted site caches its board, opening book and
Stockfish engine for offline use and shows **Available offline** in the footer.
Reload while online to pick up a new version. Choose **Install app** (or
**Install** / **Add to Home Screen**) when your browser offers it. The Kibitz
icon opens a fresh board, and supported browsers show shortcuts for Review,
Puzzles, Study plan and Play Stockfish. You can also bookmark
[Review](https://darshanlarekal.github.io/Kibitz/#review),
[Puzzles](https://darshanlarekal.github.io/Kibitz/#puzzles),
[Coach](https://darshanlarekal.github.io/Kibitz/#coach) or
[Play](https://darshanlarekal.github.io/Kibitz/#play).

To open a line with its move history, try
[1. e4 e5 2. Nf3](http://localhost:4173/?moves=e4,e5,Nf3). List the moves
in algebraic notation, separated by commas, without move numbers. Encode
`+` as `%2B` and `#` as `%23`. To start from a specific position, add
`&moves=...` to a `?fen=` link. If a move is illegal, the board returns
to the link's starting position instead of loading a partial line.

Drag a piece or type a move in the **Move** field and press Enter. Use
algebraic notation (`Nf3`, `O-O`, `a8=Q`) or the starting and ending squares
(`g1f3`, `e1g1`, `a7a8q`). Screen readers can read the turn and each piece's
square from the board image.

Choose a move in **Moves** to revisit the position and its verdict. Use
**Undo** and **Redo** to step back and forward. With a move focused, use
Left and Right to step through the list, or Home and End to jump to the
first and last moves. Replaying the same move keeps the rest of the line.
Playing a different move replaces everything after that position.

After playing a move, choose **Save PGN** beside **Moves** to download
`kibitz-study.pgn`. The file includes the starting position, moves through
the selected position, result, and any verdicts and alternatives the coach
has finished calculating. Wait for the last verdict if you want it in the
file. Saving doesn't send the game anywhere.

Choose **Copy PGN** to copy that same PGN to the clipboard. **Copy position
link** beside Flip board copies a `#?fen=...` URL for the current position;
opening it loads the same position on the board. Both buttons report Copied
or Copy failed.

### Play Stockfish

Choose **Play** to start a local game against Stockfish in the browser.
Pick White or Black and a level: **Gentle** (depth 4), **Club** (depth 8),
**Sharp** (depth 12) or **Master** (depth 16). Stockfish replies on its turn;
your moves stay on the board, and the coach shows move verdicts plus an
optional **Show best move** hint and arrow while it is your turn.

**Take back** removes your last move and the engine’s reply. **Resign** marks
the result, **New game** starts over with the current settings, and
**Review game** opens the finished line in Review with the result kept for
PGN export. While Play is active, the board’s New game, Undo and Flip
 controls work with the game instead of the previous study line.

**Opening focus** is optional. Search the bundled opening book by name or ECO
code in Play setup and choose a line such as `Italian Game` (`C50`). During
the game, the opening card shows whether you are on the selected line and the
next book move. **Play** on that card follows the line. With **Opponent
follows book moves** enabled, Stockfish plays the book replies while they are
available; turn it off to face normal Stockfish while the coach still guides
your opening moves.

If you or the opponent leave the selected line, the card shows the current
opening and **Choose a named direction** lists the book continuations from
the board. Picking one plays that move and makes it your new focus. Once no
named continuations remain, Play falls back to normal Stockfish analysis.
**Stop focus** hides the card and continues the game normally.

### Review a game

Choose **Import PGN** and paste or upload one standard Chess.com or Lichess
game, or choose **Review this game** after playing a line. The importer
accepts comments, annotations and custom FEN starts. Export the main line
without variations. The limit is 200,000 characters and 2,000 half-moves.
An invalid game leaves your original board intact.

Choose your side and a depth. Stockfish checks every move, even if you
stepped back. Stop a review or change tools to cancel it. Select a row or
scrub the graph to revisit a position. **Try instead** opens the engine line
on a separate board. **Save full PGN** includes verdicts for the entire game.
It keeps the imported result, including resignations and agreed draws.
An unfinished prefix or a new continuation does not inherit that result.

Kibitz accuracy is a study aid, not a site rating. Each move starts at 100
and loses one point per percentage point of winning chance lost by the mover.
The chance estimate is `100 / (1 + exp(-0.00368 × centipawns))`. Mate is
0 or 100, and a drawn position is 50. In mate lines, mistakes score at most
50 and blunders at most 25. A side's score averages its moves. Missed chances
include losing or delaying a forced mate, falling below 70% from a winning
position, or overlooking a better capture while winning. They may overlap
the mistake and blunder counts.

### Explore openings

Open **Openings** and play a named continuation, or search for a name or ECO
code such as `C60`. The search loads a line on the board. Use **Undo** to
explore another branch. Kibitz matches the position, not just the move order.
Outside the book it labels the last known opening. The
[Lichess opening database](https://github.com/lichess-org/chess-openings)
ships with the board; it doesn't make remote queries or estimate popularity.

### Track progress

Leave **Save this review in this browser** checked to reopen a game later
in **Progress**. The newest 30 reviews are kept on this device. Repeating
a review of the same line as the same side updates the score in place.
The trend compares the newer half of scored games with the earlier half,
in percentage points. Your average counts each scored game once.
Choose **Remove** for one game or **Clear review history** for all games.

### Practice your mistakes

**Puzzles** draws from the current review and your saved games, using the
side selected for each game. Try the engine's better move without seeing the
evaluation or arrow. The opponent replies automatically for up to five
half-moves. Type a move or play it on the board. **Reveal line** shows the
answer but doesn't mark it solved. **Retry** restarts the position and
**Return to game** restores the original board, line and orientation.

### Get a study plan

After reviewing a game, open **Coach**. The local plan explains turning
points and suggests drills using up to 20 reviews. Select a decision to
revisit it. Under **Player profile and memory**, save your rating, goal and
guidelines, or delete them. The extension's **Local coach & memory** link
opens the standalone coach at `http://localhost:4173/#coach`. It never reads
a live game from the extension.

**Ask an AI coach** is optional. Use the full OpenAI-compatible chat URL:
`http://127.0.0.1:11434/v1/chat/completions` for Ollama or
`http://127.0.0.1:1234/v1/chat/completions` for LM Studio. Start the provider
and enter the name of a model you installed. For hosted providers use HTTPS,
a restricted key and a provider that explicitly supports browser requests.
Set the highest per-million token price and your budget. The estimate uses
one input token per UTF-8 byte, 256 extra tokens for framing and your reply
limit (64–800). Only a provider-side cap can guarantee your bill.

Check the disclosure and opt in for one request. If your browser blocks the
connection, use the local board and allow its exact origin in the provider's
CORS settings. Do not disable browser security. Treat model output as advice:
it can be wrong and never changes Stockfish's scores.

---

## The no-install alternative

The lichess overlay can also be injected through opencode browse without the
extension. It disappears on reload. The extension is the version that stays,
and it also supports chess.com.

---

## Layout

- `server.js` - static server and hint API; launches Stockfish, lc0, and the
  Maia 3 Python engine on demand.
- `overlay.js` - lichess overlay: position reading, arrows, settings.
- `extension/driver.js` - lichess board and clock observations.
- `extension/hint-driver.js` - request, cancellation, caching, and repaint
  lifecycle shared by both adapters.
- `extension/opening-guide.js` - local opening progress, search, direction
  lookup and book loading shared by the popup and both overlays.
- `extension/content.js` - generated lichess content script.
- `extension/chesscom-overlay.js` - chess.com overlay and position reader.
- `extension/chesscom-driver.js` - chess.com board watcher.
- `extension/chesscom-content.js` - generated chess.com content script.
- `extension/background.js` - local server relay with the built-in Stockfish
  fallback shared by both browsers.
- `extension/engine-host.js` - UCI host for the bundled Stockfish worker.
- `extension/engine-runtime.js` - generated classic runtime for offline hint
  validation and formatting (chess.js plus `hint.js`).
- `extension/offscreen.html`, `extension/offscreen.js` - Chromium MV3
  offscreen document that hosts the bundled worker when the server is off.
- `extension/manifest.json` - shared MV3 manifest; the Firefox build changes
  the background declaration, removes the Chromium-only offscreen permission
  and adds the Gecko settings.
- `extension/popup.html`, `popup.css`, `popup.js` - toolbar popup.
- `extension/diagnostics.js` - fields included in copied diagnostic reports.
- `extension/icons/` - toolbar and store icons.
- `scripts/build-extension.mjs` - builds both content scripts and the engine runtime.
- `scripts/build-chromium.mjs` - builds the Chromium folder and zip.
- `scripts/build-firefox.mjs` - builds the Firefox folder and AMO zip.
- `scripts/package-utils.mjs` - shared browser package staging, bundled
  engine assets/licenses, and generated `openings-book.tsv` (Lichess book
  with UCI move sequences) for the extension.
- `scripts/checksums.mjs` - writes or verifies the published asset checksums.
- `scripts/sign-firefox.sh` - signs the Firefox build through AMO.
- `.github/workflows/ci.yml` - tests, packages, lints, and uploads artifacts.
- `scripts/setup.sh` - interactive installer and doctor.
- `scripts/setup-maia.sh` - lc0 and Maia 1 setup.
- `scripts/setup-maia3.sh` - Python and Maia 3 setup.
- `engines/` - local engine builds and networks, gitignored.
- `dist/` - generated Chromium and Firefox folders, zips, and checksums,
  gitignored.
- `assets/` - logo, mark, and the demo GIF.
- `LICENSE` - MIT.
- `PRIVACY.md` - local-only data policy.
- `CHANGELOG.md` - release history.
- `docs/releases/` - release notes.
- `DISCLAIMER.md` - fair play and liability notice.
- `CONTRIBUTING.md` - development and pull request guide.
- `THIRD_PARTY.md` - engine and asset licenses.
- `coach.js` - in-page Stockfish worker for the no-install variant.
- `app.js`, `index.html`, `styles.css`, `engine.js` - standalone coach board.
- `training/` - Play, reviews, openings, puzzles, progress and coaching on that board.
- `pwa.js` - service worker registration, install button and offline status.
- `scripts/build-site.mjs` - static GitHub Pages distribution and generated `sw.js` offline precache.

---

## Development

With Node and dependencies installed (`npm ci`), run `npm run build:site`
and serve **only** `dist/site/` over HTTP. For example, run
`python3 -m http.server 8080 --bind 127.0.0.1 --directory dist/site`
and open http://127.0.0.1:8080/. Don't open `index.html` as a local file:
module imports and the worker need a web origin. The **Coaching site**
workflow builds and tests `main` and deploys its artifact through the
`github-pages` environment. Set the Pages publishing source to GitHub
Actions. The site does not include the server, extension or optional models.

After changing the overlay or a driver:

```
npm run build:ext
npm run build:packages
```

That writes the generated content scripts and both browser packages. Reload
the extension and refresh the site.

The doctor reports installed engine revisions and checks cached models
against [the engine pins](scripts/engine-pins.js) without downloading files:

```
./scripts/setup.sh --verify
```

If a revision or checksum differs, setup stops rather than silently replacing
your files. Check the reported path first. Move a modified installation aside
before reinstalling it, or use the setup menu's repair option if you no longer
need it. These pins cover the engine sources, OpenBLAS and model weights,
not the system compiler, PyTorch or all transitive Python packages.

---

## Privacy

Kibitz has no accounts, telemetry, analytics, or remote Kibitz service. The
extension sends positions to the local server on port `4173` when it is
available and to its built-in Stockfish Lite engine when the server is
unreachable. If you choose **Open analysis**, the position goes to lichess.org
in the URL; **Open in Kibitz Web** and **Copy position link** keep positions
in URL fragments. The hosted site caches its static files, opening book and
Stockfish worker in browser Cache Storage for offline use, without caching
board positions or saved data. Settings, saved reviews and coaching profiles
stay in browser storage. An AI request sends your saved profile and selected
review facts directly to the provider you choose.
Read [PRIVACY.md](PRIVACY.md) for the full policy.

## Changelog

See [what’s new and fixed in 1.0.0](docs/releases/1.0.0.md) or
[CHANGELOG.md](CHANGELOG.md) for the full history.

---

## Disclaimer

Kibitz is for analysis, study, and unrated practice. Do not use engine
assistance in live or rated games, tournaments, or any game where outside
help is not allowed. Respect your opponents and the rules of the sites you
use.

The authors and contributors are not affiliated with lichess.org or
chess.com and accept no responsibility or liability for account bans,
suspensions, rating loss, tournament disqualification, lost games, data
loss, or any other consequence arising from the use or misuse of this
software. You use Kibitz entirely at your own risk.

Read [DISCLAIMER.md](DISCLAIMER.md) for the full text.

## Contributing

Issues and pull requests are welcome. Start with
[CONTRIBUTING.md](CONTRIBUTING.md).

Before opening a pull request:

```
./scripts/setup.sh --verify
npm run build:ext
npm test
npm run build:packages
```

Test a lichess analysis board and a chess.com bot game. Keep the two site
adapters separate, include a screenshot or GIF for UI changes, and do not
commit engine binaries, model weights, or logs.

## License

Kibitz is released under the [MIT License](LICENSE).

Copyright (c) 2026 Darshan Larekal.

The engines are separate programs with their own licenses. Stockfish, lc0,
and the Maia 1 networks are GPL-3.0. Maia 3 is AGPL-3.0. chess.js is
BSD-2-Clause and cm-chessboard is MIT. See [THIRD_PARTY.md](THIRD_PARTY.md)
for links and details.

The Kibitz badge and wordmark are original assets. The knight glyph comes
from Material Symbols (Apache-2.0), and the wordmark was set in Inter
(SIL OFL 1.1).

## Acknowledgments

- [Stockfish](https://github.com/official-stockfish/Stockfish) for the engine.
- [lc0](https://github.com/LeelaChessZero/lc0) and the
  [Maia project](https://github.com/CSSLab/maia-chess) for human-like play.
- [Maia 3](https://github.com/CSSLab/maia3) for the newer transformer models.
- [chess.js](https://github.com/jhlywa/chess.js) for move generation.
- [cm-chessboard](https://github.com/shaack/cm-chessboard) for the standalone
  board.
- lichess and chess.com for the boards this tool works over.

Kibitz is not affiliated with lichess.org or chess.com.
