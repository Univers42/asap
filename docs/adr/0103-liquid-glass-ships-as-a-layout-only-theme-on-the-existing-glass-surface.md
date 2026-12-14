# 0103. Liquid Glass ships as a layout-only theme on the existing glass surface, and becomes the default for new origins only, behind D3′-1–D3′-13

- Status: accepted (devil verdict PROCEED-WITH-CONDITIONS, 2026-12-13; re-ruled the same day
  on D3′ after D4 was withdrawn)
- Date: 2026-12-13
- Number: drafted as 0101, which another decision took first; the osionos commits
  `8148269f6..c95335410` cite this ruling as "ADR 0101".
- Deciders: devil (ruling); osionos owner ("this theme will be by default for new users", as
  relayed by the coordinator: existing non-choosers do not move); builder (LG7–LG20, D3′-1–D3′-13)

## Context

Plan D1–D9 for osionos `feat/liquid-glass-theme` (worktree cut from origin/develop 87b831863):
a `material` token, `themes/liquid-glass.json` (layout tokens only), DEFAULT_THEME_NAME
"ASAP" → "Liquid Glass", and promotion of the implicit default on a first mode or palette
choice.

- `setActiveTheme` → `activate()` paints and persists with no safe-mode or flag check
  (`src/features/theme/model/useThemeLibrary.ts:55-60,69-72`). Only the boot path gates them
  (`src/shared/config/themeApply.ts:93-98`).
- The yield subscribers decide on `showingImplicitDefault` (`themeApply.ts:103-105`) and on a
  re-read of `osionos:theme-library` (`useThemeLibrary.ts:115-117`). zustand persist writes the
  whole `{themes, activeTheme}` state from memory. No `storage` event sync exists in src.
- `setThemeOverrides` keeps overrides only when a theme has a base or a palette
  (`src/shared/config/theme.ts:41-45`). A theme with neither pins no axis, so the "promote when
  it does not pin the chosen axis" condition in D4 is always true.
- The implicit default writes nothing to storage (`tests/canvas/default-look.test.ts:80`). No
  marker tells a new visitor from an existing non-chooser.
- `resolveTheme` resolves a shipped theme before an own theme with the same slug
  (`useThemeLibrary.ts:121-125`). An existing own theme named "Liquid Glass" would be shadowed.
- An untracked draft appeared while the ruling ran (2026-12-13 21:16, not imported anywhere):
  `src/app/styles/liquid-glass.css` and `liquid-glass-floating.css`.
  - It puts its knobs in the `--osio-lg-*` namespace and uses them inside `backdrop-filter`
    (`liquid-glass-floating.css:19-20,30-31`). The pre-paint var filter admits any
    `--osio-[a-z0-9-]{1,48}`, and inline vars outrank the sheet, so a cached theme var can
    reach the filter.
  - It ships the deferred D8 refraction: `url("#osio-lg-rim")` under `[data-lg-refract]`
    (`liquid-glass-floating.css:71-73`).
  - It paints its own aurora on `[data-osio-shell]` (`liquid-glass.css:93`) beside the one in
    `surface.css`.
  - Its header cites `tests/canvas/liquid-glass.test.ts` and `THIRD-PARTY-NOTICES.md`. Neither
    file exists.
- After a revert, the boot path paints the cached compiled vars without asking the library
  (`themeApply.ts:94-98`, and index.html pre-paint lines 84-101).
- `checkTokenValue` runs `CSS.supports(grammar.property, value)`. Node has no `CSS` and skips
  it (`src/shared/config/themeDoc.ts:89-98`), so a wrong grammar property rejects the theme in
  browsers only.
- surface.css already implements glass:
  - `data-surface="frosted"/"glass"` blurs overlays with `blur(20px) saturate(1.6)` under
    `@supports`, with reduced-transparency fallbacks (`src/app/styles/surface.css:64-79`);
  - the aurora sits on `[data-osio-shell]` (`surface.css:89-112`);
  - the translucent sidebar card has no backdrop-filter (`surface.css:117-140`).
- On 0.6.21, IOv2 `isVisible` is false under any neighbour's shadow or a 1 px overlap, which
  makes the files frames read-only (`src/app/styles/shell.css:261-262`, groot ADR 0099 LF31).
- The shipped-theme test needs, per theme: at least 20 keys; its own `ease-standard`; the
  `dur-*` tokens in ascending order; a base (`tests/canvas/theme-shipped.test.ts:67,70,98-104`).
- `motion.css:8-44` lets an explicit easing or speed choice beat the theme's inline vars with
  `!important`. A plain `:root[...]` stylesheet default loses to those inline vars.
- In the e2e suite, 304 of 346 spec files pin no look. 45 of the 304 read colours or computed
  styles (heuristic regex, measured 2026-12-13 with `rg -l` in tests/e2e).
- Unknown when this was written:
  - U1: IOv2 occlusion by blurred strips;
  - U3: frame cost;
  - U4: composited contrast;
  - U5: CSS gzip delta;
  - whether the owner wants existing non-choosers moved.

## Decision

Liquid Glass ships as a shipped theme of layout and motion tokens plus `material:
"liquid-glass"`. Its CSS extends the existing `data-surface` glass selectors rather than adding
a second blur system.

D4 (promotion) is withdrawn. D3 (renaming DEFAULT_THEME_NAME) is replaced by D3′: Liquid Glass
is the default only on an origin that was empty at its first boot.

- index.html's first head IIFE (ungated, line 42) writes `osionos:default-look` =
  `liquid-glass` when `localStorage.length === 0`, as its first statement, inside its existing
  try. Nothing else writes the key. It is not in LOOK_CHOICE_KEYS.
- One rule in `scripts/tokens/defaultLook.mjs` maps a getItem to the origin's default name.
  - With the exact marker, the default is "Liquid Glass" while `osionos:theme-library` is
    absent; a mode or palette choice does not end it.
  - With any other value, or none, the rule is today's byte for byte.
- Every reader goes through that rule. The default never writes theme-library or theme-vars.
- No existing origin moves:
  - a signed-in user always holds the bridge session key (`useUserStore.ts:233,246`);
  - page-cache eviction removes only workspace keys (`pageStore.helpers.ts:311-324`);
  - desktop server partitions persist (`desktop-profiles.js:63-64`).

Persistent blurred chrome strips and translucent panes wait for a passing IOv2 probe. Until
then, only transient layers blur.

The conditions are LG7–LG20 and D3′-1–D3′-13, listed under Consequences.

## Alternatives considered

- **D4 as worded, promoting via `setActiveTheme(DEFAULT)` on any first choice**: lost.
  - It paints under `?theme=safe` (`useThemeLibrary.ts:55-60`).
  - It turns a built-in-look backup restore into Liquid Glass, because the export carries no
    theme key (`src/features/theme/model/appearanceTransfer.ts`).
  - It can write a stale tab's `{themes:{}}` over another tab's own themes.
- **A separate `[data-material]` blur system (D5 as worded)**: lost. It duplicates
  `surface.css:64-140`. Two blur systems stack when both attributes are set, and a nested
  backdrop-filter becomes the backdrop root for the menus inside it.
- **Stylesheet motion defaults guarded by `:not([data-easing])` (D7)**: lost as redundant.
  - The theme's inline vars already outrank a plain stylesheet default.
  - `motion.css` already lets the explicit choice win.
  - The shipped-theme test already requires the motion tokens in the JSON.
- **D3 as worded, renaming DEFAULT_THEME_NAME to "Liquid Glass"**: lost, and withdrawn with D4.
  The implicit default leaves no marker (`default-look.test.ts:80`), so the rename moves every
  existing non-chooser. Light-OS users would go from ASAP's pinned dark to light.
- **The marker written from module code**: lost. Pre-paint has already painted ASAP by then, so
  a new visitor sees one flash, and other module-time writes race it.
- **The marker in LOOK_CHOICE_KEYS**: lost. It would make every marker origin count as having
  chosen, and the ASAP rule would stop meaning "no choice".
- **Writing Liquid Glass into theme-library on first visit**: lost. That is a choice the person
  never made, and a code revert would not undo it.
- **SVG refraction (D8)**: deferred to its own ruling. It is Chromium-only, optional, and
  unmeasured.

## Consequences

- The builder owns LG7–LG20 and D3′-1–D3′-13 as acceptance criteria. The flip to develop waits
  for all of them.

**Promotion (LG1–LG5)**: withdrawn with D4. LG1's exact `=== 'liquid-glass'` match after the
gates survives as D3′-6 and D3′-7.

**Scope and themes (LG6–LG7)**
- LG6: met by not moving existing non-choosers (D3′). Moving them needs a new ruling and the
  owner's own word.
- LG7: an own theme with slug `liquid-glass` stays reachable, and the gallery shows no duplicate
  card.

**Material CSS (LG8–LG11)**
- LG8: no `--osio-*` var appears inside `filter` or `backdrop-filter`, and the knobs live
  outside the `--osio-` namespace. `data-material` is removed on null and whenever the vars
  lack it. "Liquid-Glass" and " liquid-glass" set nothing.
- LG9: the `material` grammar is a custom property, all three enums are updated, and a
  Chromium parse of the theme gives 0 issues.
- LG10: the material extends the surface.css selectors:
  - one blur constant;
  - a written precedence when both attributes are set;
  - no stacked blur;
  - no blurred ancestor of a non-portaled menu.
- LG11: the JSON carries at least 20 keys and its own motion tokens. Only the base clause of
  theme-shipped.test.ts:67 is relaxed. D7 is dropped.

**Integration (LG12)**
- LG12: the gallery shows the theme, the editor duplicate parses clean, and appearanceTransfer
  round-trips it by name.

**Measurement (LG13–LG17)**
- LG13: persistent strips and translucent panes wait for the Mac files-frame isVisible probe
  and for the U4 step of disk-saves-smoke.
- LG14: the full e2e suite runs, and every failure is either pinned or explained.
- LG15: p95 frame time with strips is at most 1.10× without, at 4× CPU throttle.
- LG16: every text pair, including the re-scoped muted and subtle colours, has composited
  contrast of at least 4.5:1 over both #000 and #fff, with an alpha floor of 60% (light) and
  70% (dark).
- LG17: the entry CSS gzip delta is measured, and a reason is needed above 2 KB.

**Rollback and rollout (LG18–LG20)**
- LG18: the stale-cache boot guard lands in its own commit before the flip.
- LG19: develop is fast-forwarded only once everything is green. Then the beta sha check and a
  look-only beta check under both OS colour schemes.
- LG20: the draft is corrected:
  - the D8 refraction is removed until its own ruling;
  - the cited test and notices file either exist or are no longer cited;
  - the MIT attribution is verified.
**New-origin default (D3′-1–D3′-13, re-rule 2026-12-13)**
- D3′-1: the marker write is the first statement of IIFE 1's try, guarded by
  `localStorage.length === 0`, with a constant value. Unit test: empty storage gets the marker;
  one seeded key gets no write. `rg` finds one writer.
- D3′-2: the rule exists once, and every reader uses its output, including
  `AppearanceBackup.tsx:60` (the "differing" count) and `WorkspaceThemePanel.tsx:111`. The
  `useThemeLibrary.ts:117` subscriber compares against the origin's default, never a constant.
  `rg DEFAULT_THEME_NAME src` hits only `defaultLook.ts`.
- D3′-3: the ASAP path is unchanged. `default-look.test.ts` stays green, and its only edit is the
  D3′-9 finder fix.
- D3′-4: on a marker origin, a mode or palette choice keeps Liquid Glass and writes neither
  theme-library nor theme-vars. Picking Built-in or any theme writes the library and ends the
  default. Unit test.
- D3′-5: on a marker origin, importing a backup with no theme or themeName, or undoing a reset,
  calls `setActiveTheme(null)`. Such a backup is a Built-in look (`appearanceTransfer.ts:46-48`).
  Test it. If the fix covers every origin, the commit says so, because it changes the ASAP path
  too.
- D3′-6: in safe mode or with the flag off, the marker may be written, but there is no
  data-material and no Liquid Glass var, in pre-paint or in `applyStoredTheme`. Test.
- D3′-7: `Liquid-Glass`, ` liquid-glass` and `""` take the ASAP rule. Test.
- D3′-8: rollback. When the marker is present and Liquid Glass is not shipped, the rule is
  today's. Reset gives "Liquid Glass" on a marker origin and "ASAP" elsewhere. Test.
- D3′-9: two traps.
  - `default-look.test.ts:130` finds the pre-paint script by `includes("default-look")`, which
    also matches IIFE 1 once the key is there. Anchor the finder on `default-look:begin`.
  - `prePaint.mjs:12` is a single non-global regex, and `prePaint.mjs:16` throws on a theme
    other than ASAP. Both must handle two blocks, and `--check` must be idempotent.
- D3′-10: two e2e specs. A fresh context with empty storage gets the marker and data-material.
  A seeded context gets ASAP.
- D3′-11: LG19 is extended. On beta, a fresh browser profile shows Liquid Glass, and a profile
  with prior storage shows ASAP.
- D3′-12: a `Caveat:` in `defaultLook.mjs` lists the cases where the rule is wrong:
  - an origin that stored nothing counts as new;
  - a refused marker write gives Liquid Glass once, then ASAP;
  - clearing site data, or a browser purge such as Safari's 7-day limit on script storage,
    makes a person new;
  - a same-origin app or extension that writes first makes a new person ASAP.
- D3′-13: LG18 lands first, in its own commit.
- The default writes no look keys, so a code revert takes marker origins back to today's rule.
  Only explicit choices persist, and LG18 covers their cached vars.
- Persistent strips (D6) remain blocked until the LG13 probe passes on a Mac test copy.

## As built (2026-12-14, osionos develop `c95335410`)

Four commits: the stale-cache boot guard first (LG18, D3′-13), the theme and its material, a
lens fix, the first-visit default.

- **Lens and stacking.** The first whole browser run failed 9 tests on the rail's Home menu:
  `isolation: isolate` on the activity bar's tab list trapped the fixed menu under the sidebar
  card. The lens now sits in the list without isolation, z-index, contain or will-change, and
  a unit test holds that.
- **Borders axis.** The rim repainted the border the Borders preset sets (3 tests). The rim rule
  is `:not([data-borders])`.
- **Menu rows.** A radius rule on `.osio-menu-item` broke 10 menu-chrome tests and was deleted;
  menus keep the kit's row.
- **Pinned specs (LG14).** Kit-recipe and token specs that assert the stock look start as a
  browser that was here before (`tests/e2e/support/look.mjs` `visitedBefore`): styleguideRecipes,
  readmeImageFrame, typeScale, settingsKit, shellMenuChrome. pageSurfaces and settingsPages were
  made independent of the look.
- **Whole browser suite on the tip** (1,544 tests): 1,520 passed, 6 passed on retry, 10 skipped,
  12 failed. The 12 are `tests/e2e/visual/designSystem.spec.mjs` and `surfaces.spec.mjs`, which
  fail on this machine for every branch (Debian's Chromium against CI's baselines, glyph widths
  only); CI judges them.
- **Entry CSS (LG17).** +1,278 B gzip (47,596 B → 48,874 B), under the 2 KB line.
- **Beta (LG19, D3′-11).** Image `osionos-beta/web:c95335410e0a`. A fresh browser profile gets
  the marker, `data-material="liquid-glass"` and the Liquid Glass card checked, under both OS
  colour schemes. A profile that already held one key gets neither and shows ASAP.
- **Still closed.** See-through panes and persistent blurred strips (LG13, D6) and edge
  refraction (D8) are not built.
- **Found, not fixed here.** The pre-paint cache admits any `--osio-*` name. Frosted and Glass at
  80 % tint miss 4.5:1 in 4 of 26 palette-modes. Both predate this change.
