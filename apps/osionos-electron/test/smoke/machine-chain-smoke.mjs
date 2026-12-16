// The private-group chain rows (ADR 0116, ruling machine-chain-private-group a1-a4, b1-b2) on a REAL
// machine over ssh, driven over CDP on a packaged app the way a person does it: add the machine, show
// one prepared scratch folder, then "New file" in the folder and in each listed subfolder, reading
// whether the file landed or the shared-path sentence came back. The caller prepares the folders and
// their modes on the machine and removes them after; this script only presses what a person presses.
// usage: SMOKE_CDP_PORT=<port> node machine-chain-smoke.mjs <label> <user> <host> <ssh port> <home-relative
//   folder> <row>=<sub|.|file>:<lands|refused|private-no|private-yes|writable|reloads>... --box-yes CMD --box-no CMD [--box-ok CMD]
// private-no / private-yes (ADR 0116 B, rows a7/a8/b3): the create is refused, then the notice's
// "Make private…" is pressed and main's box answered Cancel or Make private; the caller reads the
// folder's mode on the machine afterwards. --box-ok answers main's "Cannot make … private" box.
// writable (ruling R261, asap #261): `file` is a read-only file of ours in the folder; its tab's Make
// writable… is pressed, main's box answered yes, then "w" typed at the end and saved. The caller reads
// the file's mode and bytes on the machine afterwards.
// reloads (asap #242): `file` is an HTML page of the folder; Open Live Preview shows it in the web tab, then
// its own tab saves "live242" at its end, and the web tab must reload by itself and show the word.
// Caveat: "lands" is read from the tree listing the new file within 12 s and "refused" from the
// explorer's notice sentence; a slow machine reads FAIL, never PASS. Rows run in the given order.
import { exec } from "node:child_process";
import { promisify } from "node:util";
import { CDP_HTTP, cdp, pageTarget } from "./smoke-cdp.mjs";
import { page, until } from "./machines-page.mjs";
import { FILES_PAGE, frames, machineIframe, option, button, paneIframe, treeRow } from "./machines-frames.mjs";
import { CANCEL, YES_SECOND } from "./machines-boxes.mjs";
import { addMachine } from "./machines-steps-add.mjs";
import { areaPoint, chooseItem, nameInput, openMenu } from "./machines-tree.mjs";
import { typeAtEnd } from "./machines-steps-write.mjs";

const argv = process.argv.slice(2);
const flag = (name) => { const at = argv.indexOf(name); return at < 0 ? null : argv.splice(at, 2)[1]; };
const yes = flag("--box-yes");
const no = flag("--box-no");
const ok = flag("--box-ok") ?? yes;
const [label, user, host, sshPort, folder, ...specs] = argv;
const SHARED = /can be changed by other accounts on that machine/;
const rows = `[...document.querySelectorAll("[role=treeitem]")].map((n) => n.getAttribute("aria-label"))`;
if (!yes || !no || !folder || !specs.length || specs.some((s) => !/^[\w-]+=[^:]+:(lands|refused|private-no|private-yes|writable|reloads)$/.test(s))) {
  console.error("usage: node machine-chain-smoke.mjs <label> <user> <host> <port> <folder> <row>=<sub|.|file>:<lands|refused|private-no|private-yes|writable|reloads>... --box-yes CMD --box-no CMD [--box-ok CMD]");
  process.exit(2);
}

const verdicts = [];
const say = (name, pass, detail) => verdicts.push(`${pass ? "PASS" : "FAIL"} ${name} — ${detail}`);
const info = (name, detail) => verdicts.push(`INFO ${name} — ${detail}`);
const run = promisify(exec);
// Main's boxes are answered by the caller's commands: the keys the machines steps ask for map to yes or no.
// rested() waits out main's cap of 3 boxes per 10 s (native/hostFsLimits.mjs): the add's two boxes and the
// show box used it up, so Make private… right after read "Another question is still open" (0.6.88, 2026-12-16).
let lastBox = 0;
const box = {
  settle() {},
  async pace() {},
  async rested() { while (Date.now() - lastBox < 10_500) await new Promise((resolve) => setTimeout(resolve, 200)); },
  quiet: () => true,
  async answer(keys) {
    const command = keys === YES_SECOND ? yes : keys === CANCEL ? no : keys === "ok" ? ok : null;
    if (!command) return { answered: false };
    try { await run(command, { timeout: 15_000 }); return { answered: true }; } catch { return { answered: false }; } finally { lastBox = Date.now(); }
  },
};

// The folder browser of the machine's frame: a double press enters each folder of the path, then
// "Open this folder" and main's show box.
async function showFolder(ctx, id) {
  const { p, fr } = ctx;
  const iframe = machineIframe(id);
  await p.press(p.byName(`Open folder on ${label}`));
  const frame = await fr.find((u) => u.endsWith(`?machine=${id}`), `Boolean(document.querySelector('[role="dialog"][aria-label="Open folder"]'))`, 10_000);
  if (!frame) return { problem: "no Open folder dialog in the machine's frame" };
  // The browser reopens where it was last: Home first, then enter every segment; inside a folder the
  // primary button opens the folder it is in ("Open this folder"), not the highlighted entry.
  if (!(await until(() => fr.evaluate(frame, `Boolean(${button("Home folder")})`), Boolean, 5000))) return { problem: "no Home folder button" };
  await fr.press(frame, iframe, button("Home folder"));
  for (const segment of folder.split("/")) {
    if (!(await until(() => fr.evaluate(frame, `Boolean(${option(segment)})`), Boolean, 10_000))) return { problem: `no entry ${segment}` };
    await fr.press(frame, iframe, option(segment), 2);
    const here = `[...document.querySelectorAll('nav[aria-label="Location"] button')].at(-1)?.textContent.trim()`;
    if (!(await until(() => fr.evaluate(frame, here), (crumb) => crumb === segment, 10_000))) return { problem: `did not enter ${segment}` };
  }
  if (!(await until(() => fr.evaluate(frame, `Boolean(${button("Open this folder")})`), Boolean, 5000))) return { problem: "no Open this folder button" };
  await fr.press(frame, iframe, button("Open this folder"));
  info("show-box", JSON.stringify(await box.answer(YES_SECOND)));
  return (await until(() => fr.evaluate(frame, rows), (listed) => listed?.length > 0, 12_000)) ? { frame } : { problem: "the tree listed nothing after the show box" };
}

async function createIn(ctx, tree, iframe, sub, name) {
  const { fr } = ctx;
  const spot = sub === "." ? await areaPoint(ctx, tree, iframe) : null;
  const opened = await openMenu(ctx, tree, iframe, sub === "." ? null : `${treeRow(sub)}?.querySelector("div")`, spot);
  if (!opened) return "no menu";
  await chooseItem(ctx, tree, iframe, "New file");
  if (!(await nameInput(ctx, tree, "New file name", name))) return "no name input";
  const seen = await until(async () => {
    const [listed, body] = await Promise.all([fr.evaluate(tree, rows), fr.evaluate(tree, "document.body.innerText")]);
    if (listed?.includes(name)) return "lands";
    return SHARED.test(body ?? "") ? "refused" : null;
  }, Boolean, 12_000);
  return seen ?? "neither within 12 s";
}

// After a refused create: "Make private…" in the notice, main's box answered, then what the tree shows.
async function makePrivateIn(ctx, tree, iframe, name, accept) {
  const { fr } = ctx;
  if (!(await until(() => fr.evaluate(tree, `Boolean(${button("Make private…")})`), Boolean, 5000))) return "no Make private… button";
  await box.rested();
  await fr.press(tree, iframe, button("Make private…"));
  const asked = await box.answer(accept ? YES_SECOND : CANCEL);
  // A repair main cannot do opens its OK box instead of the question.
  if (!asked.answered && accept) info("cannot-repair-box", JSON.stringify(await box.answer("ok")));
  const seen = await until(async () => {
    const [listed, body] = await Promise.all([fr.evaluate(tree, rows), fr.evaluate(tree, "document.body.innerText")]);
    if (listed?.includes(name)) return "private";
    return accept ? null : SHARED.test(body ?? "") ? "kept" : null;
  }, Boolean, accept ? 15_000 : 4000);
  if (seen) return seen;
  const notice = await fr.evaluate(tree, `[...document.querySelectorAll('[role="alert"], [role="status"]')].map((n) => n.innerText.trim()).filter(Boolean).join(" | ").slice(0, 200)`);
  return `not landed: ${notice || "no notice"}`;
}

// R261: the file's tab offers Make writable…; once main's box is answered yes the offer goes and a typed
// save is sent. "writable" means no alert in the tab within 3 s of the save, not that the bytes landed.
async function makeWritableIn(ctx, tree, iframe, name) {
  const { p, fr } = ctx;
  const before = new Set((await fr.live()).map((f) => f.id));
  await fr.press(tree, iframe, `${treeRow(name)}?.querySelector("div")`);
  const offer = button("Make writable…");
  const pane = await fr.find((u, f) => u.startsWith(`${FILES_PAGE}?machine=`) && !before.has(f.id), `Boolean(${offer})`, 15_000);
  if (!pane) return "no Make writable… in the file's tab";
  await box.rested();
  await fr.press(pane, paneIframe, offer);
  const asked = await box.answer(YES_SECOND);
  const lifted = await until(() => fr.evaluate(pane, `!${offer}`), Boolean, 8000);
  if (!asked.answered || !lifted) return `box ${asked.answered ? "answered" : "not answered"}, offer ${lifted ? "gone" : "still shown"}`;
  await typeAtEnd({ ...ctx, filePane: pane }, "w");
  await p.key("s", "KeyS", 2);
  const alert = await until(() => fr.evaluate(pane, `document.querySelector("[role=alert]")?.innerText ?? ""`), Boolean, 3000);
  return alert ? `alert ${JSON.stringify(alert.slice(0, 160))}` : "writable";
}

// asap #242: the web tab's mark is set once it loaded; a reload by itself clears it. Caveat: 15 s for
// the save and the reload over the link; a slower machine reads FAIL, never a pass.
async function livePreviewIn(ctx, tree, iframe, name) {
  const { p, fr } = ctx;
  const row = `${treeRow(name)}?.querySelector("div")`;
  if (!(await openMenu(ctx, tree, iframe, row))) return "no menu";
  await chooseItem(ctx, tree, iframe, "Open Live Preview");
  const web = await until(async () => (await (await fetch(`${CDP_HTTP}/json`)).json()).find((t) => t.url.startsWith("asap-preview://") && t.url.endsWith(`/${name}`)), Boolean, 15_000);
  if (!web) return "no live preview tab";
  const view = cdp(web.webSocketDebuggerUrl);
  await view.ready;
  const inView = async (expression) => (await view.send("Runtime.evaluate", { expression, returnByValue: true })).result?.result?.value;
  try {
    if (!(await until(() => inView(`document.readyState === "complete" && (window.__mark242 = 1) === 1`), Boolean, 10_000))) return "the preview never loaded";
    const before = new Set((await fr.live()).map((f) => f.id));
    await fr.press(tree, iframe, row);
    const pane = await fr.find((u, f) => u.startsWith(`${FILES_PAGE}?machine=`) && !before.has(f.id), `Boolean(document.querySelector(".monaco-editor .view-lines"))`, 20_000);
    if (!pane) return "no tab for the page";
    await typeAtEnd({ ...ctx, filePane: pane }, "live242");
    const sent = Date.now();
    await p.key("s", "KeyS", 2);
    // HL9 asks for the new bytes within 1 s of the save; the poll is every 250 ms, so the ms is an upper bound.
    if (await until(() => inView(`!window.__mark242 && document.body.innerText.includes("live242")`), Boolean, 15_000)) {
      ctx.info(`${name} reload-ms`, String(Date.now() - sent));
      return "reloads";
    }
    return `no reload: ${JSON.stringify(await inView("({ mark: window.__mark242 ?? null, text: document.body.innerText.slice(0, 80) })").catch(() => null))}`;
  } finally {
    view.close();
  }
}

const ACTS = { writable: makeWritableIn, reloads: livePreviewIn };
const c = cdp((await pageTarget()).webSocketDebuggerUrl);
await c.ready;
for (const domain of ["Runtime", "Log", "Network", "Page"]) await c.send(`${domain}.enable`);
const p = page(c, process.env.SMOKE_SHOTS || "/tmp");
const fr = frames(p);
const ctx = { p, c, fr, box, say, info };
try {
  // A machine already added under this label is reused: its host key is pinned, so a second add is refused.
  const known = (await p.api("GET", "/api/systems"))?.body?.systems?.find((s) => s.label === label)?.id;
  const added = known ? { id: known } : await addMachine(ctx, { label, user, port: Number(sshPort), hosts: [host] });
  say("machine-added", Boolean(added.id), added.id ? `id ${added.id}${known ? " (already added)" : ""}` : JSON.stringify(added).slice(0, 300));
  const shown = added.id ? await showFolder(ctx, added.id) : { problem: "no machine" };
  const tree = shown.frame ?? null;
  say("folder-shown", Boolean(tree), tree ? `~/${folder}` : shown.problem);
  for (const spec of tree ? specs : []) {
    const [, row, sub, want] = /^([\w-]+)=([^:]+):([\w-]+)$/.exec(spec);
    const name = `chain-${row}.txt`;
    const created = ACTS[want] ? await ACTS[want](ctx, tree, machineIframe(added.id), sub) : await createIn(ctx, tree, machineIframe(added.id), sub, name);
    const repairs = want.startsWith("private-");
    const got = repairs && created === "refused" ? await makePrivateIn(ctx, tree, machineIframe(added.id), name, want === "private-yes") : created;
    const expected = { "private-no": "kept", "private-yes": "private" }[want] ?? want;
    say(row, got === expected, `${sub === "." ? "the folder itself" : sub}: want ${expected}, got ${got}`);
    // A file that landed opens in a tab, and that tab takes focus from the next row's name input.
    // Caveat: a fixed 1.5 s; a tab slower to open than that still eats the next input (reads FAIL).
    if (got === "lands" || got === "private" || got === "writable") await new Promise((resolve) => setTimeout(resolve, 1500));
    // A notice left by a refused or kept row stays over the tree and the next row's menu does not open.
    const dismiss = button("Dismiss message");
    if (await fr.evaluate(tree, `Boolean(${dismiss})`)) await fr.press(tree, machineIframe(added.id), dismiss);
  }
} catch (error) {
  say("driver", false, `threw: ${String(error?.stack ?? error).split("\n").slice(0, 2).join(" ")}`);
} finally {
  fr.close();
  c.close();
}
console.log(verdicts.join("\n"));
process.exit(verdicts.some((line) => line.startsWith("FAIL")) ? 1 : 0);
