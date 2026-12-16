# 0120. File icons come from packs resolved by one name parser, and a user's SVG reaches the page only sanitised, as an image

- Status: accepted
- Date: 2026-12-16
- Deciders: the owner (the ask of 2026-12-15, quoted below); ruled by the devil on 2026-12-15,
  PROCEED-WITH-CONDITIONS, FI-1…FI-21.
- Shipped: the built-in packs (Modern by default, Classic, Emoji; colour or monochrome) in ASAP Local
  0.6.83 (osionos 5bd07dfa0); a person's own icons and imported icon sets in 0.6.86 (osionos 102c325e5).
- Not built: zip import of an icon set (FI-14 makes it its own unit, behind a zip-bomb test).

## The owner's ask (verbatim)

"for the file system instead of having everywhere the directory svg and file svg, for each file, we
want, of course, the most modern library of SVGS for file extensions .. but ofcourse we should give a
personalization map for each extension like they can upload their own library and implement that as
they wish but we want the most modern and pretty filesystem svgs by default maybe apple or jet the
editor of code or notion I reallyd don't know but something that map based on the extension you
know.. something really beautiful .. if peop le want the classic with the emoji filen normal
everywhere but with colors or some variant they should do too … we need that to think about the
architecture and doing that well for scalability of course and all languages and tehcnologies"

## Facts (2026-12-15)

- Today: `src/features/ide/ui/ExplorerRowIcon.tsx` (48 lines) draws lucide `Folder/FolderOpen` and
  `FileCode2`/`FileText` only. `src/features/ide/model/ideLanguages.ts` (143 lines) holds
  `IDE_LANGUAGES` + `languageForFileName` / `fileExtension` / `isCodeFileName` (Monaco language ids).
  Other places that show a file glyph (tabs, launcher results, Library, search) must be inventoried.
- Licences checked via the GitHub API and LICENSE files: Material Icon Theme
  (material-extensions/vscode-material-icon-theme) MIT, ~1 100 icons + file/folder name & extension
  maps, pushed 2026-12-15; Catppuccin vscode-icons MIT (4 flavours); vscode-icons MIT; Seti MIT
  (pushed 2025-10). JetBrains intellij-community: NOASSERTION → excluded until verified. Apple SF
  Symbols: licence restricts use to Apple platforms → excluded. Notion's icons: proprietary →
  excluded. Brand logos inside MIT sets are trademarks of their owners (nominative use).

## Proposal

1. **One registry of file kinds** (`src/shared/file-kinds/`, no React): ordered rules
   `exact file name → compound extension (.d.ts, .test.tsx, .tar.gz) → extension → language →
   default`, case rules, folder names (src, tests, .github, node_modules…) and open/closed folder
   kinds. Output: a stable `kindId` (e.g. `typescript`, `react-ts`, `docker`, `folder-src`). The
   Monaco language map (`IDE_LANGUAGES`) is derived from / keyed by it so there is ONE place per
   extension. Data-driven (JSON table generated from the default pack's manifest + our overrides),
   tested in isolation (table of ~200 names → expected kind).
2. **Icon packs** map `kindId → icon`; the renderer asks `iconFor(kindId, {open, variant})` and falls
   back pack → default pack → generic. Built-in packs:
   - `Modern` (default): Material Icon Theme SVGs, vendored as a generated sprite/asset folder with
     MIT LICENSE + NOTICE, only the icons the map references, lazy-loaded (not in the main bundle).
   - `Catppuccin` (4 flavours) as an alternative colour family.
   - `Classic`: today's lucide outline glyphs, monochrome.
   - `Emoji`: 📁 📄 per family.
   - Variant: `colour` / `monochrome` (CSS filter or currentColor recolouring of mono-capable packs).
3. **Personalisation**: Settings › Appearance › File icons: pick a pack + variant; a per-extension
   override table (extension or file name → any icon from any installed pack, or an uploaded SVG);
   import a pack (zip or folder: `manifest.json` {name, licence, author, icons: {kindId|ext|name →
   file.svg}, folders…} + SVGs). Stored per user (app data / IndexedDB), exported/imported as the same
   zip.
4. **Security of user SVG** (untrusted input): never inlined into the DOM; rendered only as
   `<img src="blob:…">` (an SVG in <img> runs no script and loads no external resource), sanitised at
   import anyway (reject <script>, <foreignObject>, on* attributes, external href/url(), entities;
   size cap per icon and per pack; count cap), CSP unchanged. Zip import: path traversal and zip-bomb
   limits.
5. **Scale**: kind lookup O(1) via maps built once; icons fetched per pack on demand and cached; a
   folder of 10 000 files renders from the same few dozen distinct icons (one blob URL per icon).

## Open questions for the ruling

- Vendoring ~1 MB of SVGs (Material) vs generating a trimmed set: bundle/installer size budget?
- Where packs live for the files edition (desktop app data) vs the web build (IndexedDB) — one API.
- Whether the registry should move to the shared package (`packages/osionos-ui`) for reuse by the
  desktop launcher and NDS.
- Brand-logo trademarks in a commercial product: acceptable as nominative use?


## Ruling (devil, 2026-12-15)

**Verdict: PROCEED-WITH-CONDITIONS.** Built-in packs as `<img>` build assets and allowlist-sanitised user SVGs
as `<img>` are bounded; "IDE_LANGUAGES derived from the registry" and zip import with no proven inflate cap are not.

Steel-man: VS Code, Material and Seti all use this shape, one name-to-kind table plus N packs keyed by kind.
The default set is MIT, 911 SVGs, 714 024 B raw (2026-12-15, `gh api …/git/trees/main`, `icons/*.svg`); the
explorer is virtualised (`src/features/ide/ui/useExplorerVirtualizer.ts`), so 10 000 files mount only visible rows.

Scores (1–5): blast 3 · reversibility 2 (the manifest and exported zip become a format users hold) · **cost on
failure 4, the worst** (SVG XSS, zip bomb, files flipping page↔code) · confidence 3. Unknowns, each gating its
own unit: U1 table-chunk gzip size, U2 can jszip abort an inflate, U3 does the files frame get the assets.

### Facts the draft missed

- **The language map is persisted data.** `languageForFileName(..).id` is written into blocks at
  `features/ide/model/codeFile.ts:32`, `pageStoreFacade.ts:71` and `page-file/model/pageFileFacadeOps.ts:163`.
  `isCodeFileName` decides whether a new name becomes a code file or a page (`newFileName.ts:23`). If
  Material's ~1 500 extensions fed it, `Q3.pdf` or `plan.lock` would lose the page suffix. That is a storage
  change, not an icon change.
- **The desktop files frame is another origin.** `app://files` serves only `renderer/editor/`
  (`osionos-electron/desktop-app-protocol.js:54-61`) and is built by `vite.editor.config.ts`. It still renders
  `ExplorerRowIcon` (`src/editor-client/ExplorerView.tsx:11`). It cannot read app://osionos IndexedDB or
  resolve its blob: URLs.
- **Prior art exists.** The icon value form `img:<url|data-uri>` (`packages/osionos-ui/src/shared/iconValue.ts:19`)
  already draws `<img alt="">` (`IconValueView.tsx:42-44`). jszip ^3.10.1 is already a dependency.
- **CSP needs no change.** Web `img-src 'self' data: blob: https:` (`docker/services/node/nginx.conf:15`); files frame `img-src 'self' data: blob:` (`desktop-app-protocol.js:25`).

### Glyph inventory

In v1: `features/ide/ui/ExplorerRowIcon.tsx:29-44` (app explorer and files frame);
`widgets/workspace-grid/ui/TabButton.tsx:71-73` (folder tabs, and code tabs with no own icon, today `icon:page`);
`widgets/page-renderer/ui/FolderTabView.tsx`; `editor-client/ExplorerView.tsx:148,165`; `FolderPicker.tsx:101`;
`widgets/top-bar/ui/LauncherRow.tsx:27,105` (code-page results with no own icon).

Out of v1 (semantic, not files): `PageConnections.tsx:87,143`, `ExplorerStates.tsx:68`, `PageLibraryView.tsx:32`, `MovePageModal`; NDS `CodeBlock.tsx` is its own submodule build, a later unit.

### Conditions (acceptance criteria)

- **FI-1 Language ≠ kind.** `IDE_LANGUAGES`, `languageForFileName`, `isCodeFileName` and every language id stay
  authoritative and keep the same output. The registry may *read* a language id as one rung and never writes
  back. Test: a fixture of ≥ 300 names (today's table, dotfiles, `Q3.pdf`, `Meeting 10.18`, `Makefile`) gives
  the same output before and after.
- **FI-2 One name parser.** `fileExtension` and the compound-suffix parser are one primitive in
  `src/shared/file-kinds/`, re-exported by `ideLanguages.ts`. No React, and no heavy module-scope import:
  the ideLanguages.ts header records that one once leaked into the entry chunk.
- **FI-3 Precedence order, tested.** The item's own page icon > user override by exact name > user override by
  extension > pack exact name > compound extension (longest first) > extension > language id > generic. Folders
  use the same chain with open and closed kinds. The table test has ≥ 200 names, and the case rule is written
  down.
- **FI-4 Pinned and offline.** A committed script generates the table from Material at a **pinned sha**. Its
  output is committed, so a fresh clone builds without network and a regeneration is a reviewable diff.
- **FI-5 Built-ins are static files.** Only the referenced SVGs are emitted, as hashed files, by **both**
  `vite.config.ts` and `vite.editor.config.ts`. They are drawn as `<img src>` from `'self'`: no inline `<svg>`,
  no sprite `<use>`, no SVG inside a JS chunk. A files-edition smoke shows them in app://files (U3).
- **FI-6 Measured budget.** `scripts/measure-entry-gzip.sh` shows the entry grows by ≤ +1 500 B gzip. The kind
  table is a lazy chunk, and its gzip size (U1) goes in the PR along with the added web and installer bytes.
- **FI-7 No flash, no shift.** Until the table loads, rows draw today's lucide glyph in the same 22 px box
  (`ExplorerRowIcon.tsx:21`). The explorer smoke measures CLS 0.
- **FI-8 Classic = today.** ExplorerRowIcon snapshots for folder open, folder closed, file and page are
  unchanged under `Classic`.
- **FI-9 Decorative.** Every file icon is `alt=""` + `aria-hidden="true"`, emoji spans included, so a screen
  reader does not say "file folder" before each name. The accessible name stays the file name. axe passes for
  each pack.
- **FI-10 Contrast themes.** Under `forced-colors: active`, every pack draws the Classic glyph in
  `currentColor`. `mono` is CSS `mask-image` over `background: currentColor` (a filter cannot reach
  currentColor), so uploads work in mono too. Modern-icon contrast is recorded for light and dark, and mono is
  the documented answer.
- **FI-11 User SVG sanitiser.** Parse with `DOMParser("image/svg+xml")`. Reject any DOCTYPE or ENTITY. Keep an
  element allowlist: svg g path circle ellipse rect line polyline polygon defs linear/radialGradient stop
  clipPath mask symbol use title. Keep an attribute allowlist, with `href` and `url()` allowed only as `#local`.
  Drop `<style>`, `style`, `on*`, `<script>`, `<foreignObject>`, `<animate*>`, `<set>` and `<image>`. A
  `viewBox` is required. **Store the re-serialised output, never the input.** Test against a corpus of ≥ 20
  XSS and DoS payloads.
- **FI-12 Lifetime.** User icons are `data:` URLs, preferred because nothing needs revoking. If blob URLs are
  used instead, create one per distinct icon in one cache and revoke on pack switch or removal. Test: after 20
  switches, live URLs ≤ distinct icons in use.
- **FI-13 Caps.** ≤ 64 KiB per sanitised icon. ≤ 2 000 icons and ≤ 8 MiB per pack. ≤ 20 packs per device. Going
  over rejects the import with a message naming the cap, and the pack is written in one transaction so it is
  never half-imported.
- **FI-14 Zip import is its own unit.** v1 imports a folder or a multi-file selection (`manifest.json` + SVGs).
  Zip *export* may ship. Zip *import* waits for a test (U2) where an entry with a lying size header (42.zip
  style) aborts within the pack cap and peaks at ≤ 2× the cap in memory. Entry names are only lookup keys and
  storage is keyed by content hash. Names with `..`, an absolute path or a backslash are rejected.
- **FI-15 One store.** IndexedDB at app://osionos for web and desktop, with no disk writer in main. Scope is
  **per device**, and Settings says that sync is not included.
- **FI-16 The files frame receives data.** Pack id, variant, overrides and sanitised `data:` icons travel over
  the existing frame port. E2E test: choosing Emoji plus one override in Settings shows both in the files frame.
- **FI-17 v1 packs.** Modern (Material, the default), Classic and Emoji, each in `colour` or `mono`.
  Catppuccin comes later *as an imported pack*, which proves the manifest format.
- **FI-18 Versioned manifest.** `manifestVersion: 1` with schema validation. An unknown kind or a missing file
  is listed at import and falls back. A saved setting that names a pack or kind that is gone falls back to the
  default and never throws.
- **FI-19 Licence and trademark.** Material's LICENSE is vendored verbatim with a NOTICE that names the pinned
  sha. Run `rg -il 'licen|copyright'` over the vendored SVGs and record any per-file terms. Brand logos only
  identify formats (nominative use, as VS Code and GitHub ship them): never in marketing, app branding or
  store screenshots. A drop-on-request takes a one-line override. This is not legal advice; counsel is the
  owner's call.
- **FI-20 Perf.** A committed bench resolves 10 000 names in < 20 ms. On a 10 000-file explorer, scroll-frame
  p95 stays within +3 % of the lucide baseline.
- **FI-21 Default switch.** The owner's ask ("most modern … by default") is the word that moves existing users
  (see LG6). Classic stays one control away in Settings › Appearance › File icons.

### Kill lines (stop and re-rule)

- Any user SVG reaches the DOM as markup: `dangerouslySetInnerHTML`, inline `<svg>`, `<use href>` to user data,
  `<object>` or `<iframe>`.
- The FI-1 fixture changes, meaning the registry has started deciding the language or page-vs-file.
- The entry grows by > 1 500 B gzip, or the SVGs end up inside a JS chunk.

### Open questions, answered

1. **Size.** Emit only the referenced SVGs as hashed files. The measured ceiling is 714 KB raw, which is noise
   in the installer and free on the web until an icon is drawn (FI-5, FI-6).
2. **Storage.** One IndexedDB store at app://osionos, with the files frame fed over its port (FI-15, FI-16).
3. **Shared package.** Not yet. Move `src/shared/file-kinds/` to `packages/osionos-ui` when a second
   *package* (NDS or the desktop shell) imports it, per library-first.
4. **Trademarks.** Acceptable as nominative format identification within FI-19. JetBrains, SF Symbols and
   Notion stay out (`.out-of-scope/file-icons-from-proprietary-sets.md`). Deriving the language from the
   registry is refused (`.out-of-scope/language-map-derived-from-icon-registry.md`).
