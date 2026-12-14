// "This computer"'s host items in the files smoke (groot ADR 0109, ruling workbench WB3 WB5 WB6
// WB11): a file row's right-click menu offers them; Copy Path puts the file's absolute path on the
// clipboard; Open in Integrated Terminal starts a shell whose `pwd` is the file's folder; and a
// forged ticket, or a real one used a second time, opens no shell.
// Caveat: the clipboard is read back by the app page itself (navigator.clipboard under CDP focus
// emulation), not by another X client, so a write only Chromium could see would pass. The replay
// check takes over the terminal page's ticket listener for the rest of the run: an Open in
// Integrated Terminal after it reaches the smoke, not the page. It runs last for that reason.
// An expired ticket (30 s) is checked by test/desktop-pty-tickets.test.js, not here.
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { until } from "./machines-page.mjs";
import { treeRow } from "./machines-frames.mjs";
import { chooseItem, closeMenu, openMenu } from "./machines-tree.mjs";
import { cdp } from "./smoke-cdp.mjs";
import { evaluator, terminalTarget, typeLine } from "./terminal-view-check.mjs";
import { DISK, DISK_ROOT } from "./files-disk-fixture.mjs";

const IFRAME = `document.querySelector('section[aria-label="This computer"] iframe')`;
const FILE = DISK.linkTarget;
const HOST_LABELS = ["Open", "Open Containing Folder", "Open in Integrated Terminal", "Copy Path", "Copy Relative Path"];
const rowOf = (name) => `${treeRow(name)}?.querySelector("div")`;
const NOTICE = `document.querySelector("[role=alert]")?.innerText ?? null`;

// Right-clicks the file row and presses `label`; answers the menu's labels, or null when none opened.
async function choose(ctx, label) {
  const opened = await openMenu(ctx, ctx.tree, IFRAME, rowOf(FILE));
  if (!opened) return null;
  const chosen = await chooseItem(ctx, ctx.tree, IFRAME, label);
  if (!chosen) await closeMenu(ctx, ctx.tree);
  return { labels: opened.menu.items.map((i) => i.label), chosen };
}

async function menuOffersHostItems(ctx) {
  const opened = await openMenu(ctx, ctx.tree, IFRAME, rowOf(FILE));
  const labels = opened?.menu.items.map((i) => i.label) ?? [];
  const missing = HOST_LABELS.filter((label) => !labels.includes(label));
  await ctx.p.shot("this-computer-row-menu-host-items");
  ctx.say("this-computer-menu-offers-host-items", opened !== null && missing.length === 0, `items ${JSON.stringify(labels)}${missing.length ? `, missing ${JSON.stringify(missing)}` : ""}`);
  await closeMenu(ctx, ctx.tree);
}

async function clipboardText(c) {
  await c.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  try {
    const answer = await c.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, userGesture: true, expression: `navigator.clipboard.readText().catch((e) => "refused: " + e.message)` });
    return answer.result?.result?.value ?? null;
  } finally {
    await c.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  }
}

async function copyPathIsAbsolute(ctx) {
  const want = realpathSync(join(DISK_ROOT, FILE));
  const done = await choose(ctx, "Copy Path");
  const got = await until(() => clipboardText(ctx.c), (text) => text === want, 5000) ?? await clipboardText(ctx.c);
  const notice = await ctx.fr.evaluate(ctx.tree, NOTICE);
  ctx.say("this-computer-copy-path-is-absolute", Boolean(done?.chosen) && got === want, `chosen ${Boolean(done?.chosen)}, clipboard ${JSON.stringify(got)}, want ${JSON.stringify(want)}, notice ${JSON.stringify(notice)}`);
}

async function terminalOpensInFolder(ctx) {
  const want = realpathSync(DISK_ROOT);
  const done = await choose(ctx, "Open in Integrated Terminal");
  const target = done?.chosen ? await terminalTarget() : null;
  if (!target) {
    const notice = await ctx.fr.evaluate(ctx.tree, NOTICE);
    ctx.say("this-computer-terminal-starts-in-folder", false, `chosen ${Boolean(done?.chosen)}, no app://terminal view; notice ${JSON.stringify(notice)}`);
    return null;
  }
  const term = cdp(target.webSocketDebuggerUrl);
  await term.ready;
  const rows = await typeLine(term, "pwd", (out) => out.split("\n").some((line) => line.trim() === want));
  const found = rows.split("\n").some((line) => line.trim() === want);
  await ctx.p.shot("this-computer-terminal-pwd");
  ctx.say("this-computer-terminal-starts-in-folder", found, found ? `pwd printed ${want}` : `want ${want}; rows ${JSON.stringify(rows.slice(-300))}`);
  return term;
}

// The page's own create with a ticket main never minted, then with a real one twice.
async function ticketsOpenNothingTwice(ctx, term) {
  const inTerm = evaluator(term);
  const forged = await inTerm(`window.osionosTerminal.create(80, 24, "0".repeat(32))`);
  ctx.say("this-computer-forged-ticket-opens-nothing", forged?.why === "ticket", `create answered ${JSON.stringify(forged)}`);
  await inTerm(`(() => { window.__smokeTickets = []; window.osionosTerminal.onOpen((t) => window.__smokeTickets.push(t)); })()`);
  const done = await choose(ctx, "Open in Integrated Terminal");
  const ticket = await until(() => inTerm(`window.__smokeTickets[0] ?? null`), Boolean, 8000);
  const first = ticket ? await inTerm(`window.osionosTerminal.create(80, 24, ${JSON.stringify(ticket)})`) : null;
  if (typeof first === "string") await inTerm(`window.osionosTerminal.kill(${JSON.stringify(first)})`);
  const again = ticket ? await inTerm(`window.osionosTerminal.create(80, 24, ${JSON.stringify(ticket)})`) : null;
  ctx.say("this-computer-used-ticket-opens-nothing", typeof first === "string" && again?.why === "ticket", `chosen ${Boolean(done?.chosen)}, ticket ${ticket ? "received" : "none in 8 s"}, first create ${typeof first === "string" ? "a shell" : JSON.stringify(first)}, second ${JSON.stringify(again)}`);
}

export async function stepsHost(ctx) {
  await menuOffersHostItems(ctx);
  await copyPathIsAbsolute(ctx);
  const term = await terminalOpensInFolder(ctx);
  if (!term) return;
  try { await ticketsOpenNothingTwice(ctx, term); } finally { term.close(); }
}
