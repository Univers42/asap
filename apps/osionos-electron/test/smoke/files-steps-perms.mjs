// An editable grant cannot override the OS. A blocked edit leaves the bytes alone, and the
// same open tab saves once chmod permits it.
// Caveat: the fixed 3 s wait assumes a 1.2 s autosave. A slower save can escape detection,
// and slow watches can miss the 6 s deadline. Another user's file needs a second account
// and is covered by unit tests.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sleep } from "./smoke-cdp.mjs";
import { until } from "./machines-page.mjs";
import { button, FILES_PAGE, tabTitles, treeRow } from "./machines-frames.mjs";
import { drawRow } from "./machines-tree.mjs";
import { markOwnerWith, ownerIframe } from "./disk-cdp.mjs";
import { DISK, DISK_ROOT } from "./files-disk-fixture.mjs";
import { IFRAME } from "./files-steps-disk.mjs";

const SHOWN = "os-read-only-file-shown";
const UNCHANGED = "os-read-only-file-unchanged";
const FOLDER = "os-read-only-folder-file";
const IMMUTABLE = "os-immutable-file";
const LIFTED = "os-chmod-lifts-read-only";
const editor = `document.querySelector(".monaco-editor .view-lines")`;
const status = `(${editor} ? {
  locked: document.body.innerText.includes("Read-only file"),
  allow: Boolean(${button("Allow edits…")})
} : null)`;
const rowOf = (name) => `${treeRow(name)}?.querySelector("div")`;
const hashes = (before, after) => `sha256 before ${before}, after ${after}`;

function digest(file) {
  try { return createHash("sha256").update(readFileSync(file)).digest("hex"); }
  catch { return null; }
}

async function openFile({ fr, tree }, name) {
  if (!tree) return null;
  const before = new Set((await fr.live()).map((f) => f.id));
  if (!(await drawRow(fr, tree, rowOf(name))) || !await fr.press(tree, IFRAME, rowOf(name))) return null;
  const local = (u, f) => u.startsWith(FILES_PAGE) && !u.includes("?machine=") && !before.has(f.id);
  // A file in a folder is titled by its path (os-locked-dir/inside.txt), a top-level one by its name.
  const titled = `[...document.querySelectorAll("span[title]")].some((n) => n.title === ${JSON.stringify(name)} || n.title.endsWith(${JSON.stringify(`/${name}`)}))`;
  return fr.find(local, `Boolean(${editor} && ${titled})`, 15_000);
}

async function type({ fr, p, c }, pane, text) {
  if (!pane) return false;
  await markOwnerWith((method, params) => c.send(method, params).then((msg) => { if (msg.error) throw new Error(`${method}: ${msg.error.message}`); return msg.result; }), pane.id, "perms-pane");
  if (!await fr.press(pane, ownerIframe("perms-pane"), editor)) return false;
  if (text === "y") await p.key("End");
  await c.send("Input.insertText", { text });
  return true;
}

async function checkLocked(ctx, name, file, row) {
  const { fr, say } = ctx;
  const before = digest(file);
  const pane = await openFile(ctx, name);
  const initial = pane && await until(() => fr.evaluate(pane, status), (s) => s?.locked, 6000);
  const opened = digest(file);
  const shown = Boolean(initial?.locked && initial.allow === false && before && before === opened);
  const first = `Read-only file ${initial?.locked}, Allow edits… ${initial?.allow}`;
  if (!row) say(SHOWN, shown, `${first}, ${hashes(before, opened)}`);

  const typed = await type(ctx, pane, "x");
  await sleep(3000);
  const last = pane && await fr.evaluate(pane, status).catch(() => null);
  const after = digest(file);
  const kept = shown && typed && last?.locked === true && last.allow === false && opened === after;
  const detail = `sent x ${typed}, still Read-only file ${last?.locked}, Allow edits… ${last?.allow}`;
  say(row ?? UNCHANGED, kept, `${row ? first + ", " : ""}${detail}, ${hashes(row ? before : opened, after)}`);
  return { pane, kept };
}

async function lift(ctx) {
  const file = join(DISK_ROOT, DISK.osLocked);
  const { pane, kept } = await checkLocked(ctx, DISK.osLocked, file);
  const before = digest(file);
  chmodSync(file, 0o644);
  const state = pane && await until(() => ctx.fr.evaluate(pane, status), (s) => s?.locked === false, 6000);
  const typed = state?.locked === false && await type(ctx, pane, "y");
  const saved = typed && await until(async () => readFileSync(file, "utf8").endsWith("y"), Boolean, 5000);
  const after = digest(file);
  ctx.say(LIFTED, Boolean(kept && saved && before && after && before !== after),
    `Read-only file ${state?.locked}, sent y ${typed}, ends with y ${saved}, ${hashes(before, after)}`);
}

// The following Problems checks measure memory against a baseline without these editors.
async function closeTabs({ p }) {
  for (const name of ["inside.txt", DISK.osImmutable, DISK.osLocked]) {
    const title = (await p.evaluate(tabTitles))?.find((t) => t === name || t.endsWith("/" + name));
    if (title) await p.press(`document.querySelector(${JSON.stringify(`button[aria-label="Close ${title}"]`)})`);
  }
}

export async function stepsPerms(ctx) {
  if (process.platform === "win32") {
    for (const row of [SHOWN, UNCHANGED, FOLDER, IMMUTABLE, LIFTED]) ctx.say(row, null, "POSIX permissions");
    return;
  }
  const dir = join(DISK_ROOT, DISK.osLockedDir);
  const immutable = join(DISK_ROOT, DISK.osImmutable);
  try {
    // The folder lists its files after a round trip to main. It may already be open (no press), or a
    // press may land before the row is live (press again): open it until its file is listed.
    const listed = `Boolean(${treeRow("inside.txt")})`;
    // Earlier steps leave Local scrolled down, and its tree draws only the rows in view: the folder's
    // row is not in the page until Local is back at its top.
    const top = `(() => { const a = (${treeRow(DISK.osLocked)})?.closest("[data-workspace-explorer-scroll]"); if (a) a.scrollTop = 0; return Boolean(${treeRow(DISK.osLockedDir)}); })()`;
    if (ctx.tree) await until(() => ctx.fr.evaluate(ctx.tree, top), Boolean, 4000);
    for (let tries = 0; ctx.tree && tries < 2 && !await ctx.fr.evaluate(ctx.tree, listed); tries++) {
      await drawRow(ctx.fr, ctx.tree, rowOf(DISK.osLockedDir));
      await ctx.fr.press(ctx.tree, IFRAME, rowOf(DISK.osLockedDir));
      await until(() => ctx.fr.evaluate(ctx.tree, listed), Boolean, 4000);
    }
    if (ctx.tree && !await ctx.fr.evaluate(ctx.tree, listed)) {
      const rows = await ctx.fr.evaluate(ctx.tree, `[...document.querySelectorAll("[role=treeitem]")].map((n) => n.getAttribute("aria-label") + (n.getAttribute("aria-expanded") === "true" ? "/open" : ""))`);
      ctx.say(FOLDER, false, `inside.txt never listed under ${DISK.osLockedDir}: rows ${JSON.stringify(rows)}`);
    } else await checkLocked(ctx, "inside.txt", join(dir, "inside.txt"), FOLDER);
    if (process.platform === "darwin") await checkLocked(ctx, DISK.osImmutable, immutable, IMMUTABLE);
    else ctx.say(IMMUTABLE, null, "macOS only");
    await lift(ctx);
    await closeTabs(ctx);
  } finally {
    try { chmodSync(dir, 0o755); }
    finally { if (process.platform === "darwin") execFileSync("chflags", ["nouchg", immutable]); }
  }
}
