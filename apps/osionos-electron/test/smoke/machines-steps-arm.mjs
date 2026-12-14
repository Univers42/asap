// The arm gate of the machines smoke (LF61 i, MW2): with the tree's frame drawn at opacity 0 (a
// page covering it with an invisible copy), a right-click, F2 and Delete in it must send nothing:
// Rename and Delete held with the "click in the Explorer first" reason, no box from main, and R's
// disk as it was. Opacity is set back afterwards and the frame pressed again.
// Caveat: the frame learns it is hidden from IntersectionObserver v2, which reports at most every
// 100 ms; the steps wait 1.5 s after the change. A slower host can still be armed and reads FAIL
// (noisy, safe). "Nothing changed" is judged on R's top-level listing and one file's bytes.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sleep } from "./smoke-cdp.mjs";
import { until } from "./machines-page.mjs";
import { CANCEL } from "./machines-boxes.mjs";
import { UNICODE_NAME } from "./machines-fixture.mjs";
import { ANCHOR } from "./machines-steps-write.mjs";
import { closeMenu, focusRow, itemOf, nameInput, openMenu } from "./machines-tree.mjs";
import { treeRow } from "./machines-frames.mjs";

const UNARMED = "Click in the Explorer first: Rename and Delete wait for a click inside it.";
const ARMLESS = "armless.txt";

const snapshot = (ctx) => JSON.stringify([readdirSync(ctx.fx.root).sort(), readFileSync(join(ctx.fx.root, UNICODE_NAME), "utf8")]);
const setOpacity = (ctx, value) => ctx.p.evaluate(`(() => { const f = ${ctx.treeIframe}; if (f) f.style.opacity = ${JSON.stringify(value)}; return Boolean(f); })()`);

async function rightClick(ctx) {
  const { say, tree, treeIframe } = ctx;
  const opened = await openMenu(ctx, tree, treeIframe, `${treeRow(UNICODE_NAME)}?.querySelector("div")`);
  const menu = opened?.menu;
  const held = !menu || (["Rename", "Delete"].every((label) => itemOf(menu, label)?.disabled) && menu.reason === UNARMED);
  say("hidden-frame-right-click-holds-writes", held, menu ? `items ${JSON.stringify(menu.items)}, reason ${JSON.stringify(menu.reason)}` : "no menu opened");
  await closeMenu(ctx, tree);
}

// F2 and Delete on the focused row. focusRow's press lands in a frame that cannot arm.
async function keys(ctx, before) {
  const { p, box, say, info, tree, treeIframe } = ctx;
  await box.pace();
  const focused = await focusRow(ctx, tree, treeIframe, UNICODE_NAME, ANCHOR);
  await p.key("F2");
  const typed = await nameInput(ctx, tree, `Rename ${UNICODE_NAME}`, ARMLESS);
  await sleep(1500);
  const body = await ctx.fr.evaluate(tree, "document.body.innerText").catch(() => "");
  if (/Click in the Explorer first/.test(body)) info("hidden-frame-held-text", "the frame says Rename and Delete wait for a click");
  say("hidden-frame-f2-sends-nothing", snapshot(ctx) === before, `focused ${focused}, rename input ${typed ? "shown and submitted" : "not shown"}, R ${snapshot(ctx) === before ? "unchanged" : "changed"}`);
  if (typed === false) await p.key("Escape");
  await focusRow(ctx, tree, treeIframe, UNICODE_NAME, ANCHOR);
  box.settle();
  await p.key("Delete");
  const opened = await box.open();
  if (opened) await box.answer(CANCEL);
  await sleep(1000);
  say("hidden-frame-delete-sends-nothing", !opened && snapshot(ctx) === before, `box ${opened ? "opened" : "none"}, R ${snapshot(ctx) === before ? "unchanged" : "changed"}`);
}

export async function stepsArm(ctx) {
  if (!ctx.tree) return;
  const before = snapshot(ctx);
  const hidden = await setOpacity(ctx, "0");
  if (!hidden) return ctx.say("hidden-frame-steps", false, "the tree's iframe was not found in the page");
  await sleep(1500);
  try {
    await rightClick(ctx);
    await keys(ctx, before);
  } finally {
    await setOpacity(ctx, "");
    await sleep(800);
    await until(() => ctx.fr.press(ctx.tree, ctx.treeIframe, `${treeRow(ANCHOR)}?.querySelector("div")`), Boolean, 3000);
  }
}
