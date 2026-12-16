# 0117. A local HTML preview reloads on save inside its sandbox, and a loopback server gives local folders a real origin

- Status: accepted with conditions (2026-12-15). devil: PROCEED-WITH-CONDITIONS HL1–HL34 (2026-12-15). Amends ADR 0112 (the token contract gains refresh).
- Date: 2026-12-15
- Deciders: devil (ruling); owner request; the desktop builder (apps/osionos-electron) and the editor-client builder (osionos `src/editor-client/`) live with it.
- Id note: cite these as "ADR 0117 HLn". Full conditions: /mnt/storage/dlesieur/research/rulings/html-live-preview.md.

## Context

- The owner asked for "a live preview mode or preview web server mode directly
  when we right-click on the page content".
- Phase 1 design: /mnt/storage/dlesieur/research/asap-machines/HTML-LIVE-PREVIEW-DESIGN.md.
- Branch feat/preview-fonts registered `asap-preview` with `corsEnabled` for web
  fonts, as its LP25 and LP26 ruled. That registration never reached develop,
  where ADR 0112 LP6 already forbids `corsEnabled`.
- An Electron 44.8.0 spike showed what that registration costs. A sandboxed page
  reads the bytes of any sibling file over XHR (759 720 B font, 23 B json
  without ACAO), and module scripts load.
- Cancelling resourceType `xhr` still lets JSON modules (reported as `script`)
  and CSS modules (reported as `stylesheet`) read files.
- Without corsEnabled, every one of those reads fails.
- The token registry (`desktop-browser-preview.js`) had no refresh. ADR 0112 ties
  a token's read budget of 256 to its whole life.

## Decision

1. No corsEnabled (HL1–HL3). A test pins the privilege object, and the in-app E1
   smoke shows every CORS-mode load of the page's own folder reads zero bytes.
   Web fonts in sandboxed local HTML fall back until a new ruling.
2. Add `refresh(token, byTab)` to the ADR 0112 contract (HL4–HL9). It resets the
   cache and the read counter, and it does not extend the token. Main enforces
   the rate. A save triggers the reload: the watcher for local roots, the save
   ack for machines.
3. Keep scroll position in an isolated world. Menus act only on main-known state.
   Show Source goes through the FileKey path. Open in Browser is for local files
   only and asks every time (HL10–HL16).
4. Phase 2 adds a loopback server for local folders only, behind HL19–HL34. The
   main conditions are:
   - a 127.0.0.1 bind and a Host allow-list;
   - a fresh path token, and no cookie token;
   - Sec-Fetch-Site + CORP;
   - the LP4 confinement reused;
   - broad roots refused;
   - a confirm on every start.

   It is gated on measurement S1. Machine folders are refused.
5. ADR 0112 strikes nothing: LP25 and LP26 exist only on feat/preview-fonts and
   are void.

## Alternatives

- **The xhr-only deny.** Rejected: measured bypass through JSON and CSS modules
  (.out-of-scope/preview-xhr-only-deny-for-cors-scheme.md).
- **A per-type resourceType match.** Not ruled; it needs its own spike.
- **Deferring the server entirely.** Rejected: fetch and ES module pages could
  not be previewed anywhere, because Chromium's file:// refuses them too.
- **A cookie token.** Rejected: cookies leak to every localhost port
  (.out-of-scope/preview-cookie-token-on-localhost.md).

## Consequences

- Web fonts fall back in sandboxed local HTML, and the release notes say so. Amended by ADR 0121:
  the page's own fonts load through asap-font://, a font-only scheme that script cannot read.
- The refresh contract changes ADR 0112.
- The server adds a listener in main. The confirm says that pages can read and
  send out every file in the folder. Each start clears the origin's storage,
  or the confirm says it cannot.
- Measurements, each due before its unit's code:
  - U4 before Open in Browser;
  - U6 before the machine reload;
  - S1 before the server.
- Unit 1 merges only on the in-app E1 (HL2).
- What this does not do:
  - machine previews do not reload on save until Unit 3;
  - there is no Open in Browser until Unit 4;
  - there is no loopback server until phase 2.
