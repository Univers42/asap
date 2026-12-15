// A drag inside This computer's own frame onto a folder that is out of view: the pointer holds near
// the tree's bottom edge until the tree scrolls the folder up, then drops onto it, the way a person
// drags past what Local's short section beside Roam shows. The move must land with no box (MW84, MW89).
// Caveat: the hold gives up after 8 s; a slower scroll reads FAIL. The file is read in a bounded
// poll of 6 s after the drop. The folder's place is read in the frame without scrolling it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./machines-page.mjs";
import { treeRow } from "./machines-frames.mjs";
import { edgeDrag, rowAgainstEdge } from "./machines-tree.mjs";
import { DISK_ROOT } from "./files-disk-fixture.mjs";

const ANCHOR = "anchor";
const INSIDE = "inside";
const SOURCE = "a-far.txt";
const BODY = "dragged past the tree's edge\n";
const TARGET = "zz-far";
const ROW_PX = 28;
const PADS = ["m-pad-1", "m-pad-2", "m-pad-3", "m-pad-4"];
const bytes = (file) => { try { return readFileSync(file, "utf8"); } catch { return null; } };

// Under anchor/ the folders sort first: inside/ (holding the file), four pads, then zz-far/, so with
// both folders open the target sits eight rows below anchor. Folded, anchor shows nothing new.
export function seedEdge() {
  writeFileSync(join(DISK_ROOT, ANCHOR, INSIDE, SOURCE), BODY);
  for (const dir of [...PADS, TARGET]) mkdirSync(join(DISK_ROOT, ANCHOR, dir), { recursive: true });
}

// Presses folder `name` when its fold is not `open`, then waits for `child` to show (or to go).
async function fold(ctx, local, name, child, open = true) {
  const { fr } = ctx;
  if ((await fr.evaluate(local.frame, `${treeRow(name)}?.getAttribute("aria-expanded")`)) !== String(open)) {
    await fr.press(local.frame, local.iframe, `${treeRow(name)}?.querySelector("div")`);
  }
  return until(() => fr.evaluate(local.frame, `Boolean(${treeRow(child)}) === ${open}`), Boolean, 5000);
}

export async function edgeScroll(ctx, local) {
  const { fr, box, say } = ctx;
  const source = join(DISK_ROOT, ANCHOR, INSIDE, SOURCE);
  const target = join(DISK_ROOT, ANCHOR, TARGET, SOURCE);
  await box.pace();
  box.settle();
  const listed = await fold(ctx, local, ANCHOR, TARGET) && await fold(ctx, local, INSIDE, SOURCE);
  // Folder sections keep four rows each, so a short frame scrolls its stack: bring this one into view.
  if (listed) await fr.evaluate(local.frame, `${treeRow(SOURCE)}?.closest("[data-explorer-section]")?.scrollIntoView({ block: "nearest" })`);
  const from = listed && await fr.at(local.frame, local.iframe, `${treeRow(SOURCE)}?.querySelector("div")`);
  const before = from && await fr.evaluate(local.frame, rowAgainstEdge(TARGET));
  const tall = before && before.box[1] - before.box[0];
  say("same-frame-tree-shows-four-rows", tall >= 4 * ROW_PX, `tree area ${tall} px, stack [client, scroll, top] ${JSON.stringify(before?.stack)}`);
  // An ancestor that cuts the tree's bottom off hides its last rows and the band that scrolls it.
  say("same-frame-tree-shows-its-own-bottom", before?.clipped === 0, `${before?.clipped} px of the tree's scroll area below what its frame shows, under ${before?.under}`);
  if (!before?.hidden) return say("same-frame-drag-scrolls-to-a-hidden-folder", false, `rows listed ${Boolean(listed)}, ${TARGET} before the press ${JSON.stringify(before)}`);
  const drag = await edgeDrag(ctx, local.frame, local.iframe, from, TARGET);
  const moved = await until(() => Promise.resolve(bytes(target) === BODY && !existsSync(source)), Boolean, 6000);
  const scrolled = drag && drag.scrolled[1] > drag.scrolled[0];
  say("same-frame-drag-scrolls-to-a-hidden-folder", Boolean(drag?.reached && scrolled && moved) && box.quiet(),
    `${TARGET} ${before.room} px below the edge at the press; held ${drag?.waited} ms, scrollTop ${JSON.stringify(drag?.scrolled)}, reached ${drag?.reached}, frame drag events ${JSON.stringify(drag?.seen)}, aimed ${JSON.stringify(drag?.aimed)}, area box ${JSON.stringify(drag?.box)}; ${moved ? "moved" : "did not move"}, box ${box.quiet() ? "none" : "opened"}`);
  await fold(ctx, local, ANCHOR, TARGET, false);
}
