// The whiteboard in the files edition: the rail's Whiteboard opens the app's own gallery, a new
// board is drawn by the app itself (no frame onto a service), a rectangle drawn with real pointer
// input is saved as a file in the workspace folder, and a closed board gives its memory back
// (ruling embedded-brain-board LF1).
// Caveat: "gives back" is two readings, one after WARM opens and closes (the drawing library, its
// engine and the page's compiled code settle in the first ones) and one after CYCLES more, each
// after forced collections: fewer DOM nodes are left than one board holds (NODES_SPARE), and the
// heap and the listeners stay under KEPT a cycle. Measured on the engine that releases its canvas
// on destroy (Univers42/draw-engine#10): between two readings the nodes moved by 0 to 154 (the
// page's own state, not a slope), with 10 to 43 KiB of heap and 4 listeners a cycle; before it,
// 375 nodes, 117 KiB and 12.6 listeners a cycle. The 4 listeners are a known remainder with no
// node behind them (Univers42/hydrawn#36). A leak smaller than one board in twenty cycles reads
// PASS. If the heap figure fails on a slow machine, WARM is what moves, never KEPT. The step does
// not see the engine's own wasm memory, which is outside the heap figure: a large board's cost
// is `native-smoke.sh board-memory` (ruling LF2). PSS is printed and not judged: it moved by
// 60 MiB between rounds with nothing changed.
// The board's picture, and who may send it, is files-steps-board-picture.mjs.
// WHY it opens the page again: the steps after this one press at points in the page's own layout.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pictureSteps } from "./files-steps-board-picture.mjs";
import { pssByProcess, sleep } from "./smoke-cdp.mjs";

const WARM = 5;
const CYCLES = 20;
const KEPT = { heapMiB: 0.05, listeners: 5 };
const NODES_SPARE = 300;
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
const OPEN_CARD = `(() => {
  const card = [...document.querySelectorAll('[data-testid="whiteboard-gallery"] li > button')].find((node) => node.textContent.includes(${JSON.stringify(NAME)}));
  card?.click();
  return Boolean(card);
})()`;
const BOARD = `(() => {
  const host = document.querySelector('[data-testid="whiteboard-inprocess"]');
  const canvas = host?.shadowRoot?.querySelector("canvas");
  const box = canvas?.getBoundingClientRect();
  return { mounted: Boolean(host), drawn: Boolean(canvas && box.width > 100 && box.height > 100), x: box ? box.left + box.width / 2 : 0, y: box ? box.top + box.height / 2 : 0,
    framed: [...document.querySelectorAll("iframe")].filter((frame) => !frame.src.startsWith("app://")).length, gallery: Boolean(document.querySelector('[data-testid="whiteboard-gallery"]')) };
})()`;

// A stretch of canvas nothing covers. The board's bars float over its canvas and move with the
// pane's width (a 475 px pane beside a split editor, which is what the steps before this one
// leave, gets the phone layout: a dock at the bottom), and a drag begun on a bar draws nothing.
const BARE_SPAN = `(() => {
  const host = document.querySelector('[data-testid="whiteboard-inprocess"]');
  const box = host?.shadowRoot?.querySelector("canvas")?.getBoundingClientRect();
  if (!box) return null;
  const bare = (x, y) => document.elementFromPoint(x, y) === host && host.shadowRoot.elementFromPoint(x, y)?.tagName === "CANVAS";
  for (const across of [0.55, 0.65, 0.45, 0.35]) for (const down of [0.35, 0.5, 0.2]) {
    const from = { x: box.left + box.width * across, y: box.top + box.height * down };
    const to = { x: from.x + Math.min(180, box.width * 0.3), y: from.y + Math.min(96, box.height * 0.25) };
    if (bare(from.x, from.y) && bare(to.x, to.y)) return { from, to };
  }
  return null;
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

// WARM opens and closes, then CYCLES more between two readings taken after forced collections.
async function closedBoardGivesBack({ c, say, measurePss }, openBoard, closeBoard) {
  const leftBehind = async () => {
    for (let pass = 0; pass < 3; pass++) { await c.send("HeapProfiler.collectGarbage"); await sleep(300); }
    const dom = (await c.send("Memory.getDOMCounters")).result;
    return { heapMiB: (await c.send("Runtime.getHeapUsage")).result.usedSize / 1048576, nodes: dom.nodes, listeners: dom.jsEventListeners, pss: measurePss ? appPssMiB() : null };
  };
  await closeBoard();
  let before = null;
  let cycles = 0;
  let broke = "";
  for (; cycles < WARM + CYCLES; cycles++) {
    if (cycles === WARM) before = await leftBehind();
    const shown = await openBoard();
    if (shown?.drawn !== true) { broke = `; cycle ${cycles + 1} did not open: ${JSON.stringify(shown)}`; break; }
    const gone = await closeBoard();
    if (gone?.mounted !== false) { broke = `; cycle ${cycles + 1} did not close: ${JSON.stringify(gone)}`; break; }
  }
  const after = await leftBehind();
  before ??= after;
  const perCycle = Object.fromEntries(Object.keys(KEPT).map((key) => [key, (after[key] - before[key]) / CYCLES]));
  const nodesBack = after.nodes - before.nodes < NODES_SPARE;
  say("whiteboard-closed-board-gives-memory-back", cycles === WARM + CYCLES && nodesBack && Object.keys(KEPT).every((key) => perCycle[key] <= KEPT[key]),
    `${cycles} cycles, ${WARM} of them warm${broke}; nodes ${before.nodes} -> ${after.nodes} (limit +${NODES_SPARE}); kept per cycle: heap ${(perCycle.heapMiB * 1024).toFixed(0)} KiB (limit ${KEPT.heapMiB * 1024}), listeners ${perCycle.listeners.toFixed(1)} (limit ${KEPT.listeners}); app PSS ${measurePss ? `${before.pss.toFixed(1)} -> ${after.pss.toFixed(1)} MiB, not judged` : "not measured here"}`);
}

// c is the CDP session of the app page; evaluate(expression) runs in it; api is the signed-in session.
export async function stepsBoard({ c, evaluate, api, title, say, measurePss = true }) {
  // One board token for every poll: the token route's bucket is a burst of 30, then one every 5 s.
  const minted = await evaluate(`(async () => (await (await fetch("/api/whiteboard/token", { method: "POST", headers: { authorization: "Bearer " + ${JSON.stringify(api.token)}, "content-type": "application/json" }, body: "{}" })).json()).token ?? null)()`);
  const boards = async () => evaluate(`(async () => {
    const listed = await fetch("/api/whiteboard/v1/boards?workspaceId=" + ${JSON.stringify(api.workspaceId)}, { headers: { authorization: "Bearer " + ${JSON.stringify(minted)} } });
    return { status: listed.status, boards: (await listed.json()).boards ?? [] };
  })()`);

  // What the board API answered during this step, for a failure to say where the board went.
  const from = c.events.length;
  const answers = () => {
    const tally = {};
    for (const event of c.events.slice(from)) {
      const failed = event.method === "Network.loadingFailed" ? event.params : null;
      const url = failed ? failed.request?.url ?? "" : event.method === "Network.responseReceived" ? event.params.response.url : "";
      if (!url.includes("/api/whiteboard")) continue;
      const line = `${failed ? failed.errorText : event.params.response.status} ${url.split("/api/whiteboard")[1]}`;
      tally[line] = (tally[line] ?? 0) + 1;
    }
    return JSON.stringify(tally);
  };

  const opened = await evaluate(OPEN_GALLERY);
  const gallery = await until(() => evaluate(BOARD), (state) => state?.gallery === true, 10000);
  say("whiteboard-gallery-is-the-apps-own", opened === true && gallery?.gallery === true && gallery?.framed === 0, `opened ${opened}; ${JSON.stringify(gallery)}`);

  await evaluate(NEW_BOARD);
  const board = await until(() => evaluate(BOARD), (state) => state?.drawn === true, 30000);
  say("whiteboard-draws-in-the-app", board?.drawn === true && board?.framed === 0, JSON.stringify(board));
  if (!board?.drawn) return {};

  // A rectangle by hand: the board's own hotkey, then a real drag on its canvas.
  const mouse = (type, x, y, extra = {}) => c.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1, ...extra });
  await mouse("mousePressed", board.x, board.y); await mouse("mouseReleased", board.x, board.y);
  for (const type of ["keyDown", "keyUp"]) await c.send("Input.dispatchKeyEvent", { type, key: "2", code: "Digit2", windowsVirtualKeyCode: 50, text: type === "keyDown" ? "2" : undefined });
  const span = await until(() => evaluate(BARE_SPAN), Boolean, 3000);
  if (!span) { say("whiteboard-saves-into-the-workspace-folder", false, "no bare stretch of canvas to draw on"); return {}; }
  await mouse("mousePressed", span.from.x, span.from.y);
  for (let step = 1; step <= 6; step++) await mouse("mouseMoved", span.from.x + ((span.to.x - span.from.x) * step) / 6, span.from.y + ((span.to.y - span.from.y) * step) / 6, { buttons: 1 });
  await mouse("mouseReleased", span.to.x, span.to.y);
  const saved = await until(boards, (answer) => answer?.boards?.some((b) => b.title === NAME && b.elementCount >= 1), 15000);
  const kept = saved?.boards?.find((b) => b.title === NAME);
  const file = kept && api.localFolder ? join(api.localFolder, ".whiteboards", `${kept.slug}.board.json`) : "";
  // The folder is read only where this driver shares the app's filesystem (the container).
  const onDisk = file !== "" && existsSync(api.localFolder) ? existsSync(file) : null;
  say("whiteboard-saves-into-the-workspace-folder", Boolean(kept) && kept.elementCount >= 1 && onDisk !== false,
    `list ${saved?.status}; ${kept ? `${kept.elementCount} element(s), rev ${kept.rev}` : `no such board among ${JSON.stringify((saved?.boards ?? []).map((b) => [b.title, b.elementCount]))}; the board API answered ${answers()}`}; file ${onDisk === null ? "not readable from here" : onDisk ? "present" : "MISSING"}`);

  // The board's own picture, which the drawing library saves a few seconds after the stroke. Its
  // 204 also reads as a canceled load (files-steps-board-picture.mjs): the smoke's error list
  // drops that one line only when the list here says the picture was kept.
  const pictured = kept ? await until(boards, (answer) => Boolean(answer?.boards?.find((b) => b.slug === kept.slug)?.thumbnailAt), 20000) : null;
  const ownPictureKept = Boolean(pictured?.boards?.find((b) => b.slug === kept?.slug)?.thumbnailAt);
  say("whiteboard-keeps-its-own-picture", ownPictureKept, kept ? `the list dates the picture ${pictured?.boards?.find((b) => b.slug === kept.slug)?.thumbnailAt ?? "never"}` : "no board to picture");
  if (kept) await pictureSteps({ c, evaluate, api, say }, kept.slug, minted);

  const closeBoard = async () => {
    await evaluate(click(`button[aria-label=${JSON.stringify(`Close ${NAME}`)}]`));
    return until(() => evaluate(BOARD), (state) => state?.mounted === false, 8000);
  };
  // The gallery reads its list when it is shown, so each cycle brings it forward from the rail;
  // the card is there once that list has arrived.
  const openBoard = async () => {
    await evaluate(OPEN_GALLERY);
    await until(() => evaluate(BOARD), (state) => state?.gallery === true, 8000);
    await until(() => evaluate(OPEN_CARD), (pressed) => pressed === true, 8000);
    return until(() => evaluate(BOARD), (state) => state?.drawn === true, 20000);
  };
  await closedBoardGivesBack({ c, say, measurePss }, openBoard, closeBoard);

  await evaluate(click('button[aria-label="Close Whiteboard"]'));
  await evaluate(`[...document.querySelectorAll("body *")].find((node) => node.childElementCount === 0 && node.textContent.trim() === ${JSON.stringify(title)})?.click()`);
  return { slug: kept?.slug, ownPictureKept };
}
