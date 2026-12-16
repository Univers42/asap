# 0121. A previewed page's fonts load through a font-only CORS scheme that script cannot read

- Status: accepted with conditions (2026-12-16). devil: PROCEED-WITH-CONDITIONS FR1–FR15 (2026-12-16). Amends ADR 0117 decision 1 (web fonts no longer fall back).
- Date: 2026-12-16
- Deciders: devil (ruling); asap #245; the desktop builder (apps/osionos-electron) lives with it.
- Id note: cite these as "ADR 0121 FRn". Full conditions: /mnt/storage/dlesieur/research/rulings/preview-fonts.md.

## Context

- ADR 0117 HL1 keeps `asap-preview` without `corsEnabled`, because with it a sandboxed page read
  the bytes of every sibling file over XHR. As a result every `@font-face` font failed, and the text
  fell back to a system font (asap #245).
- Spikes on Electron 44.8.0 (page sandboxed like the real serve, so Origin: null) found:
  - A 307 from the preview handler never runs, because Chromium fails the CORS-mode load on the
    non-CORS scheme before the handler is called.
  - The partition's `onBeforeRequest` does see that load, with `resourceType` `font`. A `redirectURL`
    there to a `corsEnabled` scheme loads the font.
  - With `corsEnabled` alone, XHR to that second scheme read all 48 256 B of the font.
  - A gate that cancels every load of the second scheme whose `resourceType` is not `font` rejects
    XHR, CSS and JSON modules, and frames. `fetch` is already refused, because the scheme has no
    `supportFetchAPI`.
  - The handler sees no `Sec-Fetch-Dest` and no `request.destination`, so `resourceType` is the only
    signal that tells a font load from a script read.
  - `corsEnabled` on `asap-preview` with ACAO only on fonts let XHR read `x.json` (15 B). That is
    LP27 again.

## Decision

1. `asap-font` is registered `{ standard, secure, corsEnabled }` and handled in the web-tab
   partition alone. `asap-preview` stays `{ standard, secure }` (FR1–FR3).
2. The partition redirects a `font` load on `asap-preview` to the same path on `asap-font`. It
   cancels any `asap-font` load that is not `font`, or whose asker's top has another token (FR4,
   FR5).
3. The `asap-font` handler serves only files with a font row in the type table, whose bytes pass a
   WOFF, WOFF2 or sfnt header check. The file must be at most 32 MiB, not hidden, under the token's
   folder, and checked by the LP4 dev/inode open. It answers with ACAO `null` (FR6–FR10).
4. The gate compares a page's loads by token without their query or fragment, so a cache-busting
   `font.woff2?v=3` loads. `openPreview` keeps refusing a URL that carries one (LP13, FR15).

## Alternatives

- **`corsEnabled` on `asap-preview` with ACAO on fonts only.** Rejected: measured LP27 again.
- **Rewriting `url()` in served CSS and HTML.** Not needed: the redirect changes no served byte and
  also covers fonts named from script (`new FontFace(name, "url(…)")`).
- **Fonts through the loopback server.** Not taken: every local process and web page can reach a
  loopback port. HL19–HL34 keep that server for phase 2.

## Consequences

- A previewed page's own fonts render. The release notes say so.
- Script can read no byte of `asap-font`. A gate bug would expose structurally valid fonts only,
  never notes or keys.
- A loaded font can be measured through text metrics. What leaks is a font of the token's folder.
- What this does not do:
  - a font with no font extension, or with a broken header, still falls back;
  - a font in a parent folder is still refused (LP4);
  - `new FontFace(name, bytes)` from fetched bytes still fails, because script reads nothing.
