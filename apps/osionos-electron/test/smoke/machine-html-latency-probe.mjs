// Spike S1 (groot ADR 0113 amendment, ruling BF31–BF42): how long does a machine HTML page with
// its relative assets take to load in the web tab, and how long does an Explorer listing of the
// same machine take while that load runs? Runs against a copy somebody started with a debugging
// port and a machine attached (an installed app, like disk-drag-probe.mjs):
//   node machine-html-latency-probe.mjs <port> <page row rel> <folder row rel> [listing delay ms]
// <page row rel> is the data-rel of the page's row in the machine's Explorer tree (shown, not
// opened yet); <folder row rel> is a collapsed folder of the same machine that was never opened in
// this run, so its listing is a real read. The listing is asked [listing delay ms] (default 500)
// after the page row is clicked.
// Exit 0: load <= 15 s and listing <= 2 s (S1 passes); 1: measured, over a bound; 2: setup.
// Caveat: the load time is the page's own loadEventEnd on the app's clock, from the click; an asset
// that never answers makes the load wait for BF37's 60 s and reads as over the bound, not absent.
// Caveat: the listing time is click-to-first-child-row in the tree, polled every 25 ms, so it is
// late by up to one poll plus one paint; a folder already listed earlier answers from the tree's
// cache and reads as fast.
// Caveat: round trips per asset are not visible from a renderer; the count here is resources
// loaded, and BF38 bounds each at realpath, open, fstat, READs, close and a second realpath.
import { connect, evaluate, sleep, FILES_PAGE } from "./disk-cdp.mjs";

const LOAD_BOUND_MS = 15_000;
const LISTING_BOUND_MS = 2_000;
const [port, pageRel, folderRel, delayArg = "500"] = process.argv.slice(2);
if (!port || !pageRel || !folderRel) {
  console.log("usage: machine-html-latency-probe.mjs <port> <page row rel> <folder row rel> [listing delay ms]");
  process.exit(2);
}
const app = connect(port);
const rowOf = (rel) => `document.querySelector(${JSON.stringify(`[role=treeitem][data-rel="${rel}"]`)})`;

let tree = null;
// A machine's tree is its own frame, app://files/index.html?machine=<id>; filesFrames() keeps only
// this computer's, so the probe once found no machine rows at all (S1, 2026-12-15).
const treeFrames = (await app.targets()).filter((t) => t.url === FILES_PAGE || t.url.startsWith(`${FILES_PAGE}?`));
for (const frame of treeFrames) {
  const holds = await evaluate(frame, `Boolean(${rowOf(pageRel)}) && Boolean(${rowOf(folderRel)})`).catch(() => false);
  if (holds && !tree) tree = frame;
}
if (!tree) { console.log(`no ${FILES_PAGE} frame shows both rows`, pageRel, folderRel); process.exit(2); }
if (await evaluate(tree, `${rowOf(folderRel)}.getAttribute("aria-expanded")`) === "true") {
  console.log("the folder row is already expanded; pick one never opened in this run"); process.exit(2);
}

const name = pageRel.split("/").pop();
const seen = new Set((await app.targets()).map((target) => target.id));
const clickAt = await evaluate(tree, `(() => {
  ${rowOf(pageRel)}.firstElementChild.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true, cancelable: true }));
  return Date.now();
})()`);

// The listing: a click on the folder's row, then the first row under it, timed inside the frame.
await sleep(Number(delayArg));
const listing = evaluate(tree, `(async () => {
  const start = Date.now();
  ${rowOf(folderRel)}.firstElementChild.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true, cancelable: true }));
  const child = ${JSON.stringify(`[role=treeitem][data-rel^="${folderRel}/"]`)};
  while (!document.querySelector(child)) {
    if (Date.now() - start > 30_000) return { ms: null };
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return { ms: Date.now() - start };
})()`);

let view = null;
for (const end = Date.now() + 15_000; !view && Date.now() < end; await sleep(100)) {
  view = (await app.targets()).find((t) => t.type === "page" && !seen.has(t.id) && t.url.startsWith("asap-preview://") && t.url.endsWith(`/${encodeURIComponent(name)}`));
}
if (!view) { console.log("the web tab never showed", name); process.exit(2); }
let load = null;
for (const end = Date.now() + 90_000; !load && Date.now() < end; await sleep(100)) {
  load = await evaluate(view, `(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    if (!nav || !nav.loadEventEnd) return null;
    // The web tab is an opaque origin (LP1 sandbox): Resource Timing stays empty there, so the
    // assets are counted from the document. Caveat: a background-image or @import is not counted.
    const images = [...document.images];
    const fonts = [...document.fonts];
    return { loadedAt: performance.timeOrigin + nav.loadEventEnd,
      assets: { images: images.length, imagesFailed: images.filter((i) => !i.naturalWidth).length,
        stylesheets: document.styleSheets.length, scripts: document.scripts.length,
        fonts: fonts.length, fontsFailed: fonts.filter((f) => f.status === "error").length } };
  })()`).catch(() => null);
}
const listed = await listing;
if (!load) { console.log("no load event within 90 s"); process.exit(1); }

const loadMs = Math.round(load.loadedAt - clickAt);
console.log(JSON.stringify({ page: pageRel, assets: load.assets,
  loadMs, listingMs: listed.ms, listingDelayMs: Number(delayArg) }));
const pass = loadMs <= LOAD_BOUND_MS && listed.ms !== null && listed.ms <= LISTING_BOUND_MS;
console.log(`${pass ? "PASS" : "FAIL"} S1 load ${loadMs} ms (<= ${LOAD_BOUND_MS}), listing ${listed.ms ?? "none"} ms (<= ${LISTING_BOUND_MS})`);
process.exit(pass ? 0 : 1);
