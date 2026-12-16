# DRAFT. A whiteboard shape is stored in light-space colour and filtered for a dark paper on screen

- Status: proposed (draft). devil: PROCEED-WITH-CONDITIONS on option A (DI1–DI16, amended the same day by A1–A4); B and E refused.
- Date: 2026-12-16 · Deciders: devil (ruling); the desktop builder

## Context

- A shape stores the hex it was drawn with. The chrome picks the next stroke from the theme ink: `#1e1e1e` on light, `#f8f9fa` on dark, or the host's `--hydrawn-ink` since 02d7a02 (2026-12-16).
- Measured on 0.6.99 over the 28 shipped themes: a rectangle drawn under a light theme keeps stroke (27, 26, 24); under 11 dark themes its contrast against the paper is 1.01–1.14. Four dark rows read 1.00 because the probe window missed the stroke; the direction holds, those four numbers are not proven.
- The engine already has the reference editor's dark filter (`export/palette.rs:118-135`), used by exports only. Every export sets the filter cell and then forces it to false (`wasm/export.rs:48-50`).
- Theme colours (paper, grid, accent) reach the canvas through the same `set_fill`/`set_stroke` as element colours.
- The in-process board has been mounted with the app's light/dark since a9d8cd1b0 (2026-11-05), so boards drawn under a dark theme with `#f8f9fa` ink can date from then. How many exist is unknown.

## Options

- **A. On-screen dark filter, opt-in.** A `DrawTheme` flag makes the engine filter element colours on screen; theme and interface colours skip it. Strokes are stored in light space.
- **B. CSS filter on the canvas.** Refused: it inverts pictures (`paint_image` draws them unfiltered), the paper, the selection and peer colours, and `invert(93%)` cannot reach a host paper outside [0.07, 0.93].
- **E. Keep per-theme stored ink.** Refused: it is the shipped behaviour and the cause of the defect.

## Scores (1–5)

Blast radius 3 · reversibility 2 · cost on failure 3 · **confidence 4 (worst)**: the plan's cost claim was wrong, its site list missed four paint paths, and "no migration" rested on a false premise.

## Conditions

- DI1: every test below is committed red before the fix; the draw-engine PR shows the red and the green commit.
- DI2: the new `DrawTheme` boolean carries `#[serde(default, alias = "<camelCase>")]`. Tests: absent → false; camelCase → true; existing fixtures parse unchanged. osionos renders with the flag on and checks a pixel, because an old engine ignores the field and `setTheme` drops bad JSON without an error.
- DI3: with the field absent, render fixtures are pixel-identical; `exportPng`/`exportSvg` bytes are identical for `dark_mode` false and true; the hydrawn suite is green with no snapshot update.
- DI4: the on-screen flag does not reuse the export cell. Tests: flag on → `exportThumbnail()` → next frame still filtered; the thumbnail stroke equals the stored light-space colour.
- DI5: theme sites and the hard-coded interface colours (image placeholder, laser, point handle, peer mark, peer tag text) skip the filter. One pixel test per class.
- DI6: a hollow arrowhead is filled with the unfiltered paper on screen.
- DI7: the sticky-note shadow `rgba(0,0,0,a)` must stay a shadow under the filter; the doc at `paint.rs:486-493` is corrected. Own PR: it already changes dark exports.
- DI8: `chrome_digest` (`render/scroll.rs:55-75`) hashes the flag; flipping only the flag rebuilds the layer.
- DI9: memoise the filter per input string, with a `Caveat:` on eviction. Benchmark the style path flag on/off. In a browser, 10k elements, dark theme, ≥30 frames, twice: p95 with the flag on within +5 % or +1 ms of flag off. Artifact and command in the PR.
- DI10: with the flag on, the text editor's colour and caret equal the filtered colour; committing stores the light-space value.
- DI11: a stroke drawn on dark paper stores `#1e1e1e`; a picked swatch stores its light-space value; the swatch's CSS filter matches the canvas pixel within 2/255 per channel over the palette, or carries a `Caveat:`.
- DI12: the thumbnail stays light; a stored light-space stroke has contrast ≥3:1 in it.
- DI13: over the 28 themes, the base the app writes is "dark" exactly when the resolved `--osio-bg-page` is dark; every resolved host colour parses.
- DI14: on the installed build (Linux, plus the Mac): draw a rectangle, text and an arrow under a light theme, cycle the 28 themes, stroke-to-paper contrast ≥3:1 everywhere. The stroke is located from the element's geometry; a sample that misses it is a FAIL, not 1.00.
- DI15: before osionos opts in, a read-only census of the distinct stroke and background strings on reachable boards, and a floor: with the flag on, a closed exact set stays unfiltered (`#f8f9fa` plus the stored strings found for the dark `--osio-fg-default` values). `Caveat:` — it treats a deliberate gray-0 pick as legacy ink and misses near strings. A remap that writes user files needs its own ruling.
- DI16: the engine change goes through a draw-engine PR only; hydrawn on `bunny/*`, one concern per PR; each hop's commit is written in the osionos change. Standalone hydrawn still storing `#f8f9fa` in dark mode is filed as an issue, not changed here.

## Re-rule (same day): four amendments, all accepted with changes

The ruling's premise "a thumbnail is always light" was false. An export's paper is the engine theme's paper (`engine/frame.rs:322,546`, `wasm/paint.rs` `paint_static`), which under a dark theme is the host's dark page. With light-space storage and no further change, every picture made under a dark theme would hold `#1e1e1e` on a dark paper. DI4's second half and DI12 are withdrawn and replaced by A1.

- A1 (replaces DI4b, DI12): with the flag, every picture of the board that has its paper (PNG, thumbnail, clipboard image, SVG) is painted as the screen shows it: paper unfiltered, element colours filtered, the keep set honoured. The export's dark switch is forced off in both export paths, and hydrawn's dialog hides it. Tests: flag on, `dark_mode` true and false give the same SVG; the scene embedded in a file and the clipboard JSON keep the stored colours; a thumbnail is readable on its own paper (≥3:1), it need not match the current theme. One shared ink decision serves the canvas, the SVG writer and the text editor.
  - How the transparent case was met: a picture with no paper holds the stored colours (it is most often pasted on a light document; a stroke drawn under a light theme survives that paste today). `Caveat:` on `ExportPalette`, and a test.
- A2 (amends DI2): a second field, `dark_ink_keep`, the closed set of stored colours drawn as they are; hashed in the layer key with the flag; read up to 64 entries. hydrawn adds its own former dark picks (`#f8f9fa`, `#ff8787`, `#69db7c`, `#74c0fc`, `#ffd43b`, `#5c2b29`, `#1b4729`, `#183b5e`, `#5e4514`: offered under its dark theme since 2026-09-21, reachable in ASAP Local since 2026-11-05). Under the flag the quick picks are the light sets under both themes, shown as the canvas draws them. `Caveat:` exact strings only; a deliberate pick of a kept colour is drawn unfiltered; dark picks from the full shades grid are not covered.
- A3 (amends DI5, DI6, DI8, DI10): the engine has no browser harness, so its PR carries cargo tests (field parsing, the ink decision, the memo, the layer key, the editor colour, the SVG export, the arrowhead roles) and the pixel tests per class live in hydrawn's Playwright suite, red first against the old engine pin. The flag is switched on through the same mount option osionos uses. A class the suite cannot produce (a peer's mark) is reported as SKIP with its reason. Added: the strip repaint after a scroll, and the frame after an export.
- A4 (amends DI5, DI7): only the element-colour sites opt in to the filter (nine of them); the plain setters keep applying the export's dark mode exactly as before, so a flag-absent export is byte-identical. The on-screen ink state is followed inside `paint_static` as well as at the top of a frame. The sticky note's drop shadow being filtered in a flag-absent dark export is its own issue (draw-engine #12). The shadow pixel test stays: no lighter than the paper in any channel.
- Census (amends DI15): limited to this Linux machine plus the strings the shipped build itself hands the board, read in Electron from the installed 0.6.99; the Mac read is skipped with a `Caveat:`; the live bridge store is a SKIP (hosted boards use hydrawn's own dark picks, which the static keep set covers), recorded as a skip, not as clean.

## Census (DI15), 2026-12-16

- Command: `python3 board-census.py /mnt/storage/dlesieur/tmp ~/Documents ~/.config` (read-only; every file under a `.whiteboards` folder that holds an `elements` list). Result: 2 stored strokes, both `rgba(27, 26, 24, 1)`; fills `transparent`.
- That string is the light theme's `--hydrawn-ink` as the installed 0.6.99 writes it (`boardPaletteOf`, read in Electron by the theme sweep), so the stored form is `rgba(r, g, b, 1)`.
- The 16 dark themes' strings, from the same sweep: Harbor Night `rgba(219, 228, 238, 1)`, Graphite Compact `rgba(225, 218, 204, 1)`, High Contrast `rgba(255, 255, 255, 1)`, Abyssal Ocean `rgba(214, 237, 245, 1)`, ASAP `rgba(244, 245, 247, 1)`, Aurora Borealis `rgba(224, 240, 236, 1)`, Blueprint `rgba(220, 235, 255, 1)`, Concrete Brutal `rgba(244, 244, 244, 1)`, Ember Rust `rgba(242, 227, 213, 1)`, Forest Canopy `rgba(222, 235, 217, 1)`, Mocha Roast `rgba(239, 226, 211, 1)`, Neon Tokyo `rgba(230, 225, 255, 1)`, Obsidian Forge `rgba(232, 228, 223, 1)`, Phosphor Terminal `rgba(168, 240, 180, 1)`, Royal Regalia `rgba(234, 231, 255, 1)`, Velvet Noir `rgba(239, 230, 239, 1)`.
- Caveat: a lower bound. Boards on machines not read are not counted; a theme the owner made in the theme editor under 0.6.98 or 0.6.99 stored an ink this list does not hold, and such a stroke is filtered. The host ink reached stored strokes only in those two releases (both 2026-12-16).
- SKIP: the Mac's folders (same Electron major as Linux in the release; not read). SKIP: the live bridge store (not read).

## Consequences

- One stored colour reads in both theme families; a picture made under a dark theme is the one the screen shows.
- A host that does not set the flag sees no change.
- Shapes drawn with a kept colour before this change look the same on a dark paper, and stay faint on a light paper until a remap is ruled.
