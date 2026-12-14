# 0113: A file opens where its type says, decided once in main, and Chromium renders what it can (amends ADR 0112)

Status: accepted 2026-12-14 (devil ruling), conditions BF1–BF30. BF1 answered below.
Verdict: PROCEED-WITH-CONDITIONS for slice 1 (local roots: PDF, HTML, raster
images, one resolver in main). BLOCK on media, machine roots and page
attachments until the measurements below exist.

## Context (facts, groot 76cb3dba, osionos 43decfe92)

- The owner runs 0.6.43 on macOS. Release run 49369684438 built it from
  OSIONOS_REF da8dddd51, which contains the app preview (b169ca3b7) and the
  double-click fix (00005195c). So both halves shipped, and a PDF still opened as
  hex. Which path failed is **UNKNOWN**. The candidates are below.
- Two resolvers disagree today:
  - The app resolves in `src/editor-client/filePreview.ts`. `PREVIEWABLE = /\.(html|htm|pdf)$/` and
    `opensAsPreview = rel.endsWith(".pdf") && opensFolderNatively(session)` are both
    case-sensitive.
  - Main resolves in `native/hostFsActions.mjs`. Its `PREVIEWABLE` set is matched against the lowercased `extname`.
  - Result: `Report.PDF` never asks for a preview. It falls through to the text tab, where
    `detectContent` (BINARY_NAMES includes pdf) shows bytes as hex.
- A refused mint ("no-web-tab", "not-previewable") calls `tell(line)` and then
  `onRefused` = asText. Hex is therefore the designed fallback for every failure.
- `opensFolderNatively` requires `session.machine === undefined`, so a machine root
  never asks. The row menu offers a preview only for `menuRoot.kind === "local"`.
- `webTabFor` (desktop-browser.js:32) returns null when the profile is remote (PROFILE.origin)
  or no-sandbox is on. The files op then answers "no-web-tab", which ends in a notice
  and hex.
- The serve handler (`desktop-browser-preview-serve.js`) already holds a lowercase
  extension TYPES table that covers images, svg, mp4/webm/mp3/wav/ogg and pdf. It answers 200
  with the full stream every time, has **no Range/206**, and sends 413 above 512 MiB.
- The LP6 scheme registration has `standard` and `secure`, and no `stream`.
- The coordinator measured on Linux x64 with Electron 44.8.0 (`/mnt/storage/dlesieur/scratch/pdf-spike/run5.log`,
  harness main2.js, with `stream`, nosniff, Accept-Ranges and 206):
  - PNG, JPEG, GIF and WebP render. SVG renders as a document.
  - MP3, M4A (AAC), FLAC, WAV, MP4 (H.264) and WebM (VP9) reach readyState 4 with error null.
  - `loadURL` **rejects with ERR_FAILED (-2) on every media file while it plays**
    (run5.log:1).
  - Media without `stream` was not tested. macOS and Windows were not measured.
- `desktop-browser-view.js:130-133` reports a main-frame did-fail-load (other than -3
  and BLOCKED_BY_CLIENT) as `problem {kind:"failed"}`. Whether media fires it with -2 is
  UNMEASURED. If it does, the tab would show "failed" over a playing video.
- Remote reads (`native/remoteFsOps.mjs:97-108`) are capped at 8 MiB
  (`FS_LIMITS.maxFileBytes`, fs-wire.mjs:32). SFTP v3 OPEN has no O_NOFOLLOW, which leaves
  a TOCTOU window of one round trip. Machine ops run inside the link limiter (MS9).
- `test/smoke/web-tab-preview-check.mjs:101` calls the `preview` op directly. It never
  drives the Explorer click, which is the owner's path. The tour matrix runs
  ubuntu-22.04, macos-latest and windows-latest.
- Page attachments go through `mediaOpening` (mediaKinds.ts:56-62). PDF uses 'new-tab' from the bridge
  under the HC7 CSP, and FilePreviewModal uses `data:application/pdf`
  (desktop-guards.js:103-115). These are different sources with a different trust model.

## Steel-man

Using one main-side resolver plus the browser engine as the universal viewer is the right shape.
- It deletes a second resolver that has already diverged.
- It reuses a confined origin that was ruled and measured (LP1–LP24) and Chromium's own PDF and media viewers.
- It replaces "silent hex" with an honest refusal.

The serve half already carries most of the type table.

## Risk (1–5)

| Axis | Score | Why |
|---|---|---|
| Blast radius | 3 | Every file open in the desktop Explorer goes through the new op |
| Reversibility | 2 | Desktop release, but a new version rolls it back |
| Cost on failure | 4 | Script-capable content (HTML/SVG) running under a token origin. A sniff that upgrades a polyglot to HTML is code execution with LAN-capable fetch unless LP1/BM1 hold |
| Confidence | 5 | The Mac failure is unreproduced. Media, the no-`stream` case, did-fail-load, codecs on 2 of 3 OSes, machine roots and the workspace root are all unmeasured |

Worst: confidence (5), with cost on failure next (4).

## BF1 result (2026-12-14)

Two paths fail. Both are this ADR's resolver split, and neither is a type problem:

1. **Uppercase extension.** In the installed 0.6.43 (Linux look copy), `UPPER.PDF` in an
   attached local folder opens as hex with "binary (by name)". `doc.pdf` in the same folder
   opens the PDF viewer. The cause is the case-sensitive `rel.endsWith(".pdf")` in the app.
2. **Machine root: the owner's Mac.** The Mac's only local root (`devops-challenge`) holds no
   PDF or HTML (`find`, 2026-12-14). A machine folder was attached at 04:22 the same day
   (`machine-folders.json` mtime). For a machine root `opensFolderNatively` is false, and
   `hostFsMachines.mjs:152` refuses `preview`, so the click falls through to the text tab and
   then to hex. BF13 is therefore on the owner's path, and its lift is part of slice 1
   (re-ruled separately with the spike numbers). The Mac's PDFs reach 13 MB (`ls`), above the
   8 MiB `maxFileBytes` that BF13(b) names.

## Conditions

### Diagnose before building

- **BF1** Reproduce the owner's failure on the Mac (0.6.43, `ssh mac`, app log) and
  name the failing candidate: uppercase `.PDF`, webTab null (remote profile or
  no-sandbox), workspace root, a page attachment, or a mint refusal. Record it
  in the ADR. Slice 1 is not done until the named path is fixed and covered by BF3.
- **BF2** If the cause is webTab null, the fix is to surface the refusal (BF9), not
  to relax BD6. A remote profile or no-sandbox never gets the web tab.
- **BF3** The packaged smoke drives the **Explorer click** (double-click and Enter) on
  `x.pdf`, `X.PDF` and `x.html` in a local root. It asserts that a web tab opened on an
  `asap-preview://` URL and that no hex/text tab opened. The direct-op check stays as a
  unit-level check. Run it on all three tour OSes.

### One resolver (amends LP2, LP22)

- **BF4** Main's `open {root, rel}` op is the only resolver. Delete the app's
  `PREVIEWABLE` regex and the `opensAsPreview` extension test, and route
  `openFile` to the op whenever `session.desktop` is true. The web build is unchanged:
  same code path, no op call.
- **BF5** There is one type table, one module, imported by both `open` and serve. It is keyed by
  lowercase extension and maps to `{kind, contentType, sandbox}`. serve never re-derives the type by
  another rule. A unit test asserts that every serve Content-Type comes from that table.
- **BF6** Amend LP2. Sniffing may only **confirm or narrow**, never upgrade:
  - The browser viewer is chosen only when the extension family and the magic bytes agree.
    PDF needs `%PDF-` within the first 1024 bytes and a `.pdf` extension.
    Each raster image needs its signature (PNG, JPEG, GIF87a/89a, RIFF....WEBP) and a matching extension.
  - text/html and image/svg+xml are **never** inferred from content. They come only
    from `.html`/`.htm`/`.xhtml`/`.svg`, and always carry the LP1 sandbox.
  - A mismatch (a `.pdf` without `%PDF-`, a `.png` with HTML bytes) answers
    `{viewer: editor}` or `{viewer: hex}`, never the browser.
  - Test the polyglots: an HTML body named `.png`, a PDF with an HTML prefix named
    `.html` (it stays sandboxed HTML), and an SVG named `.png` (refused from the browser).
- **BF7** The sniff reads at most 1024 bytes through the same LP4-confined fd that
  serve would use (realpath, dev/ino check, O_NONBLOCK). It does not open the path a second time by name.
  Caveat: sniffing reads the file before a token exists. A FIFO or a device must
  fail LP4 first (isFile), never block.
- **BF8** Amend LP22. In rev 2, the browser types are PDF, HTML/HTM/XHTML, SVG (LP1 sandbox, as
  today), PNG/JPEG/GIF/WebP. Audio and video are listed but gated by BF14–BF19. The other
  TYPES entries in serve (any extension not in BF5's browser set) answer
  `{viewer: editor|hex}` and are never minted.

### Refusal is visible; hex is a choice

- **BF9** A refused `open` (no-web-tab, not-previewable, too-large, permission) opens
  the tab with the refusal text and an explicit "Open as text / hex" action. It never
  falls through silently to `asText`. The `onRefused` → asText path is deleted.
- **BF10** "Open as text/hex" stays in the row menu for every file and does not depend on a
  resolver answer.

### Sources

- **BF11** Local roots (`roots.resolve` granted, ADR 0100 folders) are in slice 1.
- **BF12** The ASAP workspace folder may be previewed **iff** a unit test proves it
  resolves through `roots.resolve` as a granted root (UNVERIFIED today). `.git`,
  the engine-logins/secrets files and any `.asap` internal directory are refused by name before
  the mint. If the test cannot be written, the workspace folder waits.
- **BF13** Machine roots: **BLOCK** in this revision. The `open` op answers
  `{viewer: editor|hex}` for `root.kind === "machine"`. The conditions to lift it,
  measured in a spike:
  - (a) a single-file token with no subtree, so a page cannot pull sibling resources over SFTP;
  - (b) bytes are read once through the link limiter (MS9), capped at the 8 MiB `maxFileBytes`,
    buffered in main and served from memory, never streamed per subrequest;
  - (c) HTML from a machine root stays refused, because a single-file token breaks relative assets
    and SFTP has no O_NOFOLLOW. Only PDF and raster images;
  - (d) the SFTP TOCTOU caveat is written at the read site;
  - (e) the token dies with the tab and the buffer is freed (WM5).
- **BF14** Page attachments keep the bridge 'new-tab' path (HC7 CSP) and FilePreviewModal's
  `data:application/pdf`. A desktop web-tab route for bridge attachments is out of
  this amendment and needs its own ruling, because its bytes come from the bridge with a bridge
  session, not from a granted root.

### Media (BLOCK until measured)

- **BF15** Range/206 in serve, amending LP4:
  - accept a single `bytes=a-b`, `bytes=a-` or `bytes=-n` range only;
  - integers with no sign and no whitespace tricks, at most 20 digits, with bounds checked against the **fstat size of
    the confined fd**, not a second stat;
  - multi-range or an unsatisfiable range → 416 with `Content-Range: bytes */size`;
  - read with `fs.createReadStream(null, {fd, start, end})` on that fd;
  - the 512 MiB cap applies to the file size, so a range does not lift it;
  - fuzz test: `bytes=0-`, `bytes=-0`, `bytes=5-4`, `bytes=size-`, `bytes=0-0,1-1`,
    `bytes=99999999999999999999-`, a negative and a hex range.
- **BF16** Measure media **without** `stream` first. Add `stream` to the LP6 privileges only if
  that run fails, and record both runs. Re-run U-P1 (LP3) and the LP17 frame
  check after the privilege change, because a privilege change alters how Chromium treats the scheme.
- **BF17** Measure whether the main-frame `did-fail-load` fires with -2 for media
  (the `loadURL` -2 rejection is proven, run5.log:1). If it fires, the view
  suppresses `problem` only when the main-frame response was a media type main itself served
  for that token. It must not suppress -2 in general, because a real failure must still show.
  Smoke: a playing MP4 shows no "failed" banner, and a deleted-mid-load file does.
- **BF18** Codec measurement on the packaged macOS and Windows builds, recording readyState,
  error and duration for each file: MP3, M4A/AAC, FLAC, WAV, MP4/H.264, WebM/VP9, MOV/H.264, and an
  HEVC MP4. A format that fails on an OS is not routed to the browser on that OS. It gets
  `{viewer: hex}` plus a "cannot play here" refusal (BF9), from a per-OS table produced by
  the measurement, not assumed.
- **BF19** WM5: measure the RSS of the view process for a 2-hour 1080p MP4 tab and a
  500 MB PDF tab on each OS. Record it against the WM5 budget. If the budget is exceeded, cap
  the number of concurrent media tabs, or keep media out.

### Per-OS gates (amends LP24)

- **BF20** A browser type is enabled on an OS only after the packaged tour on that OS
  passes BF3 for that type, plus LP3 (U-P1), LP16 and LP17. Linux images are measured, but
  slice 1 still needs the packaged run.
- **BF21** LP16 is still open: PDF ≥ 50 MB, download, print, and a PDF from the LAN, on
  the packaged builds. This is required before slice 1 counts as done on any OS, because large
  PDFs depend on range behaviour that the current 200 full-stream serve handles but does not measure.

### Guardrails that stay

- **BF22** LP1 (opaque-origin sandbox for HTML/SVG), LP8/LP9 (token lifetime, at most 64 live),
  LP17 (top URL carries the token), BM1 (own-network guard) and BD6
  (`webTabFor` hardened editions only) are unchanged. Every new kind is a row in BF5, not
  a new branch in serve.
- **BF23** nosniff, no-store and the Content-Type from BF5 go on every answer, including 206 and 416.
- **BF24** The token still serves the folder (`folderOf`) for HTML only. PDF, image and media
  tokens serve exactly one file: any other path under that token is a 404. This shrinks
  the subtree exposure that LP11 accepted for HTML.

### Slicing

- **BF25** Slice 1, shippable after BF1–BF12 and BF20–BF24: local roots plus the workspace (if BF12 holds),
  PDF, HTML/HTM, SVG, PNG/JPEG/GIF/WebP, one resolver, case-insensitive matching, refusal-not-hex.
- **BF26** Slice 2 (media) waits on BF15–BF19.
- **BF27** Slice 3 (machine roots) waits on the BF13 spike and gets a separate re-rule.
- **BF28** Attachments (BF14) need a separate ruling.
- **BF29** Bump the version, publish, and install on the Mac in the same pass. The owner's
  repro file (BF1) opens in a web tab on the installed app before the work is called done.
- **BF30** Write the LP amendments into ADR 0112, or a successor ADR numbered from
  origin/develop at commit time, before code merges. Each amended LP carries
  "amended by BFn".

## Alternatives considered

- **Keep two resolvers and just lowercase the client.** One line, but the next type
  diverges again. Rejected by BF4.
- **Sniff-first, content wins.** This turns a polyglot into script execution. Rejected by BF6.
- **Embed pdf.js / own media player.** It adds a dependency and a viewer to maintain
  when Chromium ships both. Rejected (ladder rung 3 holds).
- **Open externally with the OS default app (`shell.openPath`).** This is honest and cheap, but
  it leaves the app and was not what the owner asked for. It is an acceptable BF9 action
  ("Open with system app"). It does not replace the viewer.

## Consequences

PROCEED-WITH-CONDITIONS on slice 1. BLOCK on media until BF15–BF19 are measured, on
machine roots until the BF13 spike and a re-rule, and on attachments until a
separate ruling.
