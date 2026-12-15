// The machines smoke after the arm gate's retirement (ruling 2026-12-15, DRAFT-files-frames-
// without-arm-gate): a machine file tab takes typing with no press in it, under a cover (the
// pane's iframe at opacity 0, which IntersectionObserver v2 reports as hidden) and after a blur
// (focus stolen by a page input and handed back), and each edit saves on R's disk.
// Caveat: every disk read is a bounded poll of 8 s; a slower link reads FAIL, never a pass. The
// cover waits 1.5 s so a visibility report (at most every 100 ms) has certainly landed; a host
// slower to focus the opened tab reads FAIL on the first row (noisy, safe).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sleep } from "./smoke-cdp.mjs";
import { until } from "./machines-page.mjs";
import { FILES_PAGE, paneIframe, treeRow } from "./machines-frames.mjs";
import { UNICODE_NAME } from "./machines-fixture.mjs";

const BODY = "unicode\n";
const VIEW_LINES = `document.querySelector(".monaco-editor .view-lines")`;
const bytes = (ctx) => { try { return readFileSync(join(ctx.fx.root, UNICODE_NAME), "utf8"); } catch { return null; } };

// The unicode file opened as a tab from the tree: the press opens the row, it arms nothing.
async function openTab(ctx) {
  const { fr, tree, treeIframe } = ctx;
  const before = new Set((await fr.live()).map((f) => f.id));
  await fr.press(tree, treeIframe, `${treeRow(UNICODE_NAME)}?.querySelector("div")`);
  const pane = await fr.find((u, f) => u.startsWith(`${FILES_PAGE}?machine=`) && !before.has(f.id), `Boolean(${VIEW_LINES})`, 15_000);
  if (!pane) return null;
  const shown = await until(() => fr.evaluate(pane, `${VIEW_LINES}?.innerText ?? ""`), (t) => t?.includes("unicode"), 8000);
  return shown?.includes("unicode") ? pane : null;
}

// One row's gesture: to the end of the text, type `letter`, save; R's disk must hold `want`.
// No press in the pane: the keys go wherever the app left focus, which is the point of the rows.
async function typeAndSave(ctx, letter, want) {
  const { p, c } = ctx;
  await p.key("End", "End", 2);
  await c.send("Input.insertText", { text: letter });
  await p.key("s", "KeyS", 2);
  return until(() => Promise.resolve(bytes(ctx)), (b) => b === want, 8000);
}

async function noPress(ctx) {
  const got = await typeAndSave(ctx, "a", `${BODY}a`);
  ctx.say("machine-file-typing-lands-with-no-press", got === `${BODY}a`, `R's bytes ${JSON.stringify(got)}`);
}

const setOpacity = (ctx, value) => ctx.p.evaluate(`(() => { const f = ${paneIframe}; if (f) f.style.opacity = ${JSON.stringify(value)}; return Boolean(f); })()`);

async function underCover(ctx) {
  const covered = await setOpacity(ctx, "0");
  if (!covered) return ctx.say("machine-file-typing-lands-under-a-cover", false, "the pane's iframe was not found in the page");
  await sleep(1500);
  try {
    const got = await typeAndSave(ctx, "b", `${BODY}ab`);
    ctx.say("machine-file-typing-lands-under-a-cover", got === `${BODY}ab`, `iframe at opacity 0, R's bytes ${JSON.stringify(got)}`);
  } finally {
    await setOpacity(ctx, "");
  }
}

// A page input steals focus (the frame blurs), then the iframe is focused back with no press in
// the pane: the keys must still land in the editor, as after an Alt+Tab away and back.
async function afterBlur(ctx, pane) {
  const { p, fr } = ctx;
  await p.evaluate(`(() => { const input = document.createElement("input"); input.id = "arm-blur-input"; document.body.append(input); input.focus(); })()`);
  const blurred = await until(() => fr.evaluate(pane, "!document.hasFocus()"), Boolean, 4000);
  await p.evaluate(`(() => { const f = ${paneIframe}; if (f) f.focus(); document.getElementById("arm-blur-input")?.remove(); })()`);
  const back = await until(() => fr.evaluate(pane, "document.hasFocus()"), Boolean, 4000);
  const got = blurred && back ? await typeAndSave(ctx, "c", `${BODY}abc`) : null;
  ctx.say("machine-file-typing-lands-after-a-blur", got === `${BODY}abc`, `blurred ${Boolean(blurred)}, focus back ${Boolean(back)}, R's bytes ${JSON.stringify(got)}`);
}

export async function stepsArm(ctx) {
  if (!ctx.tree) return;
  const pane = await openTab(ctx);
  if (!pane) return ctx.say("machine-file-opens-for-typing", false, `no pane showing ${UNICODE_NAME}`);
  await noPress(ctx);
  await underCover(ctx);
  await afterBlur(ctx, pane);
}
