# Third-party components

Kibitz is MIT licensed. The engines and some assets are separate works with
their own licenses.

## Engines

The browser packages and the static coaching site include the unmodified
Stockfish.js 19 Lite single-threaded worker and WASM from the locked
`stockfish@19.0.1` npm package under GPL-3.0, so Stockfish Lite hints still
work when the local server is not running. The GPL-3.0 license text ships as
`Stockfish-LICENSE.txt` in each browser package. The corresponding source is
the [Stockfish.js v19.0.1 archive](https://github.com/nmrugg/stockfish.js/archive/refs/tags/v19.0.1.tar.gz);
its [build instructions](https://github.com/nmrugg/stockfish.js/tree/v19.0.1)
use `npm ci && npm run build-single-lite` with Emscripten. The site's
**Licenses and source** page includes the same license and source links.
The setup scripts install and build the optional local Full and Maia engines
on your machine. No optional Maia weights are distributed.

| Component | Use | License | Upstream |
| --- | --- | --- | --- |
| Stockfish | Primary analysis engine, WASM through the `stockfish` npm package | GPL-3.0 | https://github.com/official-stockfish/Stockfish |
| lc0 | Maia 1 runtime | GPL-3.0 | https://github.com/LeelaChessZero/lc0 |
| Maia 1 networks | Human-like move prediction, 1100 to 1900 | GPL-3.0 | https://github.com/CSSLab/maia-chess |
| Maia 3 | Human-like transformer, 5M/23M/79M | AGPL-3.0 | https://github.com/CSSLab/maia3 |
| OpenBLAS | CPU backend for lc0, downloaded locally | BSD-3-Clause | https://github.com/OpenMathLib/OpenBLAS |

If you install and run Maia 3, its AGPL-3.0 terms apply to that component.
Kibitz communicates with it over UCI as a separate process.

## Libraries

| Component | Use | License |
| --- | --- | --- |
| chess.js | Move generation and FEN handling; bundled into the extension engine runtime | BSD-2-Clause |
| cm-chessboard | Standalone coach board | MIT |
| [Lichess chess openings](https://github.com/lichess-org/chess-openings/tree/48a8c0e733facfdc9a3723fe882e51ec28014074) | Named positions and main lines; bundled into the extension as `openings-book.tsv` | [CC0 1.0](training/openings-LICENSE.txt) |
| Node.js | Local server runtime | MIT |

The browser packages include the chess.js BSD-2-Clause license text as
`CHESSJS-LICENSE.txt` and the CC0 openings notice as `OPENINGS-LICENSE.txt`.
Stockfish Full, lc0, Maia 1 and Maia 3 are not redistributed; users install
them locally.

## Brand assets

| Asset | Source | License |
| --- | --- | --- |
| Knight icon in `assets/mark.svg` | Material Symbols `chess_knight`, Google | Apache-2.0 |
| Board pieces, unmodified standard sprite via cm-chessboard | [Cburnett, Wikimedia](https://commons.wikimedia.org/wiki/Category:SVG_chess_pieces/Standard) | [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) |
| Inter Display | Wordmark rendering | SIL OFL 1.1 |
| Kibitz badge and wordmark | Original composition for this project | MIT |

The Material Symbols license is available at
https://github.com/google/material-design-icons/blob/master/LICENSE.
The Inter license is available at
https://github.com/rsms/inter/blob/master/LICENSE.txt.

## Names

lichess.org and chess.com are trademarks of their respective owners. Kibitz
is an independent local tool and is not affiliated with either site.
