// The Explorer tree's gestures as a person makes them, inside one app://files frame: the right-click
// menu at the pointer, a row reached with the arrow keys, a name typed into the row's input, and a
// row dragged onto a folder. Shared by the machines smoke and the files smoke.
// Caveat: every wait is a bounded poll (until(), 250 ms steps). A drag is tried through CDP drag
// interception first; when the frame's drag start never reaches the page session (an OOPIF can
// keep it), a real X pointer drag is made with xdotool at the window's screen place, which assumes
// no window manager decorations (true under the smoke's bare Xvfb, wrong under a desktop WM).
import { sleep } from "./smoke-cdp.mjs";
import { until } from "./machines-page.mjs";
import { treeRow } from "./machines-frames.mjs";
import { xdotool } from "./machines-boxes.mjs";

const MENU = `document.querySelector('[aria-label="Explorer actions"]')`;
const EDGE = 8;

// In a frame: the menu's place, the window's size, its items and its held reason; null when shut, and
// null while its pop-in runs, because a rect read mid-animation is scaled and off by a few pixels.
export const menuState = `(() => {
  const m = ${MENU};
  if (!m || m.getAnimations().some((a) => a.playState === "running")) return null;
  const r = m.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height, w: innerWidth, h: innerHeight,
    items: [...m.querySelectorAll("[role=menuitem]")].map((i) => ({ label: i.textContent.trim(), disabled: i.getAttribute("aria-disabled") === "true" })),
    reason: m.querySelector("p")?.textContent.trim() ?? null };
})()`;

export const itemOf = (menu, label) => menu?.items.find((item) => item.label === label);

// Where the menu should be for a press at (x, y) inside the frame (DesktopRowMenu's clamp).
function placedAt(menu, x, y) {
  const left = Math.max(EDGE, Math.min(x, menu.w - menu.width - EDGE));
  const top = Math.max(EDGE, Math.min(y, menu.h - menu.height - EDGE));
  const inside = menu.left >= 0 && menu.top >= 0 && menu.left + menu.width <= menu.w && menu.top + menu.height <= menu.h;
  return { inside, atPointer: Math.abs(menu.left - left) <= 1 && Math.abs(menu.top - top) <= 1 };
}

async function frameOrigin(p, iframe) {
  return p.evaluate(`(() => { const r = (${iframe})?.getBoundingClientRect(); return r ? { x: r.x, y: r.y } : null; })()`);
}

// Right-click `finder` (or the window point `spot`); answers { menu, press, inside, atPointer } or null.
export async function openMenu(ctx, frame, iframe, finder, spot = null) {
  const { p, fr } = ctx;
  if (!spot) await drawRow(fr, frame, finder);
  const at = spot ?? await until(() => fr.at(frame, iframe, finder));
  if (!at) return null;
  await p.clickAt(at.x, at.y, 1, "right");
  const menu = await until(() => fr.evaluate(frame, menuState), Boolean, 4000);
  if (!menu) return null;
  const origin = await frameOrigin(p, iframe);
  const press = { x: Math.round(at.x - origin.x), y: Math.round(at.y - origin.y) };
  return { menu, press, ...placedAt(menu, press.x, press.y) };
}

export const menuItem = (label) => `[...document.querySelectorAll('[aria-label="Explorer actions"] [role=menuitem]')].find((n) => n.textContent.trim() === ${JSON.stringify(label)})`;

export async function chooseItem(ctx, frame, iframe, label) {
  return ctx.fr.press(frame, iframe, menuItem(label));
}

export async function closeMenu(ctx, frame) {
  if (await ctx.fr.evaluate(frame, `Boolean(${MENU})`)) await ctx.p.key("Escape");
  await until(() => ctx.fr.evaluate(frame, `!${MENU}`), Boolean, 2000);
}

const activeRow = `document.activeElement?.closest?.("[role=treeitem]")?.getAttribute("aria-label") ?? null`;
const rowIndex = (name) => `[...document.querySelectorAll("[role=treeitem]")].findIndex((n) => n.getAttribute("aria-label") === ${JSON.stringify(name)})`;
const activeIndex = `[...document.querySelectorAll("[role=treeitem]")].indexOf(document.activeElement?.closest?.("[role=treeitem]"))`;
// Caveat: the tree's scroller is taken to be the first ancestor of a row whose overflow-y scrolls; a
// tree nested in a second scroller would scroll the inner one only, and drawRow then answers false.
// `page` null scrolls to the top; otherwise one page down, answering false at the bottom.
const scrollTree = (page) => `(() => {
  let n = document.querySelector("[role=treeitem]")?.parentElement;
  while (n && !/(auto|scroll)/.test(getComputedStyle(n).overflowY)) n = n.parentElement;
  if (!n) return false;
  const before = n.scrollTop;
  n.scrollTop = ${page === null ? 0 : "before + n.clientHeight * 0.8"};
  return ${page === null ? "true" : "n.scrollTop !== before"};
})()`;

// The virtual list draws only the rows in view, so a row out of view is drawn by scrolling the tree
// from its top a page at a time. Answers whether `finder` (a row, or a node in one) is in view.
export async function drawRow(fr, frame, finder) {
  const drawn = async (ms) => Boolean(await until(() => fr.evaluate(frame, `Boolean(${finder})`), Boolean, ms));
  let found = await drawn(0);
  if (!found && (await fr.evaluate(frame, scrollTree(null)))) found = await drawn(1000);
  for (let page = 0; !found && page < 40 && (await fr.evaluate(frame, scrollTree(page))); page++) found = await drawn(500);
  if (found) await fr.evaluate(frame, `(${finder})?.scrollIntoView({ block: "nearest" })`);
  return found;
}

// A press on the folder row `anchor` (arms the frame; never the root row, a press toggles it),
// then the arrow keys to the row `name`. A file row is not pressed: that opens it as a tab. The
// list is virtual: a row below the drawn ones is not in the page yet, so the walk goes down to it,
// and an earlier walk that went down far leaves the anchor undrawn until drawRow scrolls back.
export async function focusRow(ctx, frame, iframe, name, anchor) {
  const { p, fr } = ctx;
  await drawRow(fr, frame, treeRow(anchor));
  if (!(await fr.press(frame, iframe, `${treeRow(anchor)}?.querySelector("div")`))) return false;
  await until(() => fr.evaluate(frame, activeRow), Boolean, 2000);
  for (let step = 0; step < 40; step++) {
    const [now, target] = await Promise.all([fr.evaluate(frame, activeIndex), fr.evaluate(frame, rowIndex(name))]);
    if (now < 0) return false;
    if (now === target) return true;
    await p.key(target < 0 || now < target ? "ArrowDown" : "ArrowUp");
    await sleep(80);
  }
  return (await fr.evaluate(frame, activeRow)) === name;
}

// The focused input labelled `label` gets `name` typed over its text, then Enter.
export async function nameInput(ctx, frame, label, name) {
  const { p, c, fr } = ctx;
  const input = `document.querySelector(${JSON.stringify(`input[aria-label="${label}"]`)})`;
  const ready = await until(() => fr.evaluate(frame, `document.activeElement === ${input}`), Boolean, 4000);
  if (!ready) return false;
  await fr.evaluate(frame, `${input}.select()`);
  await c.send("Input.insertText", { text: name });
  await p.key("Enter");
  return true;
}

// A window point in the tree's empty area below its last row, or null when it has no room.
export async function areaPoint(ctx, frame, iframe) {
  return ctx.fr.pointIn(frame, iframe, `(() => {
    const area = document.querySelector("[data-workspace-explorer-scroll]");
    const rows = [...document.querySelectorAll("[role=treeitem]")];
    if (!area) return null;
    const box = area.getBoundingClientRect();
    const bottom = rows.length ? rows.at(-1).getBoundingClientRect().bottom : box.top;
    return box.bottom - bottom >= 24 ? { x: box.x + Math.min(60, box.width / 2), y: (bottom + box.bottom) / 2 } : null;
  })()`);
}

async function interceptDrag(ctx, from, to) {
  const { c } = ctx;
  const seen = c.events.length;
  await c.send("Input.setInterceptDrags", { enabled: true });
  try {
    await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x, y: from.y });
    await c.send("Input.dispatchMouseEvent", { type: "mousePressed", x: from.x, y: from.y, button: "left", buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 10; i++) {
      const x = from.x + ((to.x - from.x) * i) / 10;
      const y = from.y + ((to.y - from.y) * i) / 10;
      await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "left", buttons: 1 });
      await sleep(30);
    }
    const hit = await until(() => Promise.resolve(c.events.slice(seen).find((e) => e.method === "Input.dragIntercepted")), Boolean, 2000);
    if (!hit) return false;
    for (const type of ["dragEnter", "dragOver", "drop"]) {
      await c.send("Input.dispatchDragEvent", { type, x: to.x, y: to.y, data: hit.params.data });
      await sleep(80);
    }
    return true;
  } finally {
    await c.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: to.x, y: to.y, button: "left", buttons: 0, clickCount: 1 });
    await c.send("Input.setInterceptDrags", { enabled: false });
  }
}

async function pointerDrag(ctx, from, to) {
  const place = await ctx.p.evaluate("({ x: window.screenX, y: window.screenY })");
  const screen = (point) => [String(Math.round(place.x + point.x)), String(Math.round(place.y + point.y))];
  xdotool("mousemove", ...screen(from));
  await sleep(150);
  xdotool("mousedown", "1");
  for (let i = 1; i <= 12; i++) {
    xdotool("mousemove", ...screen({ x: from.x + ((to.x - from.x) * i) / 12, y: from.y + ((to.y - from.y) * i) / 12 }));
    await sleep(60);
  }
  await sleep(200);
  xdotool("mouseup", "1");
  return true;
}

// Drags row `name` onto row `onto`; answers the way it went ("intercepted" | "pointer") or null.
export async function dragRow(ctx, frame, iframe, name, onto, landed) {
  const { fr } = ctx;
  const [from, to] = await Promise.all([fr.at(frame, iframe, `${treeRow(name)}?.querySelector("div")`), fr.at(frame, iframe, `${treeRow(onto)}?.querySelector("div")`)]);
  if (!from || !to) return null;
  if (await interceptDrag(ctx, from, to).catch(() => false) && await until(landed, Boolean, 4000)) return "intercepted";
  await pointerDrag(ctx, from, to);
  return await until(landed, Boolean, 4000) ? "pointer" : null;
}
