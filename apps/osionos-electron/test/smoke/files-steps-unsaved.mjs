// An unsaved edit survives a bulk close: Close All from the tab menu asks once in the page's own
// box, with Cancel focused first, and Escape keeps the edit. An armed editor saves by itself 1.2 s
// after the last key (useMonacoEditor SAVE_DEBOUNCE_MS), so "kept" is one of two outcomes: the tab
// still marked unsaved with the disk as it was, or the editor's own save landed the edit on disk.
// Either way no edit is lost; a closed tab with the old bytes on disk is the FAIL. The editor's undo
// then clears the edit, so the steps after this one see the file as it is on disk.
// Caveat: the editor is the frame showing FILE, but the press lands at the widest files frame's
// place (paneIframe); a layout where another pane is wider types into that pane, and the step then
// reads FAIL (safe). A host slow enough that the save
// lands before Close All is chosen opens no box, and the step reads FAIL (safe, a false alarm).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sleep } from "./smoke-cdp.mjs";
import { until } from "./machines-page.mjs";
import { paneIframe } from "./machines-frames.mjs";
import { DISK, DISK_ROOT } from "./files-disk-fixture.mjs";

const FILE = DISK.linkTarget;
const VIEW_LINES = `document.querySelector(".monaco-editor .view-lines")`;
const tabOf = (title) => `[...document.querySelectorAll("[data-tab-id]")].find((t) => t.getAttribute("title") === ${JSON.stringify(title)})`;
const markedTab = `[...document.querySelectorAll("[data-tab-id]")].find((t) => t.getAttribute("title") === ${JSON.stringify(`● ${FILE}`)})`;
const closeAll = `[...document.querySelectorAll('[aria-label="Tab actions"] [role=menuitem]')].find((n) => n.textContent.trim() === "Close All")`;
const box = `[...document.querySelectorAll("[role=dialog]")].find((d) => d.innerText.includes("unsaved changes"))`;
const bytes = () => { try { return readFileSync(join(DISK_ROOT, FILE), "utf8"); } catch { return null; } };
const sha256 = (text) => (text === null ? null : createHash("sha256").update(text).digest("hex"));

// The status bar names the file it edits, so a second editor frame is never mistaken for this one.
const SHOWS_FILE = `Boolean(${VIEW_LINES} && document.querySelector(${JSON.stringify(`[title="${FILE}"]`)}))`;
const editorFrame = (ctx) => until(async () => {
  for (const frame of await ctx.fr.live()) if (frame.id !== ctx.tree.id && await ctx.fr.evaluate(frame, SHOWS_FILE).catch(() => false)) return frame;
  return null;
}, Boolean, 8000);

async function typeUnsaved(ctx, frame) {
  await ctx.fr.press(frame, paneIframe, VIEW_LINES);
  await ctx.p.key("End", "End", 2);
  await ctx.c.send("Input.insertText", { text: "x" });
  return Boolean(await until(() => ctx.p.evaluate(`Boolean(${markedTab})`), Boolean, 8000));
}

async function closeAllAsks(ctx) {
  const at = await ctx.p.centre(markedTab);
  if (at) await ctx.p.clickAt(at.x, at.y, 1, "right");
  const shown = at ? await until(() => ctx.p.evaluate(`Boolean(${closeAll})`), Boolean, 4000) : false;
  const chosen = shown ? await ctx.p.press(closeAll) : false;
  if (!chosen) await ctx.p.key("Escape");
  const text = chosen ? await until(() => ctx.p.evaluate(`${box}?.innerText ?? null`), Boolean, 4000) : null;
  // WHY: the box moves focus on its next animation frame, not as it renders.
  const focused = text ? await until(() => ctx.p.evaluate(`document.activeElement?.textContent?.trim() ?? null`), (name) => name === "Cancel", 2000) : null;
  await ctx.p.shot("close-all-unsaved-box");
  if (text) await ctx.p.key("Escape");
  const gone = text ? await until(() => ctx.p.evaluate(`!${box}`), Boolean, 4000) : false;
  return { chosen: Boolean(chosen), text, focused, gone: Boolean(gone) };
}

export async function stepsUnsaved(ctx) {
  const before = bytes();
  const beforeHash = sha256(before);
  const frame = ctx.tree ? await editorFrame(ctx) : null;
  const dirty = frame ? await typeUnsaved(ctx, frame) : false;
  if (!dirty) return ctx.say("close-all-asks-before-unsaved-changes", false, `editor ${frame ? "found" : "not found"}, no tab titled "● ${FILE}" after typing`);
  const asked = await closeAllAsks(ctx);
  const kept = await ctx.p.evaluate(`Boolean(${markedTab})`);
  const open = await ctx.p.evaluate(`Boolean(${tabOf(FILE)})`);
  const disk = bytes();
  const held = kept && disk === before ? "kept unsaved, disk unchanged" : open && disk === `${before}x` ? "saved by the editor itself" : null;
  ctx.say("close-all-asks-before-unsaved-changes", asked.chosen && Boolean(asked.text?.includes(FILE)) && asked.focused === "Cancel" && asked.gone && held !== null,
    `Close All ${asked.chosen ? "chosen" : "not chosen"}, box ${JSON.stringify(asked.text)}, focused ${JSON.stringify(asked.focused)}, closed by Escape ${asked.gone}, edit ${held ?? `lost: tab ${open ? "open" : "closed"}, disk ${JSON.stringify(disk)}`}`);
  // WHY: the box covered the frame, and IntersectionObserver v2 says "visible" again up to ~100 ms
  // after it is gone; a press before that is refused by design (LF31), and the undo then never lands.
  await sleep(400);
  await ctx.fr.press(frame, paneIframe, VIEW_LINES);
  await ctx.p.key("z", "KeyZ", 2);
  // The disk is the truth: an armed editor saves the undone text 1.2 s after the key, even when the
  // undo lands while the edit's own save is in flight (the folder watcher's echo of that save once
  // reloaded the edit over the undo, 2026-12-14). The tab's mark is read once the disk is back.
  const undoneAt = Date.now();
  const restored = (await until(async () => sha256(bytes()), (hash) => hash === beforeHash, 6000)) === beforeHash;
  const tookMs = Date.now() - undoneAt;
  const clean = restored ? Boolean(await until(() => ctx.p.evaluate(`!${markedTab}`), Boolean, 5000)) : null;
  const after = bytes();
  const diskSays = restored ? `unchanged in ${tookMs} ms` : after === `${before}x` ? "still holds the edit" : `changed to ${JSON.stringify(after?.slice(-40))}`;
  const tabSays = clean === null ? "not checked (disk first)" : clean ? "clean" : "still unsaved";
  ctx.say("unsaved-edit-undone", restored && clean === true, `tab ${tabSays} after undo, disk ${diskSays}`);
}
