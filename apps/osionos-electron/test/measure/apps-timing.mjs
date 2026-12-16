// Page-side response time of the Apps desktop interactions in an installed ASAP Local, through
// its debugging port, with real input events (the owner's rule: no interaction above 20 ms).
// Run by hand: node test/measure/apps-timing.mjs PORT [RUNS]   (asap#279)
// Needs a look copy with the sample app added and its tab open (apps-look.mjs with LOOK_STOP=open),
// so the strip holds a Home tab on the Apps desktop and the app's tab.
// Two clocks per interaction, both from the mouse press: "dom" is when the page has committed the
// change (a MutationObserver sees it), "frame" is the next animation frame after that, the first
// one that can paint it.
// Caveat: CDP input is dispatched, not a hardware event, and nothing here measures the screen: OS
// input latency, the compositor and, for an app's tab, the native view's own show (measured in
// main, ruling apps-os AO2) are not in these numbers. On Xvfb a frame is software-rendered.
const [port, runsArg = "30"] = process.argv.slice(2);
const RUNS = Number(runsArg);
// Runs that are made and not counted (ruling apps-os AO40): the first pays for lazy chunks, the
// next few for caches still filling.
const WARMUP = 5;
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
const p95 = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)]; };
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const centre = (find) => value(`(() => { const el = ${find}; if (!el) return null; const r = el.getBoundingClientRect(); return r.width ? [r.x + r.width / 2, r.y + r.height / 2] : null; })()`);
const press = async ([x, y]) => {
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
};

// Arms the page: the next mouse press starts the clock, `done` (a page expression) stops it.
const arm = (done) => value(`(() => { globalThis.__timing = new Promise((resolve) => {
  addEventListener("mousedown", () => {
    const t0 = performance.now();
    const seen = () => { if (!(${done})) return false; const dom = performance.now() - t0; observer.disconnect(); requestAnimationFrame(() => resolve({ dom, frame: performance.now() - t0 })); return true; };
    const observer = new MutationObserver(seen);
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true });
    seen();
    setTimeout(() => { observer.disconnect(); resolve(null); }, 3000);
  }, { capture: true, once: true });
}); })()`);

const DESKTOP = `document.querySelector('section[aria-label="Apps desktop"]')`;
const tabOf = (name) => `[...document.querySelectorAll('[title^=${JSON.stringify(name)}]')].find((el) => el.querySelector('[title="Close tab"]'))`;
// A kept tab's page stays in the document while another tab shows, so "shown" is the strip's mark.
const active = (name) => `Boolean((${tabOf(name)})?.hasAttribute("data-active"))`;
const ADD = `[...(${DESKTOP}?.querySelectorAll("button") ?? [])].find((b) => b.textContent.trim() === "Add app")`;
const CANCEL = `[...(document.querySelector('[role="dialog"]')?.querySelectorAll("button") ?? [])].find((b) => b.textContent.trim() === "Cancel")`;

// Each interaction: where to press, what the page shows when it has answered, how to get back.
const interactions = [
  { name: "switch to the open app's tab", at: tabOf("Sample app"), done: active("Sample app"), back: tabOf("Home"), settled: active("Home") },
  { name: "switch back to the Apps desktop", before: tabOf("Sample app"), ready: active("Sample app"), at: tabOf("Home"), done: `${active("Home")} && ${DESKTOP}?.checkVisibility()` },
  { name: "open the Add app sheet", at: ADD, done: `!!document.querySelector('[role="dialog"] input[name="custom-app-address"]')`, back: CANCEL, settled: `!document.querySelector('[role="dialog"]')` },
];
const until = async (expression, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await value(expression)) return true; await pause(50); } return false; };

let worst = 0;
for (const step of interactions) {
  const samples = [];
  for (let run = 0; run < WARMUP + RUNS; run += 1) {
    if (step.before) { await press(await centre(step.before)); await until(step.ready); await pause(250); }
    const at = await centre(step.at);
    if (!at) { console.log(`SKIP ${step.name} — its control is not on the page`); break; }
    await arm(step.done);
    await press(at);
    const sample = await value("globalThis.__timing");
    // An interaction the page never answered counts as its 3 s wait, so it cannot hide.
    if (run >= WARMUP) samples.push(sample ?? { dom: 3000, frame: 3000 });
    await pause(250);
    if (step.back) { await press(await centre(step.back)); await until(step.settled); await pause(250); }
  }
  if (samples.length === 0) continue;
  const dom = samples.map((s) => s.dom);
  const frame = samples.map((s) => s.frame);
  worst = Math.max(worst, p95(dom));
  console.log(`${step.name}: dom median ${median(dom).toFixed(1)} p95 ${p95(dom).toFixed(1)} ms; next frame median ${median(frame).toFixed(1)} p95 ${p95(frame).toFixed(1)} ms (n=${samples.length})`);
}
console.log(worst <= 20 ? `page side: every p95 to a committed change is within 20 ms (worst ${worst.toFixed(1)})` : `page side: worst p95 to a committed change is ${worst.toFixed(1)} ms, above 20`);
process.exit(worst <= 20 ? 0 : 1);
