// U16 (groot ruling machines-writes MW77): does an HTML5 drop from one app://files frame into
// another arrive in a packaged app, and can a custom MIME set at dragstart be read at drop?
// Runs against a copy somebody started with a debugging port (an installed app, like
// disk-drag-probe.mjs):
//   linux: DISPLAY/XAUTHORITY of the app's display exported, then
//          node cross-frame-drag-probe.mjs <port> <row name> [target url part]
//   mac:   node cross-frame-drag-probe.mjs <port> <row name> [target url part] <main pid>
// The source is the files frame holding a tree row named <row name>; the target is the first other
// visible files frame whose URL holds [target url part] (default: any). The probe sets the MIME
// itself in the source's dragstart and accepts it in the target's dragover (what MW69/MW73 would
// do); the app's own drop handlers in the target never see the probe's drag.
// Exit 0: the drop arrived trusted with the MIME read back; 1: measured no; 2: setup; 3: Mac in use or locked.
// U16_ALT=1 holds Alt through the drag (linux only) to see whether the drop reads it (MW78's copy).
// Caveat: one drag, one pair of frames; a drop that arrives late (after 1.5 s) reads as no.
import { execFileSync } from "node:child_process";
import { connect, call, evaluate, sleep, FILES_PAGE } from "./disk-cdp.mjs";

const MIME = "application/x-asap-drag";
const [port, rowName, targetPart = "", macPid] = process.argv.slice(2);
if (!port || !rowName) { console.log("usage: cross-frame-drag-probe.mjs <port> <row name> [target url part] [mac pid]"); process.exit(2); }
const app = connect(port);
const page = await app.appPage();
if (!page) { console.log("no app page on port", port); process.exit(2); }

const row = `[...document.querySelectorAll("[role=treeitem]")].find((n) => n.getAttribute("aria-label") === ${JSON.stringify(rowName)})`;
const frames = (await app.targets()).filter((target) => target.url.startsWith(FILES_PAGE) && target.webSocketDebuggerUrl);
let source = null;
for (const frame of frames) if (!source && await evaluate(frame, `Boolean(${row})`).catch(() => false)) source = frame;
if (!source) { console.log("no files frame holds the row", rowName); process.exit(2); }

// The frame's iframe box in the page, by the frame's id (an out-of-process frame's target id).
async function boxOf(frame) {
  const owner = await call(page, "DOM.getFrameOwner", { frameId: frame.id }).catch(() => null);
  if (!owner) return null;
  const model = await call(page, "DOM.getBoxModel", { backendNodeId: owner.backendNodeId }).catch(() => null);
  const quad = model?.model?.content;
  return quad && quad[4] > quad[0] ? { x: quad[0], y: quad[1], width: quad[4] - quad[0], height: quad[5] - quad[1] } : null;
}

let target = null;
let targetBox = null;
for (const frame of frames) {
  if (target || frame.id === source.id || !frame.url.includes(targetPart)) continue;
  const box = await boxOf(frame);
  if (box && box.width > 40 && box.height > 40) [target, targetBox] = [frame, box];
}
const sourceBox = await boxOf(source);
if (!target || !sourceBox) { console.log("no second visible files frame", JSON.stringify(frames.map((f) => f.url))); process.exit(2); }

// Every drag event the frame sees, its types, and (in the target) the MIME read at drop.
// Installed once per frame and steered by window.__u16role: a second install would run behind the
// first one's stopImmediatePropagation and record nothing.
const recorder = (role) => `(() => {
  window.__u16 = [];
  window.__u16role = ${JSON.stringify(role)};
  if (window.__u16installed) return true;
  window.__u16installed = true;
  const MIME = ${JSON.stringify(MIME)};
  const types = (e) => [...(e.dataTransfer?.types ?? [])];
  const isTarget = (e) => window.__u16role === "target" && types(e).includes(MIME);
  for (const type of ["dragstart", "dragenter", "dragover", "dragleave", "drop", "dragend"]) {
    window.addEventListener(type, (e) => {
      if (type === "dragover" && window.__u16.filter((x) => x.type === "dragover").length >= 3) return;
      window.__u16.push({ type, trusted: e.isTrusted, types: types(e), effectAllowed: e.dataTransfer?.effectAllowed, dropEffect: e.dataTransfer?.dropEffect });
    }, true);
  }
  window.addEventListener("dragstart", (e) => {
    if (window.__u16role !== "source") return;
    const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    e.dataTransfer.setData(MIME, nonce);
    window.__u16nonce = nonce;
  });
  const accept = (e) => { if (isTarget(e)) { e.preventDefault(); e.stopImmediatePropagation(); } };
  window.addEventListener("dragenter", accept, true);
  window.addEventListener("dragover", accept, true);
  window.addEventListener("drop", (e) => {
    if (!isTarget(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    window.__u16.push({ type: "read", value: e.dataTransfer.getData(MIME), alt: e.altKey });
  }, true);
  return true;
})()`;
await evaluate(source, recorder("source"));
await evaluate(target, recorder("target"));

const inSource = JSON.parse(await evaluate(source, `JSON.stringify((() => { const n = ${row}; n.scrollIntoView({ block: "nearest" }); const r = n.getBoundingClientRect(); return { x: r.x + Math.min(40, r.width / 2), y: r.y + r.height / 2 }; })())`));
const origin = JSON.parse(await evaluate(page, "JSON.stringify({ x: screenX, y: screenY + (outerHeight - innerHeight) })"));
const from = { x: Math.round(origin.x + sourceBox.x + inSource.x), y: Math.round(origin.y + sourceBox.y + inSource.y) };
const to = { x: Math.round(origin.x + targetBox.x + targetBox.width / 2), y: Math.round(origin.y + targetBox.y + targetBox.height / 2) };

function linuxDrag() {
  const xdo = (...args) => execFileSync("xdotool", args.map(String));
  xdo("mousemove", from.x, from.y);
  execFileSync("sleep", ["0.15"]);
  if (process.env.U16_ALT === "1") xdo("keydown", "alt");
  xdo("mousedown", 1);
  const steps = 24;
  for (let i = 1; i <= steps; i += 1) {
    xdo("mousemove", Math.round(from.x + ((to.x - from.x) * i) / steps), Math.round(from.y + ((to.y - from.y) * i) / steps));
    execFileSync("sleep", ["0.04"]);
  }
  execFileSync("sleep", ["0.3"]);
  xdo("mouseup", 1);
  if (process.env.U16_ALT === "1") xdo("keyup", "alt");
}

function macDrag() {
  // A locked session sends CGEventPost to the lock screen: no window gets the drag and it reads as "U16 no".
  if (/"CGSSessionScreenIsLocked"=Yes/.test(execFileSync("ioreg", ["-n", "Root", "-d1"], { encoding: "utf8" }))) { console.log("SKIP the Mac screen is locked; not taking the pointer"); process.exit(3); }
  const idle = Math.floor(Number(/"HIDIdleTime" = (\d+)/.exec(execFileSync("ioreg", ["-c", "IOHIDSystem"], { encoding: "utf8" }))?.[1] ?? 0) / 1e9);
  if (idle < 20) { console.log(`SKIP the Mac is in use (idle ${idle} s); not taking the pointer`); process.exit(3); }
  execFileSync("osascript", ["-e", `tell application "System Events" to set frontmost of (first process whose unix id is ${Number(macPid)}) to true`]);
  execFileSync("sleep", ["0.8"]);
  execFileSync("osascript", ["-l", "JavaScript", new URL("./mac-pointer-drag.js", import.meta.url).pathname, from.x, from.y, to.x, to.y].map(String));
}

console.log("source", source.url, "target", target.url, "drag", JSON.stringify(from), "->", JSON.stringify(to));
if (process.platform === "darwin") {
  if (!macPid) { console.log("the Mac needs the app's main pid"); process.exit(2); }
  macDrag();
} else linuxDrag();
await sleep(1500);

const browser = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const sent = await evaluate(source, "JSON.stringify({ nonce: window.__u16nonce ?? null, log: window.__u16 })").then(JSON.parse);
const seen = await evaluate(target, "JSON.stringify(window.__u16)").then(JSON.parse);
const drop = seen.find((event) => event.type === "drop");
const read = seen.find((event) => event.type === "read");
const verdict = {
  os: process.platform, browser: browser.Browser, userAgent: browser["User-Agent"],
  dragstart: sent.log.some((event) => event.type === "dragstart"),
  drop: Boolean(drop), trusted: drop?.trusted === true, typesAtDrop: drop?.types ?? null,
  mimeRead: Boolean(sent.nonce) && read?.value === sent.nonce,
};
console.log("source saw", JSON.stringify(sent.log));
console.log("target saw", JSON.stringify(seen));
console.log("U16", JSON.stringify(verdict));
process.exit(verdict.drop && verdict.trusted && verdict.mimeRead ? 0 : 1);
