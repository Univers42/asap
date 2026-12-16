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

// `alt` holds Alt through the drag, the way a person asks a drop for a copy (MW70); `escape` presses
// Escape over the target before the release, the way a person calls a drag off (MW83). `retarget`
// measures the target again once the pointer is over it: a frame's rows can move under a hovering
// drag (measured: Local's anchor row 30 px down after earlier drags), and the release must still
// land on the row rather than on the tree's empty space.
export async function pointerDrag(ctx, from, to, { alt = false, escape = false, retarget = null } = {}) {
  const place = await ctx.p.evaluate("({ x: window.screenX, y: window.screenY })");
  const screen = (point) => [String(Math.round(place.x + point.x)), String(Math.round(place.y + point.y))];
  xdotool("mousemove", ...screen(from));
  await sleep(150);
  if (alt) xdotool("keydown", "alt");
  xdotool("mousedown", "1");
  for (let i = 1; i <= 24; i++) {
    xdotool("mousemove", ...screen({ x: from.x + ((to.x - from.x) * i) / 24, y: from.y + ((to.y - from.y) * i) / 24 }));
    await sleep(40);
  }
  // A pixel back and forth over the target: X is told a frame's dragover answer only on the next
  // motion, so a release right after entering one row drops nowhere even when the row took it.
  const over = (retarget && (await sleep(300), await retarget())) || to;
  for (let i = 1; i <= 4; i++) {
    xdotool("mousemove", ...screen({ x: over.x, y: over.y - (i % 2) }));
    await sleep(80);
  }
  await sleep(300);
  if (escape) { xdotool("key", "Escape"); await sleep(300); }
  xdotool("mouseup", "1");
  if (alt) xdotool("keyup", "alt");
  return over;
}

// Window points of rows `name` and `onto` of one frame. fr.at scrolls its row into view, so two
// concurrent reads in one scroll area leave the first point stale by the second's scroll: the
// two-frame same-frame probe pressed broken.json, four rows above its own (2026-12-15). Reads one
// after the other, twice; with both rows in view the second pass scrolls nothing.
// Caveat: rows that do not fit in view together (Local beside Roam shows 98 px) still answer a
// stale point, and the drag lands on whatever row is there; pick rows that share one view.
export async function rowPoints(ctx, frame, iframe, name, onto) {
  const read = (row) => ctx.fr.at(frame, iframe, `${treeRow(row)}?.querySelector("div")`);
  let points = [null, null];
  for (let pass = 0; pass < 2; pass++) points = [await read(onto), await read(name)].reverse();
  return points;
}

// Drags row `name` onto row `onto`; answers the way it went ("intercepted" | "pointer") or null.
export async function dragRow(ctx, frame, iframe, name, onto, landed) {
  const [from, to] = await rowPoints(ctx, frame, iframe, name, onto);
  if (!from || !to) return null;
  if (await interceptDrag(ctx, from, to).catch(() => false) && await until(landed, Boolean, 4000)) return "intercepted";
  await pointerDrag(ctx, from, to);
  return await until(landed, Boolean, 4000) ? "pointer" : null;
}

// Inside a frame: row `name`'s place against the scroll area that holds it, read without scrolling.
// `room` is how far its bottom sits above the shown bottom edge (negative while hidden below), `hidden`
// that it is wholly below it, `span` its top and bottom, `view` the area's shown top and bottom (an
// ancestor that clips it counts, `clipped` by how much), `edge` a point 6 px inside the shown bottom.
export const rowAgainstEdge = (name) => `(() => {
  const row = ${treeRow(name)};
  let area = row?.parentElement;
  while (area && !(area.scrollHeight > area.clientHeight && /auto|scroll/.test(getComputedStyle(area).overflowY))) area = area.parentElement;
  if (!row || !area) return null;
  const r = row.getBoundingClientRect();
  const box = area.getBoundingClientRect();
  const x = r.x + Math.min(40, r.width / 2);
  let seen = Math.min(box.bottom, innerHeight);
  for (let up = area.parentElement; up; up = up.parentElement) if (getComputedStyle(up).overflowY !== "visible") seen = Math.min(seen, up.getBoundingClientRect().bottom);
  const room = Math.round(seen - r.bottom);
  const hit = document.elementFromPoint(x, seen - 6);
  const under = hit && (hit.closest("[role=treeitem]")?.getAttribute("aria-label") || hit.tagName + "." + String(hit.className).slice(0, 40));
  const stack = row.closest("[data-explorer-section]")?.parentElement;
  return { stack: stack && [stack.clientHeight, stack.scrollHeight, Math.round(stack.scrollTop)], x, y: r.y + r.height / 2, room, hidden: r.top >= seen, clipped: Math.round(box.bottom - seen), span: [r.top, r.bottom], view: [box.top, seen], edge: { x, y: seen - 6 }, scrollTop: Math.round(area.scrollTop), box: [Math.round(box.top), Math.round(box.bottom)], under };
})()`;

// Presses at `from`, carries the drag to the tree's shown bottom edge and steers it the way a person
// does: held at the edge the row `onto` lies beyond until part of the row passes the band-free middle,
// then moved there; once the tree stops under the pointer it drops, or calls the drag off with Escape
// after `ms`. Answers { reached, scrolled: [before, after], waited, aimed, box, seen } or null.
// Caveat: BELT assumes Blink's 20 px drag autoscroll belt (kAutoscrollBeltSize); a wider belt keeps
// scrolling under the aim, read as "not stopped" and steered again, so it costs time, never a false
// pass. A row unmounted by the virtual list keeps the side it was last read on.
const BELT = 22;
export async function edgeDrag(ctx, frame, iframe, from, onto, ms = 8000) {
  const origin = await frameOrigin(ctx.p, iframe);
  const read = async () => {
    const r = await ctx.fr.evaluate(frame, rowAgainstEdge(onto)).catch(() => null);
    return r && { ...r, x: r.x + origin.x, span: r.span.map((y) => y + origin.y), view: r.view.map((y) => y + origin.y), edge: { x: r.edge.x + origin.x, y: r.edge.y + origin.y } };
  };
  const start = origin && await read();
  if (!from || !start) return null;
  const place = await ctx.p.evaluate("({ x: window.screenX, y: window.screenY })");
  const move = (point) => xdotool("mousemove", String(Math.round(place.x + point.x)), String(Math.round(place.y + point.y)));
  // Counts the frame's own drag events, so a hold that never lifted reads as such and not as "no scroll".
  await ctx.fr.evaluate(frame, `(() => { window.__edgeSeen = { start: 0, over: 0, drop: 0 }; if (window.__edgeHooked) return; window.__edgeHooked = true;
    for (const [type, key] of [["dragstart", "start"], ["dragover", "over"], ["drop", "drop"]]) addEventListener(type, () => window.__edgeSeen[key]++, true); })()`).catch(() => null);
  move(from);
  await sleep(150);
  xdotool("mousedown", "1");
  for (let i = 1; i <= 4; i++) { move({ x: from.x + 3 * i, y: from.y - 3 * i }); await sleep(40); }
  for (let i = 1; i <= 16; i++) { move({ x: from.x, y: from.y + ((start.edge.y - from.y) * i) / 16 }); await sleep(40); }
  const [top, bottom] = start.view;
  const began = Date.now();
  let now = start, below = true, aim = null;
  for (let i = 0; Date.now() - began < ms && !aim; i++) {
    const r = await read();
    now = r ?? now;
    const lo = r && Math.max(r.span[0], top + BELT), hi = r && Math.min(r.span[1], bottom - BELT);
    if (r && lo < hi) {
      const point = { x: r.x, y: (lo + hi) / 2 };
      move(point);
      await sleep(200);
      const a = await read(), b = (await sleep(150), await read());
      if (a && b && a.scrollTop === b.scrollTop && b.span[0] < point.y && point.y < b.span[1]) aim = point;
      continue;
    }
    if (r) below = r.span[1] > bottom - BELT;
    move({ x: start.x, y: (below ? bottom - 6 : top + 6) - (i % 2) });
    await sleep(40);
  }
  const waited = Date.now() - began;
  // A pixel up and down, never sideways: a sideways pixel across the row's icon edge reaches Chromium
  // as dragenter alone, and a drop with no dragover before it is refused.
  for (let i = 1; aim && i <= 4; i++) { move({ x: aim.x, y: aim.y - (i % 2) }); await sleep(80); }
  if (!aim) { xdotool("key", "Escape"); await sleep(300); }
  xdotool("mouseup", "1");
  const seen = await ctx.fr.evaluate(frame, "window.__edgeSeen").catch(() => null);
  const last = await read();
  return { reached: Boolean(aim), scrolled: [start.scrollTop, (last ?? now).scrollTop], waited, aimed: aim, box: start.box, seen };
}
