// The terminal in the main window's panel, as the desktop smokes check it (groot ADR 0097):
// the page's own Terminal menu opens it, a view lies over the panel's slot in the same window,
// its shell answers a typed command, its page cannot fetch the app's origin, and it hides when
// another dock tab is shown.
// Caveat: clicks are CDP mouse events and the command is CDP Input.insertText plus one CDP
// Enter, so this proves the page-to-shell path, not a physical keyboard. The overlay is checked
// by size, not by pixels: a view of the right size placed elsewhere would pass.
import { CDP_HTTP, cdp, pick, sleep } from "./smoke-cdp.mjs";

// WHY two spellings: cmd.exe's echo does no arithmetic. Neither typed line contains "smoke-42",
// so only the shell's answer can match.
const COMMAND = process.platform === "win32" ? "echo smoke-%CD:~0,0%42" : "echo smoke-$((6*7))";

const targets = async () => (await (await fetch(`${CDP_HTTP}/json`)).json()).filter((x) => x.type === "page");

export async function terminalTarget() {
  for (let i = 0; i < 40; i++, await sleep(500)) {
    const found = (await targets()).find((x) => x.url.startsWith("app://terminal/"));
    if (found) return found;
  }
  return null;
}

export function evaluator(client) {
  return async (expression) => (await client.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression })).result?.result?.value;
}

// A real mouse press at the element's centre: the top bar's menus open on pointer events, not on .click().
async function clickAt(app, selector) {
  const at = await evaluator(app)(`(() => { const r = (${selector})?.getBoundingClientRect(); return r && r.width ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`);
  if (!at) return false;
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
  return true;
}

const MENU = `[...document.querySelectorAll("[data-menu-trigger]")].find((b) => b.textContent.trim() === "Terminal")`;
const NEW_TERMINAL = `document.querySelector('[data-menu-id="term.new"]')`;
export const SLOT = `document.querySelector('[data-testid="terminal-view-slot"]')`;

export async function openFromMenu(app) {
  if (!(await clickAt(app, MENU))) return "no Terminal menu in the top bar";
  for (let i = 0; i < 10 && !(await evaluator(app)(`Boolean(${NEW_TERMINAL})`)); i++) await sleep(200);
  return (await clickAt(app, NEW_TERMINAL)) ? "" : "the Terminal menu has no New Terminal item";
}

// A view in the main window reports that window's outer frame and position, but its own inner size;
// a window of its own would report its own frame. ADR 0097 retired that second window.
// WHY geometry: Electron's CDP has no Browser.getWindowForTarget (-32601, measured 2026-12-12).
// Caveat: a second window at exactly the main window's place and size would pass; the page count beside it narrows that.
const GEOMETRY = `({ outer: outerWidth + "x" + outerHeight, screen: screenX + "," + screenY, inner: innerWidth + "x" + innerHeight })`;

// Types `text` and one Enter into the view's shell; answers its rows once `answered(rows)` holds, or after 10 s.
export async function typeLine(term, text, answered) {
  const inTerm = evaluator(term);
  for (let i = 0; i < 30 && !(await inTerm(`Boolean(document.querySelector(".xterm-helper-textarea"))`)); i++) await sleep(500);
  await inTerm(`document.querySelector(".xterm-helper-textarea")?.focus()`);
  // WHY this long: the view drops every key for one second after the page asks it to show (ADR 0097), and the Enter below is a key.
  await sleep(1500);
  await term.send("Input.insertText", { text });
  for (const type of ["keyDown", "keyUp"]) await term.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: type === "keyDown" ? "\r" : undefined });
  let out = "";
  for (let i = 0; i < 20 && !answered(out); i++, await sleep(500)) out = String(await inTerm(`[...document.querySelectorAll(".xterm-rows")].map((r) => r.innerText).join("\\n")`));
  return out;
}

// ADR 0097 TP14: the app page has no route to the view's focus. A real click on the page takes the
// focus back first, then the page tries every script route it has.
// Caveat: when the OS gives this window no focus at all (a locked or headless session), neither side
// reports focus and the check says SKIP: it proves nothing there.
async function pageCannotFocusView(verdict, app, inTerm) {
  const inApp = evaluator(app);
  // WHY the tab strip and not a tab: a tab's click is the page asking to show the terminal, which is the one allowed route.
  await clickAt(app, `document.querySelector('[data-dock-tab="terminal"]').parentElement`);
  await sleep(300);
  const pageHadFocus = await inApp(`document.hasFocus()`);
  await inApp(`(() => { const slot = ${SLOT}; window.focus(); slot?.focus?.(); document.activeElement?.blur?.(); slot?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); document.elementFromPoint(slot.getBoundingClientRect().x + 20, slot.getBoundingClientRect().y + 20)?.focus?.(); })()`);
  await sleep(500);
  const viewHasFocus = await inTerm(`document.hasFocus()`);
  if (!pageHadFocus && !viewHasFocus) return console.log("SKIP page-cannot-focus-terminal — the window has no OS focus here");
  verdict(viewHasFocus === false, "page-cannot-focus-terminal", `page focused before ${pageHadFocus}, view focused after ${viewHasFocus}`);
}

/**
 * Opens the terminal from the app's own menu and records its verdicts. Returns what the terminal's
 * page logged, and whether the view had the focus on open: focus follows the OS (a window that is
 * not the focused one keeps its keys, ADR 0097), so that is evidence for the caller, not a verdict.
 */
export async function checkTerminalView(verdict, app) {
  const whyNot = await openFromMenu(app);
  const target = await terminalTarget();
  verdict(!whyNot && Boolean(target), "menu-opens-terminal", target ? target.url : whyNot || "no app://terminal view in 20 s");
  if (!target) return { logged: [], focused: null };
  const term = cdp(target.webSocketDebuggerUrl);
  await term.ready;
  await term.send("Runtime.enable"); await term.send("Log.enable"); await term.send("Network.enable");
  const inTerm = evaluator(term);
  await sleep(1000);
  const slot = await evaluator(app)(`(() => { const r = ${SLOT}?.getBoundingClientRect(); return r && { w: r.width, h: r.height, dpr: devicePixelRatio }; })()`);
  const view = await inTerm(`({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio, focused: document.hasFocus() })`);
  // Device pixels on both sides: the app page may be zoomed, the view never is. ±2 covers the rounding of x and width.
  const fits = slot && view && Math.abs(view.w * view.dpr - slot.w * slot.dpr) <= 2 && Math.abs(view.h * view.dpr - slot.h * slot.dpr) <= 2;
  verdict(Boolean(fits), "terminal-over-panel", `slot ${JSON.stringify(slot)} view ${JSON.stringify(view)}`);
  const [main, own] = [await evaluator(app)(GEOMETRY), await inTerm(GEOMETRY)];
  const pages = (await targets()).length;
  const oneWindow = main && own && main.outer === own.outer && main.screen === own.screen && own.inner !== own.outer && pages === 2;
  verdict(Boolean(oneWindow), "terminal-in-main-window", `app ${JSON.stringify(main)} view ${JSON.stringify(own)} pages ${pages}`);
  const out = await typeLine(term, COMMAND, (rows) => rows.includes("smoke-42"));
  verdict(out.includes("smoke-42"), "terminal-shell-answers", out.includes("smoke-42") ? "smoke-42 echoed" : `rows: ${out.slice(-200)}`);
  await pageCannotFocusView(verdict, app, inTerm);
  const fetched = await inTerm(`fetch("app://osionos/api/workspaces").then(() => "fetched", (e) => "refused")`);
  verdict(fetched === "refused", "terminal-cannot-fetch", String(fetched));
  const otherTab = `[...document.querySelectorAll("[data-dock-tab]")].find((b) => b.dataset.dockTab !== "terminal")`;
  if (await clickAt(app, otherTab)) {
    await sleep(800);
    const state = await inTerm(`document.visibilityState`);
    verdict(state === "hidden", "terminal-hides-off-tab", `visibilityState ${state}`);
  }
  const logged = term.events.map(pick).filter(Boolean);
  term.close();
  return { logged, focused: view?.focused ?? null };
}
