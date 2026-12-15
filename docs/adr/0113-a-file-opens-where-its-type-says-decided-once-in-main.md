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

## BF13 cap ruling (2026-12-14)

**Verdict: PROCEED-WITH-CONDITIONS on 16 MiB** (`MACHINE_PREVIEW_MAX_BYTES = 16 << 20`,
16,777,216 bytes), with a 48 MiB budget across all tabs and a read deadline that does not
use the link's 10 s op deadline. 8 MiB is refused: it fails the owner's 13,309,497-byte PDF.
32 and 64 MiB are refused: the code cannot read them within the deadline (facts below), and no
measured file of the owner's needs them.

Facts (worktree a9cac6db):

- `sftpClient.mjs:17` caps one `client.read` at `maxRead: 16 << 20` with `readChunk: 32 << 10`.
  `readRange` (`sftpClient.mjs:199-207`) issues one 32 KiB READ at a time and waits for each,
  so throughput is about 32 KiB per round trip. That is derived from the code. It is an
  estimate and was not measured: 13.3 MB = 407 round trips, about 0.4 s at 1 ms RTT, 8 s at
  20 ms, 20 s at 50 ms. 32 MiB = 1,024 round trips, about 51 s at 50 ms.
- `link.run` (`machineLink.mjs:236-240`) wraps every op in `withDeadline(opDeadline = 10 000 ms)`
  (`machineLink.mjs:24`), and a miss calls `drop(attempt)` (`machineLink.mjs:49-53`). That kills
  the ssh session, and MS41 backs off. A big preview over a 50 ms link would therefore cut the
  whole machine off, every other open tab included, at the 10 s mark.
- The limiter runs `ops: 2` per machine (`machineLink.mjs:25`). A 20 s read holds half of it, and
  list, poll and save queue behind the other half.
- `remoteFsOps.read` (`remoteFsOps.mjs:100-109`) returns base64, which holds about 2.3× the
  bytes in main as a JS string next to the Buffer.
- Worst case at 16 MiB without a budget: 6 views × 16 MiB = 96 MiB, plus a transient
  `Buffer.concat` copy per read in flight. With the 48 MiB budget the most held in main is
  48 MiB, plus 16 MiB for the one read in flight. Owner rule: far below 1 GB, and the base is
  already about 1 GB RSS on Mac and Windows.

Conditions (acceptance criteria for the builder):

- **BF13-cap1** `MACHINE_PREVIEW_MAX_BYTES = 16 << 20`. It is one constant and is used for PDF and
  raster preview from a machine root only. `FS_LIMITS.maxFileBytes` (8 MiB) stays the cap for
  text, edit and save (`remoteSave.mjs:77`) and does not change. `sftpClient` `maxRead` does not
  change either, so the read is one `client.read` call on one SFTP handle (BF13(b): read once, no
  re-open per piece).
- **BF13-cap2** The size check uses the stat size before any byte is read. Above the cap the open
  answers `viewer:"file", why:"too-large"`, with "Open as text/hex". The read length is the stat
  size, never more, so a file that grows after the stat cannot push the buffer past the cap.
  The TOCTOU caveat (BF13(d)) at the read site names the new cap and not "8 MiB".
- **BF13-cap3** Budget: at most 48 MiB of machine-preview bytes are reserved in main at once,
  across every window and tab. The reservation is taken at stat time, before the read, and
  released when the read fails, the read is cancelled, or the token dies (BF13(e)). An open that
  would go past the budget is **refused** with `why:"busy"` and a line asking to close a preview
  tab. Nothing is evicted: Chromium's PDF viewer can issue range requests after the first load,
  so freeing a buffer under a live tab would break that tab.
- **BF13-cap4** The bytes stay a Buffer from SFTP to the protocol response. No base64 string and no
  copy through `remoteFsOps.read`'s wire shape. One copy is held per token.
- **BF13-cap5** Deadline: a preview read must never call `drop(attempt)` because of its total
  length. Each 32 KiB READ keeps the existing 10 s deadline, and a READ that misses it means the
  link is dead, so dropping it is correct. The whole read has a ceiling of 60 s. When the ceiling
  is passed, the reader stops issuing READs, closes the handle, releases the reservation, answers
  `viewer:"file", why:"too-slow"` with "Open as text/hex", and **the link stays `ready`**.
- **BF13-cap6** At most one preview read runs per machine at a time, so it never holds both
  limiter slots. A second preview open on the same machine waits behind it (the wait counts
  toward its own 60 s) or is refused `busy`, and never takes the second slot.
- **BF13-cap7** Closing the tab, or the token dying, cancels a read in flight. The check runs
  before each 32 KiB READ, so a closed tab stops costing link time within one round trip.
- **BF13-cap8** The tab shows a loading state for the length of the read. A refusal shows its
  reason (too-large, too-slow, busy) and does not fall through to hex silently.
- **BF13-cap9** Tests, each with fake timers or a fake SFTP: (i) the 13,309,497-byte size opens;
  16 MiB + 1 is refused before any READ is issued; (ii) a read whose chunks each take 200 ms
  (≈ 102 s total) ends `too-slow` at 60 s with `link.state()` still `ready` and no `drop`;
  (iii) a single READ that hangs past 10 s drops the link as today; (iv) three 16 MiB previews
  fill the budget, the fourth is refused `busy`, and closing one lets a new open through;
  (v) closing the tab mid-read releases the reservation and issues no more READs;
  (vi) two previews on one machine never run at once.
- **BF13-cap10** Before slice 3 ships, the spike measures the owner's 13.3 MB PDF over the real
  Mac machine link: wall time, RTT, and main RSS before, during and after the read. The numbers
  go into this ADR. Over 60 s means BF13-cap5 refuses the owner's own file, and the fix is
  pipelined READs (several in flight), not a longer ceiling. That fix gets its own re-rule.
- **BF13-cap11** Raising the cap above 16 MiB needs a re-rule with (a) pipelined READs, measured
  above 1 MiB/s on a 50 ms link, and (b) a file the owner actually opens that is over 16 MiB.
  A guess about scanned books is not that evidence.

Caveat: the round-trip arithmetic above assumes one 32 KiB READ per RTT with no server-side
delay. A server that answers short reads, or a link with jitter, is slower. That is why cap10
measures the real link before ship and the estimate is not trusted.

### BF13-cap10 measurement (2026-12-14)

The owner's largest PDF (13,309,497 bytes, `~/Documents/polish/wiki/assets/pdfs`) read over the
link between this Linux host and the owner's Mac. `sftp -B 32768 -R 1` mirrors the client's
one-32-KiB-READ-in-flight pattern (`sftpClient.mjs:199-207`):

| Read | Runs | Wall time |
| --- | --- | --- |
| one 32 KiB READ in flight | 3 | 5.31 s, 4.93 s, 5.40 s |
| OpenSSH default (pipelined) | 1 | 2.32 s |

`ping -c 5`: RTT min/avg/max 4.5 / 22.8 / 61.3 ms. The read is 9× under the 60 s ceiling, so
BF13-cap5 does not refuse the owner's file and pipelining is not needed for slice 1.
Caveat: the Mac's attached machine is stored encrypted (`machine-folders.json`), so this times
the Mac to this host link, not proven to be that machine's link; a slower link scales with RTT.

## Amendment: machine HTML, SVG, refusal notice and media (2026-12-15)

Ruling: devil, 2026-12-14, conditions BF31–BF50 and spikes S1, S2
(`research/rulings/browser-first-machine-html.md`, kept outside the repo). Verdicts:
BF31–BF42 PROCEED-WITH-CONDITIONS and ships only after S1; BF43 PROCEED-WITH-CONDITIONS;
BF44–BF45 PROCEED; media (BF46–BF49) stays BLOCK until S2 passes.

### What is built

- **BF44–BF45.** Every refused `why` shows a notice with "Open in editor" and "Download a copy";
  hex only when the owner picks it. A machine copy streams to a temp file next to the chosen
  target and renames over it.
- **BF31.** A machine `.html`, `.htm` or `.xhtml` mints a source token rooted at the page's
  folder (`desktop-browser-preview.js` `mintSource`). The `machine-html` why is no longer sent;
  the app keeps its message for older desktops.
- **BF32–BF33.** Each subrequest is split by `segmentsOf`, resolved, and must stay inside the
  token root; a dot segment, a private name, type `other` or media answers the same 404 with
  zero reads (`native/machineAssets.mjs`).
- **BF34.** One FIFO lane per machine: 1 running, 32 waiting, then 503
  (`native/previewLane.mjs`). The Explorer's own long reads share the lane.
- **BF35–BF37.** 256 reads per token then 429; 16 MiB per asset, reserved after fstat and before
  READ; 10 s per step, 60 s per asset.
- **BF38–BF39.** open/fstat/READ/close (`sftpClient.mjs` `readFile`), then a second realpath that
  must equal the first; the `Caveat:` naming the residual swap window sits at the read site.
- **BF40.** Closing the tab cancels queued and in-flight reads and frees their reservations.
- **BF41.** LP1 headers on every machine answer; a machine page's fetch of loopback and a LAN
  address is cancelled (`test/browser-preview-guards.test.js`).
- **BF42.** Fake-SFTP tests (i)–(vi) in `test/machine-html.test.js`.
- **BF43.** A machine `.svg` opens as a single-file buffered token (16 MiB); its relative
  references 404.

### Deviations from the ruling

- The asset cache is keyed by request path, and idle cached bytes are evictable: the budget
  counts pinned and pending bytes only, so a page that re-asks an asset does not re-read it.
- Whether a root may hold a path (`rootHolds`) is cached per link client, not per request.
- BF45 cancels by closing the tab only; there is no separate cancel button.
- The BF44 test is unit-level (the Explorer op answer), not the Explorer click path.

### Still open

- **S1** (owner, Mac): `test/smoke/machine-html-latency-probe.mjs` times a ~30-asset machine
  page and an Explorer listing during it. Until it passes, BF31–BF42 do not ship in a release.
- **S2** (media): the Linux half is recorded below; the Mac half (c and d on the packaged app)
  is the owner's.

### S2 Linux result (2026-12-15)

Numbers, method and reproduce commands:
`/mnt/storage/dlesieur/research/rulings/s2-linux-2026-12-15.md`.
Measured on Electron 44.8.0 under xvfb with `--no-sandbox`, using 1080p H.264 and MP3 served from a Buffer.

- **(a) BF47:** Range works without the `stream` privilege. Playback and a seek to 40 s behave
  the same with and without it: 206 on Range, 416 on an unsatisfiable range, 0 frames dropped.
- **(b) BF17:** a top-level media load rejects `loadURL` with -2 and fires `did-fail-load`
  **0 times**, and the media still plays. A -2 rejection is not a failure signal.
- **(d) RSS:** 20 minutes, 2 tabs of 1080p. After minute 2, no process grows by more than
  1 MiB/min: main −1.8 MiB/min, each tab +0.14 to +0.66 MiB/min, GPU +0.6 MiB/min.
  Media stays healthy: readyState 4, no error, 20 and 26 frames dropped out of about 36 000.
- **Linux passes.** (c) and the Mac half of (d) are UNKNOWN, so S2 has not passed.
  BF46–BF49 stay unbuilt, and media keeps the BF46 notice.

The packaged smoke container runs with `--no-sandbox`, so BD6 turns the web tab off there. The
machines smoke therefore checks the BF44 notice ("Open in editor", "Download a copy") for a
machine page and SKIPs the render and `../` checks. Those two checks are covered by the
fake-SFTP unit tests (`test/machine-html.test.js`) and by the S1 probe against the installed app.

## Amendment: HTML opens as source (2026-12-15)

The owner asked on 2026-12-15 for VS Code behaviour, because the page rendered before he could read
or edit its markup. An Explorer click on `.html`, `.htm` or `.xhtml` (any case) now opens a file tab
with the source, in local and machine roots alike. The click no longer asks main's `open` op
(`clickOpenerOf`, osionos `src/editor-client/filePreview.ts`). PDF, images and SVG still open rendered,
and Markdown is unchanged. The rendered page comes from "Open Preview to the Side", "Open Live
Preview" and "Open Preview Full Size" in the Explorer row menu, or from the first two items in the
editor's context menu. Those items still go through main's `open` and its preview token, so no code
path gains privilege. The editor has no title-bar action area, so no title-bar button was added; the
menus cover it. Smokes: `explorer-click-html-opens-source` (files) and
`machine-page-opens-as-source` (machines).
