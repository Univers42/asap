// Steps d–f of the machines smoke: a folder of machine R shown in the Explorer through the files
// frame's own folder browser and main's third box, one of its files opened as a tab, and a file
// created on R's disk showing up in the tree.
// Caveat: every wait is a bounded poll (until(), 250 ms steps). The tree's live update is read
// within 12 s: the frame re-lists on the desktop's watch of a remote folder, and a host slower
// than that reads FAIL, never a pass. Read-only is judged by R's file on disk after typing and
// Ctrl+S, plus the text the pane shows; a pane that took the keys but saved nowhere also passes
// the disk check, so the pane text is reported beside it.
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./machines-page.mjs";
import { FILES_PAGE, button, machineIframe, option, paneIframe, tabTitles, treeRow } from "./machines-frames.mjs";
import { YES_SECOND } from "./machines-boxes.mjs";
import { FOLDER, TEXT_BODY, TEXT_NAME, UNICODE_NAME } from "./machines-fixture.mjs";

const PICKER = `document.querySelector('[role="dialog"][aria-label="Open folder"]')`;
const FILE_MESSAGES = /This file is gone|This file could not be read|Open this file from the Explorer/;
const rows = `[...document.querySelectorAll("[role=treeitem]")].map((n) => n.getAttribute("aria-label") + (n.hasAttribute("aria-expanded") ? "/" : ""))`;
const flat = (text) => (text ?? "").replace(/\u00a0/g, " ").trim();

// d. The folder browser of the machine's frame: browse, pick, accept the third box.
async function pickFolder(ctx) {
  const { p, fr, box, say, info, studio } = ctx;
  const url = `${FILES_PAGE}?machine=${studio}`;
  const iframe = machineIframe(studio);
  const pressed = await p.press(p.byName("Open folder on Studio"));
  const frame = await fr.find((u) => u === url, `Boolean(${PICKER})`, 10_000);
  const bodyNow = frame ? null : (await fr.find((u) => u === url, "true", 1000).then((f) => f && fr.evaluate(f, "document.body.innerText")));
  say("machine-frame-served-with-its-id", Boolean(frame), frame ? `${url} answers with the folder browser` : `pressed ${pressed}, frame ${bodyNow === null ? "absent" : JSON.stringify(flat(bodyNow))}`);
  if (!frame) return null;
  const listed = await until(() => fr.evaluate(frame, `[...document.querySelectorAll("[role=option]")].map((n) => n.textContent.trim())`), (l) => l?.includes(FOLDER), 10_000);
  say("folder-browser-lists-the-home", listed?.includes(FOLDER), `options ${JSON.stringify(listed)}`);
  // MS22: a machine's main refuses hidden folders, so its browser must not offer the toggle. One that
  // does is ticked once to show what a person then gets, and unticked again.
  const hidden = `document.querySelector('input[name="show-hidden-folders"]')`;
  const offered = await fr.evaluate(frame, `Boolean(${hidden})`);
  let after = null;
  if (offered) {
    await fr.press(frame, iframe, hidden);
    after = await until(() => fr.evaluate(frame, `document.querySelector('[role=listbox] [role=alert]')?.innerText ?? null`), Boolean, 5000);
    await fr.press(frame, iframe, hidden);
    await until(() => fr.evaluate(frame, `Boolean(${option(FOLDER)})`), Boolean, 5000);
  }
  say("no-hidden-folders-toggle-for-a-machine", !offered, offered ? `the toggle is offered; ticking it shows ${JSON.stringify(after)}` : "the browser offers no hidden-folders toggle for a machine");
  await fr.press(frame, iframe, option(FOLDER), 2);
  const inside = await until(() => fr.evaluate(frame, `Boolean(${button("Open this folder")})`), Boolean, 5000);
  box.settle();
  await fr.press(frame, iframe, button("Open this folder"));
  const third = await box.answer(YES_SECOND);
  info("third-box", `entered ${FOLDER}: ${inside}, box ${JSON.stringify(third)}`);
  return frame;
}

// The tree of the folder: its root row is pressed open once when the frame shows it closed.
async function treeOf(ctx, frame) {
  const { fr, info, studio } = ctx;
  let listed = await until(() => fr.evaluate(frame, rows), (l) => l?.includes(TEXT_NAME), 8000);
  if (!listed?.includes(TEXT_NAME)) {
    info("tree-root-row", `closed at first: ${JSON.stringify(listed)}; pressing it open`);
    await fr.press(frame, machineIframe(studio), `document.querySelector('[role=treeitem][aria-expanded="false"] > div')`);
    listed = await until(() => fr.evaluate(frame, rows), (l) => l?.includes(TEXT_NAME), 8000);
  }
  return listed ?? [];
}

async function checkTree(ctx, frame) {
  const { p, fr, say, info, studio } = ctx;
  const listed = await treeOf(ctx, frame);
  say("tree-lists-the-fixture", [TEXT_NAME, "deep/"].every((name) => listed.includes(name)), `rows ${JSON.stringify(listed)}`);
  say("tree-shows-the-unicode-name", listed.includes(UNICODE_NAME), `looked for ${JSON.stringify(UNICODE_NAME)}`);
  const escape = listed.find((row) => row.startsWith("escape"));
  let after = listed;
  if (escape) {
    await fr.press(frame, machineIframe(studio), `${treeRow("escape")}?.querySelector("div")`);
    after = await until(() => fr.evaluate(frame, rows), (l) => l?.includes("secret.txt"), 3000) ?? [];
  }
  say("outside-symlink-not-followed", !after.includes("secret.txt"), escape ? `"escape" listed as ${JSON.stringify(escape)}; after pressing it rows ${JSON.stringify(after)}` : "the link out of the folder is not listed");
  if (escape) info("outside-symlink-press", `opens tab(s) ${JSON.stringify(await until(() => p.evaluate(tabTitles), (t) => t?.includes("escape"), 3000))}; its pane's text is not read`);
  await p.shot("folder");
}

// e. The text file as a tab, read-only.
async function openFile(ctx, frame) {
  const { p, fr, fx, say, info, studio } = ctx;
  // The frames open before the press, the escape tab's pane among them, are not this file's.
  const before = new Set((await fr.live()).map((f) => f.id));
  await fr.press(frame, machineIframe(studio), `${treeRow(TEXT_NAME)}?.querySelector("div")`);
  const probe = `Boolean(document.querySelector(".monaco-editor .view-lines") || ${FILE_MESSAGES}.test(document.body.innerText))`;
  const pane = await fr.find((u, f) => u.startsWith(FILES_PAGE) && !u.includes("?machine=") && !before.has(f.id), probe, 15_000);
  ctx.filePane = pane;
  const read = () => fr.evaluate(pane, `[document.querySelector(".monaco-editor .view-lines")?.innerText ?? null, document.body.innerText]`);
  const shown = pane ? await until(read, (s) => s && (flat(s[0]) === flat(TEXT_BODY) || FILE_MESSAGES.test(s[1])), 10_000) : null;
  const tab = await p.evaluate(tabTitles);
  say("file-opens-as-a-tab-with-its-text", flat(shown?.[0]) === flat(TEXT_BODY), pane ? `tabs ${JSON.stringify(tab)}, editor ${JSON.stringify(flat(shown?.[0]))}, pane ${JSON.stringify(flat(shown?.[1]).slice(0, 200))}` : `no file pane; tabs ${JSON.stringify(tab)}`);
  if (!pane || shown?.[0] === null) { await p.shot("file"); return; }
  await checkReadOnly(ctx, pane, read);
  await p.shot("file");
}

// A read-only folder lets the person type but never writes R's disk (FileView's design); the
// notice's "Allow edits…" is answered ReadOnly by main for a machine, so no box may open and the
// notice must settle without the button.
// Caveat: "no box" is a 10 s poll for a new window; a box drawn later than that is missed.
async function checkReadOnly(ctx, pane, read) {
  const { p, fr, fx, box, say, info } = ctx;
  await fr.press(pane, paneIframe, `document.querySelector(".monaco-editor .view-lines")`);
  await p.send("Input.insertText", { text: "X" });
  await p.key("s", "KeyS", 2);
  const noticed = await until(read, (s) => s && /read-only/.test(s[1]), 3000);
  const disk = () => readFileSync(join(fx.root, TEXT_NAME), "utf8");
  say("file-tab-is-read-only", disk() === TEXT_BODY && /Read-only folder/.test(noticed?.[1] ?? ""), `on R's disk ${JSON.stringify(disk())} after typing X + Ctrl+S; pane ${JSON.stringify(flat(noticed?.[1]).slice(0, 200))}`);
  box.settle();
  const pressed = await fr.press(pane, paneIframe, button("Allow edits…"));
  const opened = pressed && await box.open();
  const settled = await until(read, (s) => s && !/Allow edits/.test(s[1]), 5000);
  say("allow-edits-is-refused-without-a-box", pressed && !opened && Boolean(settled) && disk() === TEXT_BODY, pressed ? `box ${opened ? "opened" : "none"}; pane ${JSON.stringify(flat((settled ?? await read())?.[1]).slice(0, 200))}` : "no Allow edits… button to press");
  info("file-tab-editor-after-typing", JSON.stringify(flat(settled?.[0])));
}

// f. A file created on R's own disk.
async function liveFile(ctx, frame) {
  const { fr, fx, say } = ctx;
  const name = "fresh-from-R.txt";
  const started = Date.now();
  writeFileSync(join(fx.root, name), "made on the machine\n");
  // Caveat: 12 s is the brief's bound for a remote change; a slower host or watch reads FAIL.
  const listed = await until(() => fr.evaluate(frame, rows), (l) => l?.includes(name), 12_000);
  say("file-made-on-the-machine-appears", listed?.includes(name), listed?.includes(name) ? `listed after ${Date.now() - started} ms` : `not listed within 12 s: ${JSON.stringify(listed)}`);
}

export async function stepsFolder(ctx) {
  if (!ctx.studio) return ctx.say("folder-steps", false, "no ready machine from step c");
  const frame = await pickFolder(ctx);
  if (!frame) return;
  await checkTree(ctx, frame);
  await openFile(ctx, frame);
  await liveFile(ctx, frame);
}
