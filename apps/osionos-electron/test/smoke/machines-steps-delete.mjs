// Delete-side steps of the machines smoke on machine R's folder: a file dragged into a folder, a
// delete through the Delete key and main's box (which names the machine and says it cannot be
// undone), a declined delete that changes nothing, and a save under a group-writable folder
// refused with the shared-path line (MW5) while R's bytes stay as they were.
// Caveat: the box's wording is read from its X window name and the framebuffer shot, not parsed
// from pixels: "names the machine" is judged on the window name when the toolkit puts the message
// there, and reported as INFO otherwise (the shot is the evidence). Polls are bounded (8 s).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./machines-page.mjs";
import { FILES_PAGE, paneIframe, treeRow } from "./machines-frames.mjs";
import { CANCEL, YES_SECOND } from "./machines-boxes.mjs";
import { SHARED_BODY, SHARED_DIR, SHARED_DOC, UNICODE_NAME } from "./machines-fixture.mjs";
import { rows } from "./machines-steps-folder.mjs";
import { ANCHOR, EDIT, MADE_DIR, MADE_FILE, onDisk } from "./machines-steps-write.mjs";
import { dragRow, focusRow } from "./machines-tree.mjs";

const LIVE_NAME = "fresh-from-R.txt";
const SHARED_LINE = "A folder on the way to this one can be changed by other accounts on that machine, so ASAP will not write here.";
const bytes = (file) => { try { return readFileSync(file, "utf8"); } catch { return null; } };

async function dragMove(ctx) {
  const { fr, say, info, tree, treeIframe } = ctx;
  await focusRow(ctx, tree, treeIframe, ANCHOR, ANCHOR);
  const landed = () => Promise.resolve(onDisk(ctx, MADE_DIR, MADE_FILE) && !onDisk(ctx, MADE_FILE));
  const how = await dragRow(ctx, tree, treeIframe, MADE_FILE, MADE_DIR, landed);
  const listed = await fr.evaluate(tree, rows).catch(() => null);
  if (how) info("drag-method", how);
  say("drag-moves-a-file-into-a-folder", Boolean(how), how ? `${MADE_DIR}/${MADE_FILE} on R` : `not moved; on R top ${onDisk(ctx, MADE_FILE)}, inside ${onDisk(ctx, MADE_DIR, MADE_FILE)}, rows ${JSON.stringify(listed)}`);
}

// Focus `name`, press Delete, answer the box with `keys`; answers the box's window name or null.
async function deleteKey(ctx, name, keys, shot) {
  const { p, box, tree, treeIframe } = ctx;
  await box.pace();
  const focused = await focusRow(ctx, tree, treeIframe, name, ANCHOR);
  box.settle();
  if (focused) await p.key("Delete");
  const boxName = focused ? await box.answer(keys, shot ? () => p.screen(shot) : undefined) : null;
  return { focused, boxName };
}

async function deletes(ctx) {
  const { say, info, studio } = ctx;
  const { focused, boxName } = await deleteKey(ctx, LIVE_NAME, YES_SECOND, "delete-box");
  const gone = await until(() => Promise.resolve(!onDisk(ctx, LIVE_NAME)), Boolean, 8000);
  say("delete-key-removes-the-file-on-the-machine", Boolean(boxName) && gone, `focused ${focused}, box ${JSON.stringify(boxName)}, ${LIVE_NAME} ${gone ? "gone from R" : "still on R"}`);
  const wording = boxName ?? "";
  const named = /Studio/.test(wording) && /cannot be undone/i.test(wording);
  if (named) say("delete-box-names-the-machine", true, JSON.stringify(wording));
  else info("delete-box-wording", `window name ${JSON.stringify(wording)} (machine ${studio}); the wording is in the delete-box shot`);
  const before = bytes(join(ctx.fx.root, UNICODE_NAME));
  const declined = await deleteKey(ctx, UNICODE_NAME, CANCEL);
  await until(() => Promise.resolve(false), Boolean, 1500);
  const after = bytes(join(ctx.fx.root, UNICODE_NAME));
  say("declined-delete-changes-nothing", Boolean(declined.boxName) && after !== null && after === before, `focused ${declined.focused}, box ${JSON.stringify(declined.boxName)}, file ${after === null ? "gone" : after === before ? "unchanged" : "changed"}`);
}

// A save of shared/doc.txt: refused with the shared-path line; R's bytes unchanged.
async function sharedSave(ctx) {
  const { p, c, fr, say, tree, treeIframe } = ctx;
  await fr.press(tree, treeIframe, `${treeRow(SHARED_DIR)}?.querySelector("div")`);
  await until(() => fr.evaluate(tree, rows), (l) => l?.includes(SHARED_DOC), 5000);
  const before = new Set((await fr.live()).map((f) => f.id));
  await fr.press(tree, treeIframe, `${treeRow(SHARED_DOC)}?.querySelector("div")`);
  const pane = await fr.find((u, f) => u.startsWith(FILES_PAGE) && !u.includes("?machine=") && !before.has(f.id), `Boolean(document.querySelector(".monaco-editor .view-lines"))`, 15_000);
  if (!pane) return say("shared-path-save-refused", false, "no pane for the shared file");
  await until(() => fr.evaluate(pane, `document.querySelector(".monaco-editor .view-lines")?.innerText ?? ""`), (t) => t?.includes("Under a folder"), 8000);
  await fr.press(pane, paneIframe, `document.querySelector(".monaco-editor .view-lines")`);
  await p.key("End", "End", 2);
  await c.send("Input.insertText", { text: EDIT });
  await p.key("s", "KeyS", 2);
  const alert = await until(() => fr.evaluate(pane, `document.querySelector("[role=alert]")?.innerText ?? null`), (t) => t?.includes(SHARED_LINE), 8000);
  const disk = bytes(join(ctx.fx.root, SHARED_DIR, SHARED_DOC));
  say("shared-path-save-refused", Boolean(alert?.includes(SHARED_LINE)) && disk === SHARED_BODY, `alert ${JSON.stringify(alert)}, R's bytes ${disk === SHARED_BODY ? "unchanged" : JSON.stringify(disk)}`);
  await p.shot("shared-path-refused");
}

export async function stepsDelete(ctx) {
  if (!ctx.tree) return;
  await dragMove(ctx);
  await deletes(ctx);
  await sharedSave(ctx);
}
