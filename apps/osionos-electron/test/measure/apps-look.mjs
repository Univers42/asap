// The Apps desktop in an installed ASAP Local, through its debugging port, with real input events:
// add an app by its address, health word, open in its own tab, held when hidden, background open,
// launcher row, info section, a dropped link, removal (asap#266; rulings apps-os AO24, AO37, SC1).
// Run by hand against a package, never by `npm test`:
//   node test/measure/sample-app.mjs 4877 &
//   <the installed osionos binary> --remote-debugging-port=9352 --user-data-dir=<new empty dir>
//   node test/measure/apps-look.mjs 9352 <dir for screenshots> 4877
// On Linux start the package under xvfb-run so no window lands on the owner's screen. The data
// dir must be new: a tab or an app left from an earlier run changes what the rows find.
// LOOK_STOP=health stops once the tile answers, LOOK_STOP=open once the app's tab is open (the
// state apps-timing.mjs needs); LOOK_ADDRESS types another address than 127.0.0.1:SAMPLE_PORT.
// Caveat: input is dispatched through the debugging port, not by hardware, and the drop is a
// debugging-port drag event, so the OS drag hit-test and a real file manager's payload are not in
// this look. Its screenshots are of the page: a native app view shows as an empty slot in them.
// A row whose control is missing from the installed version prints SKIP, never PASS.
import { mkdirSync, writeFileSync } from "node:fs";

const [port, out, samplePort = "4877"] = process.argv.slice(2);
if (!port || !out) { console.error("usage: node apps-look.mjs PORT OUTDIR [SAMPLE_PORT]"); process.exit(2); }
mkdirSync(out, { recursive: true });
const SAMPLE = `http://127.0.0.1:${samplePort}`;
const NAME = "Sample app";
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = targets.find((t) => t.type === "page" && t.url.includes("osionos/index"));
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const waiting = new Map();
ws.addEventListener("message", (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d); });
await new Promise((r) => ws.addEventListener("open", r));
const send = (method, params = {}) => new Promise((res) => { const i = ++id; waiting.set(i, (d) => { waiting.delete(i); res(d.result ?? d); }); ws.send(JSON.stringify({ id: i, method, params })); });
const value = async (expression) => (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result?.value;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) { const got = await check(); if (got || Date.now() > end) return got; await pause(150); }
}
let failed = 0;
const say = (verdict, name, note = "") => { if (verdict === "FAIL") failed += 1; console.log(`${verdict} ${name}${note ? ` — ${note}` : ""}`); };
const check = (name, ok, note) => say(ok ? "PASS" : "FAIL", name, note);
const shot = async (name) => { const r = await send("Page.captureScreenshot", { format: "png" }); writeFileSync(`${out}/${name}.png`, Buffer.from(r.data, "base64")); };
const ticks = async () => Number(await (await fetch(`${SAMPLE}/ticks`)).text());

// Where an element is, by a page expression that returns it; null when it is not on the page.
const centre = (find) => value(`(() => { const el = ${find}; if (!el) return null; el.scrollIntoView({ block: "nearest" }); const r = el.getBoundingClientRect(); return r.width ? [r.x + r.width / 2, r.y + r.height / 2] : null; })()`);
async function press(find, { button = "left", modifiers = 0 } = {}) {
  const at = await until(() => centre(find), 4000);
  if (!at) return false;
  const [x, y] = at;
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, modifiers });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, buttons: button === "middle" ? 4 : 1, clickCount: 1, modifiers });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, buttons: 0, clickCount: 1, modifiers });
  return true;
}
const key = async (name, code, vk) => {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: name, code, windowsVirtualKeyCode: vk });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code, windowsVirtualKeyCode: vk });
};
const type = async (find, text) => { if (!(await press(find))) return false; await send("Input.insertText", { text }); return true; };
const byText = (scope, tag, text) => `[...(${scope}).querySelectorAll(${JSON.stringify(tag)})].find((el) => el.textContent.trim() === ${JSON.stringify(text)})`;
const TILE = (name) => `document.querySelector('section[aria-label="Apps desktop"] [title^=${JSON.stringify(name)}] a, section[aria-label="Apps desktop"] [title^=${JSON.stringify(name)}] button')`;
const tileNote = (name) => value(`document.querySelector('section[aria-label="Apps desktop"] [title^=${JSON.stringify(name)}]')?.title ?? null`);
const TAB = (name) => `[...document.querySelectorAll('[title^=${JSON.stringify(name)}]')].find((el) => !el.closest('section[aria-label="Apps desktop"]') && el.querySelector('[title="Close tab"]'))`;
const tabNote = (name) => value(`(${TAB(name)})?.title ?? null`);
const HOME_TAB = `[...document.querySelectorAll('[title="Home"]')].find((el) => el.querySelector('[title="Close tab"]')) ?? ${byText("document", "button, [role=tab]", "Home")}`;
const DIALOG = `document.querySelector('[role="dialog"]')`;
const canOpenApps = await value(`typeof window.osionosDesktop?.browser?.openApp === "function"`);

async function showAppsDesktop() {
  await key("Escape", "Escape", 27);
  // A kept tab's page stays in the document while another tab shows: shown means visible.
  const shown = () => value(`Boolean(document.querySelector('section[aria-label="Apps desktop"]')?.checkVisibility())`);
  if (await shown()) return true;
  if (await press(HOME_TAB) && await until(shown, 1500)) return true;
  await press(`document.querySelector('[aria-label="Home"]')`);
  await press(byText("document.querySelector('[role=menu]') ?? document", "[role=menuitem]", "Apps"));
  return until(shown);
}

check("the Apps desktop opens from the Home menu", await showAppsDesktop());
await shot("01-apps-empty");

// Add by address.
await press(byText("document.querySelector('section[aria-label=\"Apps desktop\"]')", "button", "Add app"));
await until(() => value(`!!${DIALOG}`));
await type(`document.querySelector('input[name="custom-app-name"]')`, NAME);
// LOOK_ADDRESS: what the owner types (default: no scheme, the way the sheet's example is written).
await type(`document.querySelector('input[name="custom-app-address"]')`, process.env.LOOK_ADDRESS ?? `127.0.0.1:${samplePort}`);
const hint = await until(() => value(`[...${DIALOG}.querySelectorAll("p")].map((p) => p.textContent).find((t) => t.startsWith("Opens ")) ?? null`), 3000);
await shot("02-add-sheet");
await press(byText(DIALOG, "button[type=submit]", "Add app"));
const added = await until(() => centre(TILE(NAME)));
check("an app added by its address gets a tile", Boolean(added), `the sheet said: ${hint ?? "nothing"}`);

// Health word, from this device.
const word = await until(async () => { const note = await tileNote(NAME); return note && /Answering/.test(note) ? note : null; }, 20000);
check("its tile says the address answers", Boolean(word), (await tileNote(NAME)) ?? "no tile");
await shot("03-tile-health");
// LOOK_STOP=health leaves the app in place for a closer look at a red health row.
if (process.env.LOOK_STOP === "health") process.exit(failed === 0 ? 0 : 1);

// Open in its own tab; the page runs only while it is looked at.
if (!canOpenApps) {
  for (const row of ["the app opens in a tab of its own and its page runs", "hidden, it is held and says so", "shown again, it runs again", "a background open loads the app behind the page and holds it"]) say("SKIP", row, "this version has no app views");
} else {
  const before = await ticks();
  await press(TILE(NAME));
  const tab = await until(() => centre(TAB(NAME)));
  const ran = await until(async () => (await ticks()) > before + 1, 10000);
  await shot("04-app-tab");
  check("the app opens in a tab of its own and its page runs", Boolean(tab) && ran, `${(await ticks()) - before} ticks since the click`);
  if (process.env.LOOK_STOP === "open") process.exit(failed === 0 ? 0 : 1);

  await press(HOME_TAB);
  const paused = await until(async () => { const note = await tabNote(NAME); return note && /Paused/.test(note) ? note : null; }, 8000);
  await pause(1500);
  const held = await ticks();
  await pause(3500);
  const during = (await ticks()) - held;
  await shot("05-paused");
  check("hidden, it is held and says so", Boolean(paused) && during === 0, `tab: ${(await tabNote(NAME)) ?? "none"}; tile: ${(await tileNote(NAME)) ?? "none"}; ${during} ticks in 3.5 s`);

  await press(TAB(NAME));
  const again = await until(async () => (await ticks()) > held + 1, 8000);
  check("shown again, it runs again", again, `${(await ticks()) - held} new ticks`);

  // Close it, then open it behind the page with a middle click.
  await press(`(${TAB(NAME)})?.querySelector('[title="Close tab"]')`);
  await until(async () => !(await centre(TAB(NAME))), 4000);
  await showAppsDesktop();
  const base = await ticks();
  await press(TILE(NAME), { button: "middle" });
  const behind = await until(() => centre(TAB(NAME)), 6000);
  const stillHome = await value(`Boolean(document.querySelector('section[aria-label="Apps desktop"]')?.checkVisibility())`);
  const heldBehind = await until(async () => { const note = await tabNote(NAME); return note && /Paused/.test(note); }, 10000);
  await pause(1000);
  const afterLoad = await ticks();
  await pause(3000);
  await shot("06-background");
  check("a background open loads the app behind the page and holds it", Boolean(behind) && stillHome && Boolean(heldBehind) && (await ticks()) === afterLoad, `tab ${behind ? "there" : "missing"}, Apps desktop still in front ${stillHome}, ${afterLoad - base} ticks during the load, ${(await ticks()) - afterLoad} after`);
}

// Launcher row.
await press(`document.querySelector('[data-testid="launcher-trigger"]')`);
await until(() => value(`!!document.querySelector('.osio-launcher-panel[role="dialog"]')`), 4000);
await send("Input.insertText", { text: "Sample" });
const row = await until(() => value(`[...document.querySelectorAll('.osio-launcher-panel [role="option"]')].map((o) => o.textContent.trim()).find((t) => t.includes(${JSON.stringify(`Open ${NAME}`)})) ?? null`), 5000);
await shot("07-launcher");
if (row) check("the launcher offers the app by name", true, row);
else say(await value(`[...document.querySelectorAll('.osio-launcher-panel [role="option"]')].length`) > 0 ? "FAIL" : "SKIP", "the launcher offers the app by name", "no \"Open Sample app\" row");
await key("Escape", "Escape", 27);
await pause(400);

// Info section.
await showAppsDesktop();
await value(`document.querySelector('[aria-label=${JSON.stringify(`${NAME}: details`)}]')?.click()`);
const editor = await until(() => value(`!!${DIALOG}`), 4000);
const info = await until(() => value(`(() => { const s = document.querySelector('section[aria-label="Addresses"]'); if (!s) return null; const lines = [...s.querySelectorAll("dt")].map((dt) => dt.textContent + ": " + dt.nextElementSibling.textContent); return lines.length ? lines.join("; ") : null; })()`), 12000);
await shot("08-info");
if (info) check("the app's info lists what its address resolved to and what answered", /127\.0\.0\.1/.test(info), info);
else say(editor && !(await value(`!!document.querySelector('section[aria-label="Addresses"]')`)) ? "SKIP" : "FAIL", "the app's info lists what its address resolved to and what answered", editor ? "no Addresses section in this version, or it never filled" : "the editor did not open");

// Removal, with what goes with it said first.
if (editor) {
  await press(byText(DIALOG, "button", "Remove app"));
  const warned = await until(() => value(`${DIALOG}?.textContent.includes("deletes what the app stored on this device") ?? false`), 3000);
  await shot("09-remove");
  await press(byText(DIALOG, "button", "Confirm remove app"));
  const gone = await until(async () => !(await centre(TILE(NAME))), 8000);
  const tabGone = !(await centre(TAB(NAME)));
  check("removing the app takes its tile and its tab", gone && tabGone, `tile ${gone ? "gone" : "still there"}, tab ${tabGone ? "gone" : "still there"}`);
  say(canOpenApps ? (warned ? "PASS" : "FAIL") : "SKIP", "it says first that the app's stored data goes too", warned ? "" : "no such line");
}

// A link dropped on the desktop, from a source that offers copy and link (a browser) and from one
// that offers copy only. CDP's mask: copy 1, link 2.
await showAppsDesktop();
const zone = await centre(`document.querySelector('section[aria-label="Apps desktop"]')`);
for (const [source, mask] of [["a copy-and-link source", 3], ["a copy-only source", 1]]) {
  if (!zone) break;
  const data = { items: [{ mimeType: "text/uri-list", data: `${SAMPLE}/` }, { mimeType: "text/plain", data: `${SAMPLE}/` }], dragOperationsMask: mask };
  for (const kind of ["dragEnter", "dragOver", "drop"]) await send("Input.dispatchDragEvent", { type: kind, x: zone[0], y: zone[1], data });
  const dropped = await until(() => value(`document.querySelector('[role="dialog"] input[name="custom-app-address"]')?.value || null`), 5000);
  await shot(`10-drop-mask-${mask}`);
  check(`a link dropped from ${source} fills the Add app sheet`, Boolean(dropped) && String(dropped).includes(`127.0.0.1:${samplePort}`), dropped ? `address: ${dropped}` : "no sheet opened");
  await press(byText(DIALOG, "button", "Cancel"));
  await until(async () => !(await value(`!!${DIALOG}`)), 3000);
}

console.log(failed === 0 ? "look: no FAIL" : `look: ${failed} FAIL`);
process.exit(failed === 0 ? 0 : 1);
