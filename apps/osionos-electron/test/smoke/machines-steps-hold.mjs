// Edits switch steps of the machines smoke (MW38–MW40, MW37), and holdAndLift for the files smoke. On R's folder: Make read-only,
// from the folder's header (a row never offers the whole folder's switch, asap #238), holds every write with no box and a
// row's menu then says why and offers Allow edits…, which lifts the hold
// through main's box. On V, whose key is browse-only (internal-sftp -R): its folder is shown
// read-only with the server's why on the roots wire and the same held menu.
// Caveat: the roots wire is read by replaying the frame's own last "roots" request (its session
// token and all) from inside the frame; a frame that never asked for its roots reads FAIL. Polls
// are bounded (8 s for a menu, 10 s for a box); a slower host reads FAIL, never a pass.
import { until } from "./machines-page.mjs";
import { machineIframe } from "./machines-frames.mjs";
import { YES_SECOND } from "./machines-boxes.mjs";
import { addMachine } from "./machines-steps-add.mjs";
import { pickFolder, rows } from "./machines-steps-folder.mjs";
import { RENAMED, menuText, rowOf } from "./machines-steps-write.mjs";
import { chooseItem, closeMenu, itemOf, openMenu } from "./machines-tree.mjs";

const HELD = "This folder is read-only. Choose Allow edits… to turn edits back on.";
const isHeld = (menu) => Boolean(menu && ["Rename", "Delete"].every((label) => itemOf(menu, label)?.disabled) && menu.reason === HELD && itemOf(menu, "Allow edits…") && !itemOf(menu, "Make read-only"));
const isOpen = (menu) => Boolean(menu && ["Rename", "Delete"].every((label) => itemOf(menu, label) && !itemOf(menu, label).disabled) && !menu.reason && !itemOf(menu, "Allow edits…"));
// The folder's header in its frame: its menu is the folder's own, as the empty area's is.
const HEADER = `document.querySelector("button[aria-controls][aria-expanded]")`;

// The row's menu, reopened until `wanted` holds of it; closed again before it answers.
async function menuUntil(ctx, frame, iframe, name, wanted) {
  const opened = await until(async () => {
    const o = await openMenu(ctx, frame, iframe, rowOf(name));
    if (o && !wanted(o.menu)) await closeMenu(ctx, frame);
    return o;
  }, (o) => o && wanted(o.menu), 8000);
  const menu = opened?.menu ?? null;
  if (menu) await closeMenu(ctx, frame);
  return menu;
}

// MW38: no box, and a row's menu holds every write with the read-only reason. `at` names the tree
// ({ frame, iframe }), the row whose menu is read, and the prefix of the checks' names.
async function makeReadOnly(ctx, at) {
  const { p, box, say } = ctx;
  await openMenu(ctx, at.frame, at.iframe, HEADER);
  box.settle();
  const chosen = await chooseItem(ctx, at.frame, at.iframe, "Make read-only");
  const menu = await menuUntil(ctx, at.frame, at.iframe, at.row, isHeld);
  say(`${at.prefix}make-read-only-asks-no-box`, Boolean(chosen) && box.quiet(), `chosen ${Boolean(chosen)}, a window opened ${!box.quiet()}`);
  say(`${at.prefix}make-read-only-holds-writes`, isHeld(menu), `menu after ${menuText(menu)}, reason ${JSON.stringify(menu?.reason)}`);
  await p.shot(`${at.prefix}menu-read-only`);
  return isHeld(menu);
}

// MW39: Allow edits… asks main's box; once accepted, every write is offered again. The right-click
// that reopens the menu is the press that arms the frame again after the box.
async function allowEdits(ctx, at) {
  const { p, box, say, info } = ctx;
  await openMenu(ctx, at.frame, at.iframe, rowOf(at.row));
  box.settle();
  await box.pace();
  const chosen = await chooseItem(ctx, at.frame, at.iframe, "Allow edits…");
  const name = await box.answer(YES_SECOND, () => p.screen(`${at.prefix}allow-edits-box`));
  info(`${at.prefix}allow-edits-box`, `chosen ${Boolean(chosen)}, box ${JSON.stringify(name)}`);
  const menu = await menuUntil(ctx, at.frame, at.iframe, at.row, isOpen);
  say(`${at.prefix}allow-edits-lifts-the-hold-through-the-box`, Boolean(name) && isOpen(menu), `box ${name ? "answered" : "never opened"}, menu after ${menuText(menu)}`);
  return Boolean(name) && isOpen(menu);
}

// Make read-only, then Allow edits…; true when edits are on again at the end.
export async function holdAndLift(ctx, at) {
  return (await makeReadOnly(ctx, at)) && allowEdits(ctx, at);
}

// The frame's roots as main answers them, through the frame's own last "roots" request.
async function rootsOf(fr, frame) {
  const sent = frame.session.events.filter((e) => e.method === "Network.requestWillBeSent" && /"op":"roots"/.test(e.params.request.postData ?? ""));
  const last = sent.at(-1)?.params.request;
  if (!last) return null;
  const init = { method: "POST", headers: last.headers, body: last.postData };
  return fr.evaluate(frame, `fetch(${JSON.stringify(last.url)}, ${JSON.stringify(init)}).then((r) => r.json()).catch(() => null)`);
}

// MW37: a folder of a machine whose server cannot be written is shown read-only with its why.
// The Explorer's sections share one column: with Studio, Roam and Bare open, a fifth machine's folder
// browser gets no height and its options cannot be pressed. The others are closed for this step and
// opened again after it.
const openSections = (but) => `[...document.querySelectorAll('button[aria-expanded="true"][aria-controls]')].filter((b) => !b.title.startsWith(${JSON.stringify(but)})).map((b) => b.title)`;
const sectionToggle = (title) => `document.querySelector('button[aria-controls][title=' + ${JSON.stringify(JSON.stringify(title))} + ']')`;
export async function toggleSections(p, titles) {
  for (const title of titles) await p.press(sectionToggle(title));
}

export async function stepsViewer(ctx) {
  const closed = (await ctx.p.evaluate(openSections("Viewer"))) ?? [];
  await toggleSections(ctx.p, closed);
  try { await viewerReadOnly(ctx); } finally { await toggleSections(ctx.p, closed); }
}

async function viewerReadOnly(ctx) {
  const { p, fr, fx, box, say } = ctx;
  await box.rested();
  const added = await addMachine(ctx, { label: "Viewer", port: fx.port, hosts: [fx.addresses.viewer] });
  if (!added.id) return say("browse-only-machine-added", false, `add ${JSON.stringify(added.problem ?? added.post?.status ?? null)}`);
  const ready = await until(() => p.evaluate(`Boolean(${p.byName("Open folder on Viewer")})`), Boolean, 30_000);
  const frame = ready ? await pickFolder(ctx, added.id, "Viewer") : null;
  if (!frame) return say("browse-only-folder-shown-read-only", false, `machine ready ${Boolean(ready)}, no folder frame`);
  const listed = await until(() => fr.evaluate(frame, rows), (l) => l?.some((row) => !row.endsWith("/")) && l.length > 1, 8000) ?? [];
  const file = listed.find((row, i) => i > 0 && !row.endsWith("/"));
  const wire = await until(() => rootsOf(fr, frame), (r) => r?.roots?.length, 5000);
  const root = wire?.roots?.[0];
  say("browse-only-folder-read-only-with-its-why", root?.allowEdits === false && root.why === "server-read-only", `roots ${JSON.stringify(wire?.roots?.map(({ allowEdits, why }) => ({ allowEdits, why })) ?? null)}`);
  const menu = file ? await menuUntil(ctx, frame, machineIframe(added.id), file, isHeld) : null;
  say("browse-only-folder-menu-holds-writes", isHeld(menu), `row ${JSON.stringify(file)}, menu ${menuText(menu)}, reason ${JSON.stringify(menu?.reason)}`);
  await p.shot("viewer-read-only");
}

export async function stepsHold(ctx) {
  if (!ctx.tree) return ctx.say("hold-steps", false, "no folder tree from step d");
  await holdAndLift(ctx, { frame: ctx.tree, iframe: ctx.treeIframe, row: RENAMED, prefix: "" });
}
