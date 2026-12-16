# DRAFT — A tree row dropped on a page body (for the devil's ruling)

Status: draft, 2026-12-16. Not numbered (take the ADR number from origin/develop at commit time).
Re-opens: E2 / U9 (disk-file-tabs.md:256–265), machines-writes Amendment 2 row 4 and MW67
(`/mnt/storage/dlesieur/research/rulings/machines-writes.md:313,378,394`), and the "still out of scope"
line of `.out-of-scope/asap-local-cross-root-and-os-file-drag.md` ("Dragging a tree row onto the page
body (U9: a different process)").

## The owner's ask (verbatim, 2026-12-16)

"by the way we still cannot slide the files from ohter machines into the body content to place it
wherever we want that's not possible.. i need your help on that"

Read as: drag a file row from the Explorer's machine / This-computer tree into a page body and drop it
between blocks at a chosen position.

## Facts (2026-12-16)

- The tree is `<iframe src="app://files/index.html[?machine=<uuid>]">` with no `sandbox`, mounted by
  `src/features/machines/ui/DesktopFoldersSection.tsx:53`; the app document is `app://osionos`, another
  site, so another process. Parent ↔ frame talk only through `postMessage` with whitelist parsers
  (`src/features/machines/model/editorFrameProtocol.ts:58-95`); the parent accepts a message only when
  `event.origin === "app://files"` and `event.source` is the mounted frame (`useDesktopFilesFrame.ts:36`).
- A row is known to the parent only as an opaque key `/^[a-z0-9]{16,32}$/` plus a base-name title; the
  `{root, rel}` behind it lives in the frame (`src/editor-client/fileKeys.ts:1-10`). The parent cannot
  read bytes: main accepts the `read` op only from a frame whose origin is `app://files`
  (`apps/osionos-electron/desktop-files-host.js:30-45`).
- U9 (0.6.23, Mac, real pointer): an HTML5 drag started in the tree frame delivers no event to the app
  document. Stated reading: Chromium `IsValidDragTarget` refuses a target in another process of the same
  window. E2 was ruled "stays off and is not built; no fallback, no synthetic drag".
- MW67's substitute (right-click "Insert link in page") was never built: the string is in neither tree.
- Rows drag today with HTML5 `draggable` (`src/features/ide/ui/WorkspaceExplorerRow.tsx:80-98`); the
  in-frame drop targets read `EXPLORER_DRAG_MIME` and a registry `drags.start(rel, trusted)` /
  `drags.accepts()` / `drags.claim(token)`, where `trusted` is the dragstart's `isTrusted`.
- The app document already owns a pointer-driven drag for blocks:
  `startPointerBlockDrag(down, handle, {data, onStart, onEnd})`
  (`src/features/block-editor/ui/pointerBlockDrag.ts:63`): pointer capture, 4 px threshold,
  `elementFromPoint`, and a replay of `dragenter/dragover/dragleave/drop` carrying a constructed
  `DataTransfer`, so the existing HTML5 drop handlers run unchanged. Its comment: "Capture keeps the
  moves coming while the pointer crosses an iframe".
- Block drop position: `getDropIntent(block, blocks, parentBlockId, clientX, clientY, rect)`
  (`BlockEditorSurface.tsx:318-352`), indicator at `:1673`, insert through
  `insertBlock(pageId, afterBlockId, block)` (`src/store/usePageStore.ts:270`, checks `canEditBody`) or
  the pure `insertBlockRelative` (`blockContextMenu.helpers.ts:112`).
- The block editor has no OS-file drop today. A pasted image is uploaded through the bridge and falls
  back to an inline `data:` URL when there is no bridge (`pasteImage.ts`), which is always the case in
  the local edition (`native/localApi.mjs:100` answers `mediaSign: false`; no local media store exists).
- The frame reads a file in 512 KiB chunks through the `read` op and opens files up to 8 MiB.

### Measured for this draft (spike, 2026-12-16)

`/mnt/storage/dlesieur/tmp/spike-drag/captureprobe-linux.mjs` on the installed 0.6.84 (Electron 44,
Linux, isolated Xvfb display, real X pointer events through `xdotool`, not CDP): the frame suppresses
its native dragstart, calls `setPointerCapture` on pointerdown and posts every pointermove to the parent.

| Reading | Value |
|---|---|
| pointermoves the frame received during the drag | 24 of 24 sent |
| of which with the pointer outside the frame's viewport (over the app document) | 18 |
| pointer events the app document itself received during the drag | 0 |
| pointerup in the frame | delivered, `isTrusted = true`, with client coordinates outside the frame |
| postMessage latency frame → parent, same clock | median 1 ms, p95 2 ms, max 4 ms |
| what the parent finds under the forwarded point (iframe rect + frame client point) | iframe 6, pane 4, block 14; the release lands on a block |

Not measured yet: the same on the Mac with a real pointer (the owner was using the Mac; the probe
`~/.asap-test/captureprobe.mjs` is ready). Pane zoom (`cssZoom.ts:15`) was 1 in the spike.

## Proposal

**A pointer drag, not a DOM drag.** A drag that leaves the frame is carried by pointer capture and
messages; nothing asks Chromium to deliver a cross-process DOM drag, so `IsValidDragTarget` is not in
the path.

1. **Frame (app://files).** A row press starts `startPointerBlockDrag` (moved to a shared home, used by
   both documents) instead of the HTML5 `draggable`. Inside the frame it replays the same
   `dragenter/dragover/drop` the row and root targets already handle; the registry's `trusted` flag comes
   from the real pointerdown (`down.isTrusted`), and Alt/Option is read from the real pointer event.
   While the pointer is outside the frame's viewport the frame posts
   `EDITOR_DRAG {phase: "move" | "drop" | "cancel", x, y, key, title, kind}` (frame client
   coordinates, finite and bounded; key and title under the existing validators). Escape, pointercancel
   and re-entering the frame send `cancel`.
2. **App document.** `useDesktopFilesFrame` turns a frame point into a document point (iframe rect plus
   the frame point, with the pane-zoom conversion of `cssZoom.ts`). A small module replays
   `dragenter/dragover/drop/dragleave` on `document.elementFromPoint` with a constructed `DataTransfer`
   holding one new flavour, `application/x-osio-tree-file` = `{key, title, kind}`. `BlockEditorSurface`
   accepts that flavour in its existing dragover/drop handlers: same `getDropIntent`, same indicator,
   `canEditBody` first. The app draws a chip (icon + base name) at the pointer; the frame cannot paint
   outside itself.
3. **Content on drop.** The app asks the originating frame `EDITOR_DROP_READ {key, request}`; the frame
   reads through its existing `read` op and answers `EDITOR_DROP_CONTENT {request, …}`:
   - text (valid UTF-8, no NUL, ≤ 256 KiB) → a `code` block with `content`, `language` from the language
     table, `fileName` = base name;
   - image (png, jpeg, gif, webp by magic bytes, ≤ 2 MiB) → an `image` block whose source is a
     `data:image/…;base64,` URL, the same shape a pasted image has with no bridge;
   - anything else, or over a cap → refused, with a message naming the reason and the cap.
   The app re-checks what it receives (type whitelist, sizes, `data:` prefix) before inserting; a folder
   row is never accepted. SVG is text (a code block), never an image.
4. **What never happens.** No host path, root id or machine id enters a message to the parent or page
   content: the parent sees a key, a base name and bytes. No new main-process op. No DOM drag across
   processes. The parent never gains a read capability.

## Assumptions (each unverified unless marked)

- A1 (measured, Linux): pointer capture in the out-of-process frame keeps delivering moves and the
  trusted pointerup over the app document. **Unverified on macOS and Windows.**
- A2: replacing HTML5 `draggable` on rows by the pointer drag keeps every in-frame drop working
  (row → folder move, row → other root W3 transfer with Alt = copy), because the handlers read the
  replayed events and the registry, not `event.isTrusted`. To be proven by the existing explorer drag
  tests staying green.
- A3: the OS-file drag *into* the tree (ships off, U13/U14) is unaffected: it is a real HTML5 drag from
  outside and the row targets keep their handlers.
- A4: a row dragged *out to Finder* through main's `startDrag` (ships off, U15) needs a native
  dragstart, which a pointer drag never fires. This proposal gives that path up as designed; a later
  unit would have to start `startDrag` from the pointer drag when it leaves the window (unmeasured).
- A5: `WorkspaceExplorerRow` is shared with the web edition's explorer; the change applies there too.

## Inputs and edge cases

Read-only page or locked body · drop on a pane that shows a file tab (another app://files frame), a
terminal view, a database view, the top bar · two panes with two pages · pane zoom ≠ 1 · the page
scrolls during the drag (auto-scroll near the edges) · the frame is unmounted mid-drag (section
collapsed, machine disconnects) · the ssh read fails or is slow after the drop · a 0-byte file · a file
that changes between drop and read · a binary named `.txt` · a 300 KiB text · a multi-row selection
(v1: the pressed row only) · window loses focus mid-drag · Escape · touch / pen pointers.

## Failure modes

- F1 A compromised or buggy frame forges `EDITOR_DRAG`/`EDITOR_DROP_CONTENT` and writes blocks into the
  open page without a gesture. Bound: insert-only, `canEditBody`, type and size whitelist. The parent
  cannot verify the pointer state (it receives no pointer events during capture).
- F2 A secret file (`.env`, a key) is dropped by the user into a page that syncs. Deliberate, same as a
  paste, but irreversible once synced.
- F3 A 2 MiB `data:` URL inline in page content bloats the page file / the outbox (`pasteImage.ts`
  comment: "megabytes that the outbox writes to localStorage").
- F4 The drop reads after the pointer is released: a slow ssh read leaves the user without feedback, or
  inserts into a page they have since left.
- F5 In-frame drag regressions (A2), including the confirmation box of a W3 transfer being reached from
  a replayed, untrusted `drop`.
- F6 The capture is lost on some platform (A1) and the drag silently does nothing outside the frame.

## What I do not know

- Whether macOS delivers captured moves the same way (A1) — the probe is written, not run.
- Whether any in-frame handler or main-side check relies on a trusted `drop` event rather than the
  registry (A2/F5).
- Whether a page-link shape exists for an `.omd` row (MW67 wanted a page link, never a host path); v1
  treats `.omd` as text unless one exists.
- The right caps for inline images in the local edition (F3).
- Whether the sensitive-path refusal list of the OS-drag ruling should apply here (F2).

## Questions for the ruling

1. Does the measured pointer path meet the bar "a measured non-DOM drop path" that the out-of-scope note
   set, given that E2 said "no fallback, no synthetic drag"?
2. Is F1 acceptable with the stated bounds, or does the parent need a stronger tie to a user gesture?
3. Text ≤ 256 KiB as a code block and image ≤ 2 MiB as an inline `data:` URL: right shapes and caps?
4. Give up the native dragstart on rows (A4), or keep it and accept that body drops are impossible?
5. Which measurements gate shipping (macOS real pointer, zoom ≠ 1, in-frame drags unchanged)?

## Ruling (devil, 2026-12-16)

**Verdict: BLOCK the proposal as written. PROCEED-WITH-CONDITIONS on design D′ below** (rows keep the
native drag; the body drop is a separate channel the frame drives from its own trusted drag events).

### Steel-man

The ask is real and the spike is real evidence: an out-of-process frame keeps its own pointer stream
and a trusted release when the pointer is over the app document (24/24 moves, p95 2 ms). The parent never
gains a read capability and never sees a path. That is the "measured non-DOM drop path" the out-of-scope
note asked for, at least for the leg outside the frame.

### Why the draft as written is blocked: A2 is false where the drag code lives

The cross-root drag (Amendment 2 item 1, Amendments 3–5) is not on develop. It lives on
`feat/drag-anywhere` (`/mnt/storage/dlesieur/wt/osionos-w3`, 6be8f7666, 20 commits ahead of
origin/develop). There, the drop event's own trust decides:

- `WorkspaceExplorerRow.tsx:77-79`: `droppedRow` returns null unless `trusted`. It is called with
  `event.nativeEvent.isTrusted` at `:114` (row) and at `useExplorerController.ts:194` (root). This is MW88.
- `explorerForeignDrops.ts:21`: `if (!token || !event.isTrusted || …) return false`. A replayed drop never
  reaches the W3 transfer or the MW47 box.

So step 1 replays untrusted `drop` events. The W3 box is NOT reached from a replayed drop (F5 is safe),
but every in-frame move and every cross-root drop silently does nothing. Making them work means removing
the MW72/MW88 checks: a security regression, refused. Dropping the native dragstart also kills:

- the MW69 token mint plus `dragBegin`;
- the drag into a sibling machine frame (under pointer capture the sibling receives no event at all);
- U15 drag-out (A4).

On develop today nothing checks `drop.isTrusted`; only the dragstart `trusted` flag counts
(`WorkspaceExplorerRow.tsx:82`, `useExplorerController.ts:193-196`). Main checks frame identity, not
event trust: `desktop-files-host.js:52` on groot origin/develop.

### Answers

- **Q1.** In the app document, yes. Inside the frame, no: replaying drag events there is the "synthetic
  drag" E2 refused. The bar is met only by D′, where the in-frame drag stays native.
- **Q2.** F1 is acceptable with bounds, plus a tie at both ends (TD-5, TD-6). A compromised `app://files`
  frame already holds the fs API, so an insert-only, undoable block is not a new capability. Accepting an
  unrequested content message would be one.
- **Q3.** Text: yes at 256 KiB, subject to U-T5. Image: no at 2 MiB. 2 MiB becomes ≈2.7 MB of base64 in
  the localStorage outbox (F3, `pasteImage.ts:14`), so the cap is 512 KiB until a local media store exists.
- **Q4.** Keep the native dragstart. Giving it up regresses Amendments 3–5 and U15.
- **Q5.** U-T1…U-T5 below.

### Design D′

The row stays `draggable`, and its dragstart, dragover and drop handlers are byte-identical. While its
own native drag is in flight, the frame reads the trusted `drag`/`dragend` events on the source row.
They carry client coordinates, possibly outside the viewport, and `dragend` carries the release point.
When the point is outside the frame, the frame posts `EDITOR_DRAG move/drop/cancel`. The parent hit-tests
by a direct call (`elementFromPoint` → block → `getDropIntent`), with no `dispatchEvent`. Whether
Chromium reports those coordinates for a drag over another process is UNKNOWN. That is U-T1, and the
design stands or falls on it.

### Conditions

- **TD-1** Built on top of `feat/drag-anywhere` once it is merged. Check: the base commit contains
  `explorerForeignDrops.ts`.
- **TD-2** No diff to `diskDrags.ts`, `droppedRow`, `dropForeign`, `acceptsDragOver` or the row's
  `draggable`. The explorer drag tests are unedited and green. Check: `git diff --stat` on those files is
  empty, plus the test run.
- **TD-3** The parent dispatches no synthetic drag event. Insertion goes through
  `getDropIntent` + `insertBlock` only. Check: a grep test (no `dispatchEvent` in the new module) and a
  unit test that a tab-strip/pane drop target ignores the drag.
- **TD-4** Whitelist parsers for `EDITOR_DRAG`, `EDITOR_DROP_READ` and `EDITOR_DROP_CONTENT` in
  `editorFrameProtocol.ts`. Each parser takes:
  - `x`, `y` finite with |v| ≤ 10⁵;
  - `key` matching `/^[a-z0-9]{16,32}$/`;
  - a title under the existing validator;
  - `kind` in {text, image};
  - `request` matching `/^[A-Za-z0-9_-]{22}$/`.

  Any extra field rejects the whole message. Check: a table test with one bad field per case.
- **TD-5** In-frame tie: the frame posts `drop` only from an event with `isTrusted === true` whose drag
  began with a trusted dragstart on the same row. Check: a unit test with a constructed dragend that posts
  nothing.
- **TD-6** Parent tie:
  - `EDITOR_DROP_CONTENT` is accepted only for a `request` the parent minted (128-bit random), only from
    the same `contentWindow`, single use, within 10 s;
  - one request may be outstanding per frame;
  - the page id is pinned at drop: if it changed, insert nothing and tell the user (F4).

  Check: tests for replay, a foreign window, an expired request, a second answer, and a switched page.
- **TD-7** Insert only: one undo step, `canEditBody` first, the pressed row only, never a folder.
  Check: tests for undo, a read-only page, and a folder row.
- **TD-8** Content:
  - text is valid UTF-8, has no NUL and is ≤ 256 KiB; it becomes a `code` block;
  - an image is png/jpeg/gif/webp by magic bytes and ≤ 512 KiB; it becomes a `data:` image;
  - SVG is text;
  - an `.omd` row that has a page id becomes a page link (MW67); without one it is refused;
  - the parent re-checks all of this.

  Check: a test per row of this list, including the cap +1 byte.
- **TD-9** Refused, with a message naming the reason:
  - the MW56 sensitive-path list, checked in the frame on `rel` (the parent knows only the base name);
  - a binary that claims to be text;
  - a 0-byte file;
  - a read that fails or takes more than 10 s.

  Check: tests against the same imported list.
- **TD-10** No host path, root id or machine id in any parent-bound message or block. Check: a
  serialisation test of every new message and the inserted block.
- **TD-11** The web edition is unchanged (no files frame). Check: the web explorer test suite is
  unedited and green.
- **TD-12** win32 is off (unmeasured). Check: a platform gate test.

### Measurements that gate shipping

- **U-T1** Mac real pointer (`~/.asap-test/captureprobe.mjs`, native mode) and Linux Xvfb/xdotool: the
  source receives `drag`/`dragend` with correct coordinates outside its frame. 20/20 releases.
- **U-T2** Pane zoom 0.8 and 1.25: the indicator and the insert land on the block under the pointer,
  20/20 each.
- **U-T3** Linux real pointer (`captureprobe-linux.mjs`): row → folder move and the machine → this-computer
  W3 box still work.
- **U-T4** move → indicator p95 ≤ 16 ms. Drop → insert p95 ≤ 1 s for 100 KiB over ssh.
- **U-T5** A page with a 256 KiB code block stays inside the existing boot/typing budget. If it does not,
  the cap drops to 64 KiB.

### Kill criteria

- U-T1 fails on the Mac. D′ is dead. Ship only the MW67 menu item "Insert in page" (trusted click, same
  TD-4…TD-10 pipeline). Re-submit a pointer variant only from a separate grip that leaves the row
  draggable.
- Any explorer test edited to pass, or any MW88 check loosened.
- A mis-drop in U-T2 (more than 0 of 20).
- A path or id in any parent message (TD-10).

### Out of scope (refused)

- Replacing row `draggable` with a pointer drag.
- Synthetic drag events inside `app://files`.
- Images > 512 KiB inline.
- Folders and multi-row drags.
- A drop onto a file-tab frame, terminal or database view.
- Windows.
- Any new main-process op.

What would change the answer: a local media store (images), or a measured sibling-frame plus U15 path for
a pointer drag (the row change).

### Wrong or unsupported in Facts

- `desktop-files-host.js:30-45`: the frame check is at `:52` on origin/develop, and it covers every op,
  not `read` alone.
- `localApi.mjs:100`: `mediaSign: false` is at `:107`.
- `useDesktopFilesFrame.ts:36`: the guard is at `:34`.
- A2 and the claim "handlers read … not `event.isTrusted`" are false on `feat/drag-anywhere` (the citations
  above). The "W3 transfer with Alt = copy" drop path A2 relies on exists only on that unmerged branch.
- The spike measured a design that suppresses dragstart. It says nothing about D′.

## Amendment 1 (author, 2026-12-16) — U-T1 measured on Linux, and design D″ for a re-ruling

### U-T1 on Linux: D′ has no live position

`/mnt/storage/dlesieur/tmp/spike-drag/nativeprobe-linux.mjs`, installed 0.6.84, isolated Xvfb, real X
pointer events (`xdotool`), rows left HTML5-draggable, one drag of the row `README.md` onto a page block:

| Reading | Value |
|---|---|
| `drag` events the source frame received | 10, every one with the pointer still inside the frame |
| `drag` events with the pointer over the app document | 0 (the last one reads client 0,0 / screen 0,0) |
| `dragend` | trusted, `dropEffect = none`, client 740,63 → document point 790,540; expected 790,540 |
| events the app document received | 2 pointermove, no drag event |

So `dragend` gives the release point exactly, but nothing reports the pointer while it is over the page:
D′ can insert at the release point and cannot draw an insertion line during the drag. A drop the user
cannot aim is not "place it wherever we want".

### D″: a transparent same-origin overlay is the drop target

The source frame's process may drop on another `app://files` frame of the same window (U16 on the
branch: 3/3 on the Mac for sibling frames). D″ uses that instead of going around it:

1. The tree frame posts `EDITOR_DRAG_START {key, title, kind}` from its trusted `dragstart` (rows stay
   `draggable`; no handler, registry or trust check changes) and `EDITOR_DRAG_END` from `dragend`.
2. The app document keeps one hidden frame of the files origin (a small static page of that origin, no
   tree, no fs session) and, between START and END, lays it transparent over the panes that show an
   editable page body, hit-testable only for that time.
3. That overlay frame receives the browser's own trusted `dragenter/dragover/drop`. It accepts only a
   drag that carries `application/x-osio-workspace-path`, answers `dropEffect = "move"` (the row's
   `effectAllowed`), and posts `EDITOR_DRAG_AT {x, y}` on dragover and `EDITOR_DRAG_DROP {x, y}` on a
   trusted drop (overlay client coordinates). It reads no data from the drag and performs no fs op.
4. The app document converts the point (overlay rect + point, pane zoom), draws the insertion line with
   `getDropIntent`, and on DROP runs the content pipeline of the ruling unchanged (TD-4, TD-6…TD-10):
   it asks the *source* frame for the content of the key it announced at START.

Nothing synthetic: no replayed drag event in either document, no pointer capture, no change to the
row's drag. The native drag image and cursor come from the browser.

### Measured for D″ (Linux)

`/mnt/storage/dlesieur/tmp/spike-drag/overlayprobe-linux.mjs`, same build and display. The overlay was a
second `app://files/index.html` frame over the pane, `pointer-events: none` until the tree's dragstart
message arrived, then `auto`. Three drags of `README.md` to overlay point 478,300:

| Reading | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| trusted `dragover` events in the overlay | 29 | 29 | 29 |
| sampled dragover points along the path | 8,510 → 147,447 → 287,385 → 426,323 (all trusted) | same | same |
| `drop` in the overlay | 478,300 trusted | 478,300 trusted | 478,300 trusted |
| drag types seen by the overlay | `application/x-osio-workspace-path`, `chromium/x-drag-id` | same | same |
| source frame's `dragend` | `dropEffect = move` | move | move |
| tree after the three drops | unchanged (8 rows, same names) | | |

With `dropEffect = "copy"` in the overlay (not allowed by the row's `effectAllowed = "move"`) the browser
delivered the 29 dragovers and no drop. Not measured: macOS; pane zoom ≠ 1; the small static page
instead of `index.html`; whether the overlay delays the first dragover when it is laid at dragstart.

### The branch dependency (TD-1)

`feat/drag-anywhere` (osionos 6be8f7666) is parked: its owner session reports, on the Mac with real
drags on 0.6.56, U16 3/3, MW89 row 3/3, MW89 root space 2/3, and MW83 (This computer ↔ machine) 0/7
with cause unknown (asap #231, #232). It has no merge date. D″ touches none of that branch's drag files.

### Questions for the re-ruling

1. Does D″ stand, and which TD conditions change (TD-3 forbade synthetic drag events in the page: D″
   has none; TD-5 tied the drop to a trusted event in the source frame: in D″ the trusted drop is in
   the overlay frame, and the trusted dragstart in the source frame)?
2. May D″ be built on develop now, with a trial merge of `feat/drag-anywhere` as the compatibility
   check (the merge is conflict-free in the files D″ touches, and that branch's explorer drag tests
   pass on the merge), instead of waiting for MW83?
3. On that branch a drop from another frame goes through `explorerForeignDrops.ts`. Is an overlay frame
   that never reads the drag's data and never calls an fs op outside the reach of MW69/MW72/MW88, or
   does it need its own condition?
4. What gates shipping now (the Mac real-pointer run of the overlay probe, zoom, the small page)?

## Re-ruling (devil, 2026-12-16)

**Verdict: PROCEED-WITH-CONDITIONS on D″ with Option A, built on develop now. D′ is withdrawn: U-T1 measured no drag position outside the frame. Shipping is gated on the Mac overlay probe (U-T6).**

Strongest case for D″: the drop is the browser's own trusted `drop`, delivered to a same-origin target. That is the one cross-frame delivery Chromium allows (U16, 3/3 on Mac on the branch). No event is synthesised, and no row handler, registry or trust check changes. The overlay reads no drag data. The parent learns two numbers, a point and a moment.

### Facts the re-ruling rests on

- **The page key is exact.** `desktop-guards.js:101` (origin/develop) has `isFilesPage(url)`, which is true only for `app://files/index.html` or `…?machine=<uuid>`. `desktop-files-host.js:52` stamps an fs frame key only when `isFilesPage(frame.url)` is true. So `drop.html` gets no fs key, and neither does `index.html?view=drop`.
- **Both overlay options are refused today.** `isAllowedSubframeUrl` (`desktop-guards.js:104-105`) admits a files frame only through `isFilesPage`, so both options need a guard change. Serving costs nothing. `desktop-app-protocol.js:60` serves any regular file under the files root.
- **The spike measured an fs-capable overlay.** `overlayprobe-linux.mjs` overlaid a second `index.html`. The page that would ship is not the one that was measured.
- **Q3, the bad state, exists on 6be8f7666.** In `diskDrags.ts`, `end(dropEffect)` revokes main's token only on `"none"`. Otherwise it does `shared = null` without `dragRevoke`. The overlay answers `move`, so main keeps a redeemable token until its 30 s expiry (the MW69 comment at the head of diskDrags.ts). `held` and `own` are cleared, so the source registry is clean. Only main's token is stale.
  - Who can redeem it: a frame that holds both the token string and an fs key. An Option A overlay that never calls `getData` holds neither. The branch's own rule is still broken: MW69 says "a drag that lands nowhere revokes it", and a D″ drop lands nowhere for main.
  - Develop has no token (`end()` only clears `held`), so this becomes live at merge.
- **Same-origin is not a boundary (not measured, standard same-origin rule).** A files-origin overlay can script sibling `app://files` frames through `parent.frames[i]`, and those frames hold fs sessions. So Option A's missing key limits direct capability only. The real protection is that the overlay renders nothing and parses nothing.

### Option A vs B: A

- B boots the full editor-client bundle. Widening `isFilesPage` to admit `?view=drop` would hand that page an fs key.
- A is about 30 lines with no input surface, and a separate exact-match guard keeps it keyless.
- B's only saving is one served file. That costs nothing (`:60`).

### Conditions

| # | Status | Condition | Check |
|---|---|---|---|
| TD-1 | changed | Build on develop. A trial merge with feat/drag-anywhere is the compatibility gate. | On the D″ head: `git merge --no-commit --no-ff origin/feat/drag-anywhere` gives 0 conflicts. Then the branch's explorer and diskDrags tests, the D″ tests and TD-15 are green on the merged tree. Record the merged tree hash in the PR. Re-run when either branch moves and before drag-anywhere lands. |
| TD-2 | changed | The tree's only diff is one appended post in the row `dragstart` (trusted only) and one in `dragend`. No other line changes in diskDrags/droppedRow/dropForeign/acceptsDragOver/draggable. | `git diff` on those files shows only those added lines. Existing explorer tests are unedited and green. |
| TD-3 | kept | No synthetic drag event anywhere. | `rg dispatchEvent\|new DragEvent` across the D″ diff gives 0 hits. |
| TD-4 | changed | The parsers also cover `EDITOR_DRAG_START/END/AT/DROP`. START/END are accepted only from a tree files frame's contentWindow. AT/DROP are accepted only from the overlay's contentWindow, and only while a START is open. Each is refused from every other window. | Unit test: every message from the wrong window is refused, and an extra field rejects the message. |
| TD-5 | changed | The overlay posts DROP only from an `isTrusted` drop between a START and its END. A second DROP is refused. | A fake overlay test posts DROP with no START, posts after END, and posts twice. Nothing is inserted. |
| TD-6 to TD-12 | kept | | |
| TD-13 | new | The overlay is the static `app://files/drop.html`. A separate exact `DROP_PAGE` constant is allowed in `isAllowedSubframeUrl`. `isFilesPage` is unchanged. | A guard test: `filesFrameKey` is null for the drop.html frame, and its `api/fs` POST is refused 403 (an e2e request from the overlay). |
| TD-14 | new | The overlay never calls `getData`, renders no text and has no inline script. It is under `filesCsp()`. | `rg getData drop.js` gives 0 hits. A CSP header test. |
| TD-15 | new | After a D″ drop the source revokes main's token before it reads (on the merge). | diskDrags test: start(trusted, armed) → end("move") → editor-drop ack → `dragRevoke` is sent. |
| TD-16 | new | The overlay covers editable page panes only and never intersects a files frame rect. It is removed on END, Escape, window blur, page hide, or 2 s with no dragover. | Tests for each removal path. A cross-root W3 drop on the merge still works. After the drag the overlay has `pointer-events:none`. |

### Gating measurements

- **U-T6:** the Mac real-pointer overlay probe with drop.html as built. The CGEvent harness in `~/.asap-test` drags into a page body, 20/20 drops at the release point, and the tree is unchanged afterwards.
- **U-T2:** zoom 0.8 and 1.25, 20/20.
- **U-T4:** the first dragover arrives ≤ 100 ms after the overlay appears. Indicator p95 ≤ 16 ms.
- **U-T7:** the same probe on Linux with drop.html, 3 runs (that page was not measured before).

### Kill criteria

- A stuck hit-testable overlay that eats one click.
- Any drop on the wrong line.
- Any fs reply to the overlay frame.
- TD-15 cannot be met without editing an existing explorer test.
- If U-T6 fails, ship only the MW67 menu item.

## Amendment 2 (author, 2026-12-16) — review of the build: TD-16's clock cancels real drags

Found while reviewing the D″ build (worktree `cli-tree-drop`, uncommitted on osionos `102c325e5`).

### Fact

- `useDesktopFilesFrame.ts:142-146` arms a 2 s clock at START and re-arms it only on an overlay
  dragover (`:220`). The page gets nothing else during the drag: it is another process, so it sees no
  dragover of its own (U9), and the tree's `drag` events stop at the frame edge (U-T1).
- So a drag that takes more than 2 s to leave the tree, or rests more than 2 s over the tab strip or
  the sidebar, is cancelled: `stopDrag` clears the session and the overlay goes `pointer-events:none`.
  The release then does nothing and says nothing. The build's own `Caveat:` line states it.
- A person choosing where to put a file takes more than 2 s often. U-T6/U-T7 would still pass, because
  a scripted drag crosses in under a second.

### Proposal — replace the clock with a proof that the drag is over

1. **STRAY.** `drop.js` posts `osionos-editor/drag-stray` (no fields) on a trusted `pointermove`,
   `pointerdown` or `wheel` in the overlay document. Chromium sends no pointer or wheel event to any
   document while a native drag runs, so one of them over a hit-testable overlay proves the drag
   ended without an END. The page then does what END does. The parser takes it only from an overlay
   window while a START is open (TD-4's rule for AT/DROP), exact shape, extra field rejects.
2. **The clock stays as a backstop only:** 30 s since START or the last overlay dragover, instead of 2 s.
3. Everything else in TD-16 stays: END, DROP, Escape, window blur, page hide, visibility change, the
   tree frame unmounting; plus one more exit, the tree frame's page starting again (`EDITOR_READY`
   from the frame that sent START).
4. TD-2 unchanged: the tree's diff stays one post in `dragstart` and one in `dragend`.

### What this leaves open (stated, not solved)

- A lost END (the dragged row unmounts mid-drag, so React's delegated `dragend` never runs) with the
  pointer at rest over the overlay, then a click with no movement at all: that one click is eaten
  (STRAY fires on its `pointerdown` and removes the overlay). With the 2 s clock the same click was
  eaten if it came within 2 s; after 2 s it was not. With STRAY every case that involves moving the
  pointer onto the overlay is covered at once, which the clock did not do.
- "No pointer event during a native drag" is Chromium behaviour I state from the engine's design, not
  from a measurement in this app. Gate: U-T6/U-T7 count STRAY messages during the 20 drops; one STRAY
  before the release in any run fails the unit (a false STRAY cancels a real drag, visibly).

### Smaller changes in the same pass (no condition touched, listed for the record)

- `drop.js` answers `dropEffect` from the drag's `effectAllowed` (move when allowed, else copy, else
  link) instead of the literal "move": `origin/feat/drag-anywhere` sets `effectAllowed = effectsOf(drags)`
  (`WorkspaceExplorerRow.tsx:103` there), and a mismatch delivers no drop (measured: "copy" → 0 drops).
- A page with no block takes the drop as its first block (the build refused it): same insert-only,
  one undo step, `canEditBody` first.
- The frame's sensitive list matched a folder named `etc` at any depth; narrowed to `etc` as the first
  segment (a root at `/`). Still over-refuses rather than under-refuses.

### Question for the ruling

Is TD-16 met by "END, DROP, STRAY, Escape, blur, page hide, visibility change, tree frame gone or
restarted, or 30 s without a dragover", with the STRAY count as a gating measurement?

## Re-ruling 2 (devil, 2026-12-16)

**Verdict: PROCEED-WITH-CONDITIONS on Amendment 2.** The 2 s clock is the defect the author names: `useDesktopFilesFrame.ts` `resetIdle` arms 2000 ms and only an overlay AT re-arms it, so a human pause cancels the drag in silence. STRAY ends the session on proof of a pointer over the overlay, not on time.

Facts: `treeDrop.ts:112` `cancel` clears only `drag`, so STRAY → `stopDrag` cannot drop a pending read. Messages from one window arrive in order, so a release on the overlay posts DROP before any STRAY. On `origin/feat/drag-anywhere`, `effectsOf` returns `"copyMove" | "move"` (`explorerForeignDrops.ts:11`), so the new `dropEffect` mapping answers "move" on both branches today. `diskDrags.ts:111` revokes only on `"none"`.

Unknown, gated: whether Chromium delivers no pointer or wheel event to a drop target during a native drag. This holds for pointermove and pointerdown by the engine's design. It is not measured for wheel or trackpad scroll on macOS, X11 or Wayland.

| # | Status | Condition | Check |
|---|---|---|---|
| TD-4 | changed | Also `EDITOR_DRAG_STRAY`: exact `{type}`, origin app://files, from a registered overlay's contentWindow, only while a START is open. It does what END does. It never touches a pending read. | Refused from a tree frame, a foreign window, with no session open, and with an extra field. A STRAY after DROP leaves the read to complete. |
| TD-16 | changed | The overlay covers editable page panes only and never intersects a files frame rect. It is removed on END, DROP, STRAY, Escape, window blur, page hide, visibility change, unmount of the tree frame that sent START, `EDITOR_READY` from that frame, or 30 s with no START or AT. `drop.js` posts STRAY only from an `isTrusted` pointermove, pointerdown or wheel listener (passive, no preventDefault), at most once per dragenter. | One test per exit. Lost END (source row unmounted): the first pointermove removes the overlay, and a press with no motion is the only input lost (the 2nd click lands). Without drop.js the session ends at 30 s. W3 cross-root drop on the merge. `pointer-events:none` after. |
| TD-9 | changed | `etc` counts only as the first segment, and so does `private/etc` (macOS `/etc` → `/private/etc` when a root is opened at `/`). | Refused: `etc/hosts`, `private/etc/hosts`, `Etc/x`. Accepted: `src/etc/app.conf`. |
| TD-7 | changed | An empty page takes the drop as block 0, only when the root holds 0 `article[data-draggable-block-id]`. Same insert-only, one undo step, `canEditBody`, TD-6 page pin. | Tests: empty page, empty read-only page, a page that gains a block between AT and content. |
| TD-15 | changed | Revoke after the editor-drop ack for every effect other than `"none"`, not only for "move". | diskDrags test with end("move"), end("copy") and end("link"). |

The `dropEffect` mapping touches no condition. `"none"` falls through to "link", which is harmless because Chromium delivers no drop. TD-14 holds: `effectAllowed` is not `getData`.

**Gating U-T8 (Mac CGEvent and Linux, 3 runs each, as part of U-T6/U-T7).** 20 drops paced like a person: rest 3 s over the tree, 3 s over the tab strip and 3 s over the overlay. Cross slowly. Scroll once (wheel, and trackpad on the Mac) over the overlay mid-drag. Pass needs all of these:
- 20/20 drops land;
- 0 STRAY before release;
- DROP arrives before any STRAY.

If only the scroll step produces a STRAY, remove `wheel` from the STRAY set and re-run. A pointermove or pointerdown STRAY during a drag fails the unit: ship the MW67 menu item only.

**Kill criteria.** "Eats one click" is replaced by: the overlay stays hit-testable after a trusted pointer input reaches it, or more than one press is lost after a drag ends. New: any STRAY before release in a U-T8 run.

Residual accepted: a lost END, a release over the overlay that produced no drop (Escape), and then a press with no motion loses that one press. This needs two faults in a row. Closing it needs a tree-side post on row unmount, which TD-2 forbids. The 30 s backstop stays because it is the only exit when drop.js never runs (no STRAY, no AT). It bounds a dead overlay to 30 s of eaten clicks. A real drag that rests 30 s is cancelled silently, which is accepted.

## Outcome of the gates (author, 2026-12-16)

- U-T7, U-T2 and U-T8 on Linux: 20/20 in every run, 0 STRAY before the release.
- U-T6, U-T2 on the Mac: 20/20, 0 STRAY.
- U-T8 on the Mac, first pass: 0/20, a STRAY before every release. The overlay recorded one trusted
  `wheel` (buttons 1) between `dragenter` and `drop` and no pointer event: macOS scrolls while a drag
  is held. This is the case the re-ruling names ("if only the scroll step produces a STRAY, remove
  `wheel` from the STRAY set and re-run"). `wheel` was removed; the re-run gave 20/20, 20/20, 20/20
  with 0 STRAY, and a quick run 20/20.
- TD-16 as built therefore reads: STRAY only from an `isTrusted` pointermove or pointerdown.
- The decision record is ADR 0125.
