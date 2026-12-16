# 0115. A row dragged between two frames carries only a nonce, and main redeems it once, behind its box

- Status: accepted (2026-12-14). devil: PROCEED-WITH-CONDITIONS, machines-writes Amendment 3, MW69–MW78 (2026-12-14), gated on the U16 spike. The arm and IOv2 terms are superseded by ADR 0118; see Amendment 7 below.
- Date: 2026-12-14
- Deciders: devil (ruling); the desktop builder (apps/osionos-electron) and the editor-client builder (osionos `src/editor-client/`, `src/features/ide/ui/`) live with it.
- Ruling: `/mnt/storage/dlesieur/research/rulings/machines-writes.md`, "Amendment 3 — drag across frames".

## Context

- Each machine's tree is its own frame (`app://files/index.html?machine=<id>`), and so is This computer. The drag ledger (`createDragLedger`, osionos `src/editor-client/diskDrags.ts`) belongs to one document, so a row can only be dropped inside the frame it came from.
- `setData` works only during `dragstart`, so a frame cannot ask main for a token and still write it before the drag leaves. During `dragover` a frame sees only the flavour list (`types`), never the data.
- The target frame gets no pointer press, so its arm gate (ADR 0099, LF31) is never armed at the drop.
- Main already holds the window's clipboard and one `transfer()` path (`native/transferEngine.mjs`), and its box asks before a write between roots (MW47).
- U16 (2026-12-14, packaged Linux 0.6.42, `test/smoke/cross-frame-drag-probe.mjs`): Chromium delivers a trusted `drop` between two sibling `app://files` frames with the source frame's flavours. Not measured on the mac package.

## Decision

- **Source frame (MW69, MW72).** On a trusted `dragstart` in an armed frame, the row mints a 128-bit nonce and writes it under `application/x-asap-drag`, next to the same-frame flavour. It also sends `dragBegin {nonce, root, rel}` to main. `effectAllowed` is `copyMove`. A `dragend` with `dropEffect` "none" sends `dragRevoke` (MW74), and so does the frame's next arming (MW80). A disarm alone does not (MW79, Amendment 4).
- **Main's record (MW69).** `native/transferDragTokens.mjs` keeps {window, frame, session, root, rel} per nonce. A record lives 30 s on both the wall and monotonic clocks, is used once, and at most 8 are live. A duplicate nonce is refused. A closed session or a dropped root kills its records.
- **Target frame (MW72, MW73).** Over a drag it reads `types` only. It accepts when the nonce flavour is there, its own ledger holds no drag of that root, the frame is drawn unobscured (IntersectionObserver v2) and the root takes edits. It does not need the arm. A trusted `drop` sends `dropTransfer {token, root, toDir, mode}`, where `mode` is "copy" with Alt held and "cut" otherwise.
- **Redeeming (MW70, MW71).** Main waits up to 2 s for a late `dragBegin`. It then checks that the token is live, unused and from the same window, and that both roots are in their frames' scope. It re-resolves both ends and goes through the one `transfer()` path, behind the same box as a paste between roots. Self, descendant, read-only and identity checks run in main.
- **Unchanged (MW75, MW76).** A drop on the frame's own folder still goes through `claim` and renames without a box. An OS drop never carries the nonce and never calls `dropTransfer`. The nonce is never written as `text/plain` or as a file.

## Consequences

- A cross-frame drop can only do what a Copy/Cut/Paste between the same two roots does. The frame carries no path across, and main's box remains the authority.
- A drop between two roots inside one frame also goes through main and its box, because the ledger claims only its own root.
- A source frame that is not armed starts a drag main never hears of; its drop is refused as unknown after 2 s and worded in the target. Superseded with the arm gate (ADR 0118, MW104).
- The packaged smoke (`test/smoke/machines-steps-drag.mjs`) drags between two machine frames on Linux under Xvfb: a plain drag moves, an Alt drag copies, and main's box asks first. The fixture's machines share one filesystem, so it proves the frame-to-frame path, not a copy between two disks. `test/transfer-across-drag.test.js` runs a cut and a copy between a machine and This computer through main, without a pointer.
- On Linux under X, the source window loses focus about 38 ms after `dragstart` when it held focus before the press, and that blur disarms the frame. Before Amendment 4 the disarm revoked the token, and the smoke's first drag failed on every run (4 of 4).
- `test/smoke/machines-steps-drag-disk.mjs` drags between This computer and a machine on Linux both ways, replays an Escaped drag's nonce (refused), and records whether a same-frame move survives the blur (MW84).
- On Linux the computer-to-machine cut is refused before main's box because the fixture has no Trash; that run proves the refusal, not a cut that lands.
- A row in This computer moved about 30 px down while a drag hovered its frame (measured three times, cause not found). The smoke measures the target row again under the pointer before it lets go.
- An Alt drag released on a tree's empty space never drops on Linux under X: the root's `dragover` leaves `dropEffect` at "move", and Chromium sends no `drop` for an Alt drag whose target answered "move". Rows set the effect by Alt; the root does not. Not changed here.
- Not covered by a smoke yet: the mac package (MW77, MW78), and whether the target's Alt state is reliable on mac.

## Amendment 4 — a disarm mid-drag does not revoke (2026-12-14)

Superseded with the arm gate by ADR 0118 and Amendment 7; kept for the measurements.

devil: PROCEED-WITH-CONDITIONS, machines-writes Amendment 4, MW79–MW85.

- **MW79.** MW72's "on disarm it sends `dragRevoke`" is withdrawn. A trusted drag's nonce ends by a `dragend` with "none", a single redeem, main's 30 s TTL, a session or root drop, the next `start()`, or the next arming. `setArmed(false)` revokes nothing.
- **MW80.** `setArmed(true)` revokes a leftover shared nonce and clears the frame's own drag, so a press after a drag whose `dragend` was lost ends that token at once.
- **MW81, MW82.** The disarm test now says the nonce is kept and a `dragend` with "none" still revokes it. The source still needs the arm at `dragstart`; the target keeps `isTrusted`, IOv2 visibility, `edits()`, and main's scope and box. No new caller of `dropTransfer`.
- **MW83.** Each MW78 direction passed 3 of 3 packaged Linux runs on 2026-12-14 (79 PASS, 0 FAIL each), and so did the negative run: Escape mid-drag, then a drop replaying the nonce is refused. Logs: `machines-writes-mw83-smoke-{1,2,3}.log` next to the ruling. The mac runs are pending.
- **MW84.** A same-frame move (`claim` needs `drag.arm === armOf()`) is refused on Linux: in 3 of 3 runs the trusted `drop` reached the `anchor` row and the file did not move. That fits the blur having disarmed the frame before the drop; no check was instrumented to prove which one refused. The claim check is not loosened here.
- **MW86–MW92 (Amendment 5, 2026-12-15).** MW84's refusal was a bug on develop since LF64, fixed first on develop as its own unit (MW90). LF64's claim now reads "armed at `dragstart`, no re-arm since, still visible": `claim` needs a trusted drag, `drag.arm !== null`, `drag.arm === armings` and an IOv2-visible frame, so the drag's own blur no longer refuses (MW86). An arming or a hidden page forgets the held drag (MW87), and a root drop claims only an `isTrusted` event (MW88). The root's `dragover` sets `dropEffect` as a row does: only for a foreign drag, Alt gives "copy" and otherwise "move"; the frame's own drag allows "move" alone, so it keeps that (MW91). The Linux traces and 3 of 3 runs onto a row and onto root space are `machines-writes-mw89-*.log` next to the ruling (MW89); under xvfb no blur fires mid-drag, so the Mac runs are the ones that show the fix.
- What this gives up: the nonce now lives from `dragstart` until one of the ends above, instead of about 38 ms on X. Who can read it is unchanged: only a trusted `drop` reads it with `getData`.

## Amendment 7 — drags after the arm gate (2026-12-16)

devil: PROCEED-WITH-CONDITIONS, machines-writes Amendment 7, MW104–MW111. ADR 0118 deleted the arm gate and the IOv2 visibility it fed, so the rows that read them are restated.

- **MW104.** A trusted `dragstart` on a desktop tree mints the nonce, records it and sends `dragBegin`, with no arm. An untrusted one gets a nonce and no record, and main hears nothing.
- **MW105.** MW80 and MW87 go with the gate. A leftover token ends by a `dragend` with "none", a single redeem, the next `start()`, main's 30 s TTL, or a session or root drop.
- **MW106.** `claim` returns `rel` for the ledger's own trusted record with the same nonce and root. MW88 and MW91 are unchanged.
- **MW107.** A target accepts a foreign drag when the nonce flavour is there, its ledger holds no drag of that root, and the root takes edits. Main's checks and box (MW47, MW70, MW71) are unchanged.
- **MW108.** No arm code is left in the editor-client (`armGate.ts`, `setArmed`, `setVisible`, `pageHidden`).
- **MW109–MW110.** MW83 and MW89 run on the packaged Linux app and then on a Mac test copy, with a probe that hooks `fetch` and records `dragBegin`, `dragRevoke`, `dropTransfer` and `dragend`'s `dropEffect`.
- What this gives up: a compromised app page can hide a files frame over its own content and turn a person's drag into a same-root move with no box, the risk ADR 0118 names. A move between roots still needs main's box.
