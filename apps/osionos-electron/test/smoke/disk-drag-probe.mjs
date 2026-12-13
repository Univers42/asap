// The packaged measurement for a drag out of the This computer tree (groot ADR 0099 amendment E,
// U9 and LF69). Run ON the Mac showing the test copy, its window not minimized:
//   node disk-drag-probe.mjs <debug port> <the copy's main pid> <row text> <"pane" | a folder row's text>
// It makes one real pointer drag (mac-pointer-drag.js, about 1.5 s) from the row to the pane or the
// folder row, then prints what each document saw. It takes the pointer, so it skips when the Mac
// was used in the last 20 s.
import { execFileSync } from "node:child_process";
import { connect, evaluate, sleep, FILES_PAGE } from "./disk-cdp.mjs";
const [port, pid, rowText, target] = process.argv.slice(2);
const app = connect(port);
const page = await app.appPage();
let tree = null;
for (const f of await app.filesFrames()) if (await evaluate(f, "Boolean(document.querySelector('[role=tree]'))")) tree = f;
const idle = Math.floor(Number(/"HIDIdleTime" = (\d+)/.exec(execFileSync("ioreg", ["-c", "IOHIDSystem"], { encoding: "utf8" }))?.[1] ?? 0) / 1e9);
if (idle < 20) { console.log(`SKIP the Mac is in use (idle ${idle} s); not taking the pointer`); process.exit(3); }
execFileSync("osascript", ["-e", `tell application "System Events" to set frontmost of (first process whose unix id is ${Number(pid)}) to true`]);
await sleep(800);
const REC = `(() => { window.__dnd = []; for (const t of ["pointerdown","pointerup","mousedown","dragstart","dragenter","dragover","drop","dragend"]) window.addEventListener(t, (e) => { if (t === "dragover" && window.__dnd.filter((x) => x.startsWith("dragover")).length > 2) return; window.__dnd.push(t + ":" + e.isTrusted + ":" + [...(e.dataTransfer?.types ?? [])].join("+") + ":" + (t === "drop" || t === "dragstart" ? [...(e.dataTransfer?.types ?? [])].map((x) => e.dataTransfer.getData(x)).join("|").slice(0, 80) : "")); }, true); })()`;
await evaluate(page, REC);
for (const f of await app.filesFrames()) await evaluate(f, REC);
const origin = JSON.parse(await evaluate(page, `JSON.stringify({ x: screenX, y: screenY + (outerHeight - innerHeight), dpr: devicePixelRatio })`));
const frameRect = JSON.parse(await evaluate(page, `JSON.stringify((() => { const f = [...document.querySelectorAll("iframe")].find((x) => x.src === ${JSON.stringify(FILES_PAGE)} && x.closest("aside")); const r = f.getBoundingClientRect(); return { x: r.left, y: r.top }; })())`));
const rowAt = async (text) => JSON.parse(await evaluate(tree, `JSON.stringify((() => { const n = [...document.querySelectorAll("[role=treeitem]")].find((x) => x.textContent.trim() === ${JSON.stringify(text)}); if (!n) return null; n.scrollIntoView({ block: "center" }); const r = n.getBoundingClientRect(); return { x: r.left + Math.min(60, r.width / 2), y: r.top + r.height / 2 }; })())`));
const from = await rowAt(rowText);
if (!from) { console.log("no row", rowText); process.exit(2); }
let to;
if (target === "pane") to = JSON.parse(await evaluate(page, `JSON.stringify((() => { const r = document.querySelector("[data-osio-pane]").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })())`));
else { const r = await rowAt(target); if (!r) { console.log("no row", target); process.exit(2); } to = { x: frameRect.x + r.x, y: frameRect.y + r.y }; }
const p1 = { x: origin.x + frameRect.x + from.x, y: origin.y + frameRect.y + from.y };
const p2 = { x: origin.x + to.x, y: origin.y + to.y };
console.log("drag", JSON.stringify(p1), "->", JSON.stringify(p2), "origin", JSON.stringify(origin));
execFileSync("osascript", ["-l", "JavaScript", new URL("./mac-pointer-drag.js", import.meta.url).pathname, String(p1.x), String(p1.y), String(p2.x), String(p2.y)]);
await sleep(1200);
console.log("app page saw", await evaluate(page, "JSON.stringify(window.__dnd)"));
for (const f of await app.filesFrames()) console.log("frame", await evaluate(f, "(document.querySelector('[role=tree]') ? 'tree' : 'pane') + ' saw ' + JSON.stringify(window.__dnd)"));
console.log("tree notice", await evaluate(tree, "JSON.stringify([...document.querySelectorAll('[role=status],[role=alert]')].map((n) => n.textContent.slice(0, 140)))"));
process.exit(0);
