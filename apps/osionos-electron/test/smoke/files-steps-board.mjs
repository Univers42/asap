// The whiteboard in the files edition: the rail's Whiteboard opens the app's own gallery, a new
// board is drawn by the app itself (no frame onto a service), a rectangle drawn with real pointer
// input is saved as a file in the workspace folder, and twenty opens and closes of the board
// leave no more behind than a known slope (ruling embedded-brain-board LK1).
// Caveat: the memory does not come back. The drawing engine's destroy() lets go of none of its
// handles (Univers42/draw-engine#9): measured on a one-rectangle board, each open and close keeps
// about 60 KiB of heap, 360 DOM nodes and 12 listeners. The step holds that to SLOPE and fails
// above it; it reads PASS on the leak itself. It does not see the engine's own wasm memory,
// which is outside the heap figure and never shrinks, so a large board's cost is not in these
// numbers. PSS is printed and not judged: it moved by 60 MiB between rounds with nothing changed.
// The first open is left out: it loads the drawing library and its engine, which stay cached.
// The board's picture, and who may send it, is files-steps-board-picture.mjs.
// WHY it opens the page again: the steps after this one press at points in the page's own layout.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pictureSteps } from "./files-steps-board-picture.mjs";
import { pssByProcess, sleep } from "./smoke-cdp.mjs";

const CYCLES = 20;
const SLOPE = { heapMiB: 0.25, nodes: 500, listeners: 20 };
const NAME = "Smoke board";

const click = (selector) => `(() => { const node = document.querySelector(${JSON.stringify(selector)}); node?.click(); return Boolean(node); })()`;
// The rail keeps secondary destinations in its More menu; each row keeps its rail name.
const OPEN_GALLERY = `(async () => {
  const named = () => document.querySelector('[aria-label="Whiteboard"]');
  if (!named()) {
    [...document.querySelectorAll('nav[aria-label="Activity rail"] button')].find((node) => /^More/.test(node.getAttribute("aria-label") ?? ""))?.click();
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  named()?.click();
  return Boolean(named());
})()`;
const NEW_BOARD = `(() => {
  const input = document.querySelector('[data-testid="whiteboard-gallery"] input');
  if (!input) return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(NAME)});
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.form.requestSubmit();
  return true;
})()`;
const BOARD = `(() => {
  const host = document.querySelector('[data-testid="whiteboard-inprocess"]');
  const canvas = host?.shadowRoot?.querySelector("canvas");
  const box = canvas?.getBoundingClientRect();
  return { mounted: Boolean(host), drawn: Boolean(canvas && box.width > 100 && box.height > 100), x: box ? box.left + box.width / 2 : 0, y: box ? box.top + box.height / 2 : 0,
    framed: [...document.querySelectorAll("iframe")].filter((frame) => !frame.src.startsWith("app://")).length, gallery: Boolean(document.querySelector('[data-testid="whiteboard-gallery"]')) };
})()`;

async function until(read, done, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await read();
    if (done(last)) return last;
    await sleep(200);
  }
  return last;
}

const appPssMiB = () => Object.entries(pssByProcess()).filter(([name]) => name.startsWith("electron")).reduce((sum, [, v]) => sum + v.pss, 0) / 1024;

// c is the CDP session of the app page; evaluate(expression) runs in it; api is the signed-in session.
export async function stepsBoard({ c, evaluate, api, title, say, measurePss = true }) {
  // One board token for every poll: the token route's bucket is a burst of 30, then one every 5 s.
  const minted = await evaluate(`(async () => (await (await fetch("/api/whiteboard/token", { method: "POST", headers: { authorization: "Bearer " + ${JSON.stringify(api.token)}, "content-type": "application/json" }, body: "{}" })).json()).token ?? null)()`);
  const boards = async () => evaluate(`(async () => {
    const listed = await fetch("/api/whiteboard/v1/boards?workspaceId=" + ${JSON.stringify(api.workspaceId)}, { headers: { authorization: "Bearer " + ${JSON.stringify(minted)} } });
    return { status: listed.status, boards: (await listed.json()).boards ?? [] };
  })()`);

  const opened = await evaluate(OPEN_GALLERY);
  const gallery = await until(() => evaluate(BOARD), (state) => state?.gallery === true, 10000);
  say("whiteboard-gallery-is-the-apps-own", opened === true && gallery?.gallery === true && gallery?.framed === 0, `opened ${opened}; ${JSON.stringify(gallery)}`);

  await evaluate(NEW_BOARD);
  const board = await until(() => evaluate(BOARD), (state) => state?.drawn === true, 30000);
  say("whiteboard-draws-in-the-app", board?.drawn === true && board?.framed === 0, JSON.stringify(board));
  if (!board?.drawn) return;

  // A rectangle by hand: the board's own hotkey, then a real drag on its canvas.
  const mouse = (type, x, y, extra = {}) => c.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1, ...extra });
  await mouse("mousePressed", board.x, board.y); await mouse("mouseReleased", board.x, board.y);
  for (const type of ["keyDown", "keyUp"]) await c.send("Input.dispatchKeyEvent", { type, key: "2", code: "Digit2", windowsVirtualKeyCode: 50, text: type === "keyDown" ? "2" : undefined });
  await mouse("mousePressed", board.x - 90, board.y - 50);
  for (let step = 1; step <= 6; step++) await mouse("mouseMoved", board.x - 90 + step * 30, board.y - 50 + step * 16, { buttons: 1 });
  await mouse("mouseReleased", board.x + 90, board.y + 46);
  const saved = await until(boards, (answer) => answer?.boards?.some((b) => b.title === NAME && b.elementCount >= 1), 15000);
  const kept = saved?.boards?.find((b) => b.title === NAME);
  const file = kept && api.localFolder ? join(api.localFolder, ".whiteboards", `${kept.slug}.board.json`) : "";
  // The folder is read only where this driver shares the app's filesystem (the container).
  const onDisk = file !== "" && existsSync(api.localFolder) ? existsSync(file) : null;
  say("whiteboard-saves-into-the-workspace-folder", Boolean(kept) && kept.elementCount >= 1 && onDisk !== false,
    `list ${saved?.status}; ${kept ? `${kept.elementCount} element(s), rev ${kept.rev}` : `no such board among ${JSON.stringify((saved?.boards ?? []).map((b) => [b.title, b.elementCount]))}`}; file ${onDisk === null ? "not readable from here" : onDisk ? "present" : "MISSING"}`);

  if (kept) await pictureSteps({ c, evaluate, api, say }, kept.slug, minted);

  const closeBoard = async () => {
    await evaluate(click(`button[aria-label=${JSON.stringify(`Close ${NAME}`)}]`));
    return until(() => evaluate(BOARD), (state) => state?.mounted === false, 8000);
  };
  // The gallery reads its list when it is shown, so each cycle brings it forward from the rail.
  const openBoard = async () => {
    await evaluate(OPEN_GALLERY);
    await until(() => evaluate(BOARD), (state) => state?.gallery === true, 8000);
    await evaluate(`[...document.querySelectorAll('[data-testid="whiteboard-gallery"] li > button')].find((node) => node.textContent.includes(${JSON.stringify(NAME)}))?.click()`);
    return until(() => evaluate(BOARD), (state) => state?.drawn === true, 20000);
  };
  const leftBehind = async () => {
    for (let pass = 0; pass < 3; pass++) { await c.send("HeapProfiler.collectGarbage"); await sleep(300); }
    const dom = (await c.send("Memory.getDOMCounters")).result;
    return { heapMiB: (await c.send("Runtime.getHeapUsage")).result.usedSize / 1048576, nodes: dom.nodes, listeners: dom.jsEventListeners, pss: measurePss ? appPssMiB() : null };
  };
  await closeBoard();
  const before = await leftBehind();
  let cycles = 0;
  let broke = "";
  for (; cycles < CYCLES; cycles++) {
    const shown = await openBoard();
    if (shown?.drawn !== true) { broke = `; cycle ${cycles + 1} did not open: ${JSON.stringify(shown)}`; break; }
    const gone = await closeBoard();
    if (gone?.mounted !== false) { broke = `; cycle ${cycles + 1} did not close: ${JSON.stringify(gone)}`; break; }
  }
  const after = await leftBehind();
  const perCycle = Object.fromEntries(Object.keys(SLOPE).map((key) => [key, (after[key] - before[key]) / CYCLES]));
  const within = Object.keys(SLOPE).every((key) => perCycle[key] <= SLOPE[key]);
  say("whiteboard-open-close-leak-within-slope", cycles === CYCLES && within,
    `${cycles} cycles${broke}; kept per cycle: heap ${(perCycle.heapMiB * 1024).toFixed(0)} KiB (limit ${SLOPE.heapMiB * 1024}), nodes ${perCycle.nodes.toFixed(0)} (limit ${SLOPE.nodes}), listeners ${perCycle.listeners.toFixed(1)} (limit ${SLOPE.listeners}); app PSS ${measurePss ? `${before.pss.toFixed(1)} -> ${after.pss.toFixed(1)} MiB, not judged` : "not measured here"}; Univers42/draw-engine#9`);

  await evaluate(click('button[aria-label="Close Whiteboard"]'));
  await evaluate(`[...document.querySelectorAll("body *")].find((node) => node.childElementCount === 0 && node.textContent.trim() === ${JSON.stringify(title)})?.click()`);
}
