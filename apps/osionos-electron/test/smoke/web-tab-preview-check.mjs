// The web tab's local preview (groot ADR 0112, LP24) in the real app: a folder of its own is
// granted as a "This computer" root (the tour's workspace is ASAP's own folder, which a root may
// never be), the files frame mints a token through its fs op, the app page opens it with
// openPreview, and the checks run inside the view's own target. A loopback node:http server is
// the target of the page's probe; its request log is the evidence that nothing arrived.
// Caveat: the kit's root and wait caveats apply (web-tab-preview-kit.mjs).
import { createServer } from "node:http";
import { cdp, sleep } from "./smoke-cdp.mjs";
import { allTargets, bridge, evaluator, grantFolder, mint, openPreview, waitFor } from "./web-tab-preview-kit.mjs";
import { CLICK_CHECKS, checkExplorerClicks } from "./web-tab-open-click-check.mjs";
import { E1_CHECKS, e1Files, probeE1 } from "./web-tab-preview-e1.mjs";
import { E2_CHECKS, E2_FILE, checkLiveReload, e2Files } from "./web-tab-preview-e2.mjs";

const VIEWER = "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/";
const HTML_TAB = "smoke-preview-html";
const PDF_TAB = "smoke-preview-pdf";
const E1_TAB = "smoke-preview-e1";
const E2_TAB = "smoke-preview-e2";
const TABS = [HTML_TAB, PDF_TAB, E1_TAB, E2_TAB];
export const PREVIEW_CHECKS = ["web-tab-preview-mints", "web-tab-preview-opens", "web-tab-preview-opaque-origin",
  "web-tab-preview-cannot-reach-loopback", "web-tab-preview-pdf-viewer", "web-tab-preview-open-refuses-token", ...E1_CHECKS, ...E2_CHECKS, ...CLICK_CHECKS];
const PAGE = `<!doctype html><title>preview page</title><link rel=stylesheet href="style.css">
<p id=p>a local page</p><script src="page.js"></script>`;

// A one-page PDF with a valid xref table, so the viewer counts its pages.
function pdf(text) {
  const parts = ["%PDF-1.4\n"];
  const offsets = [];
  const size = () => parts.reduce((n, p) => n + Buffer.byteLength(p), 0);
  const add = (body) => { offsets.push(size()); parts.push(body); };
  const content = `BT /F1 48 Tf 72 680 Td (${text}) Tj ET`;
  add("1 0 obj <</Type/Catalog/Pages 2 0 R>> endobj\n");
  add("2 0 obj <</Type/Pages/Kids[3 0 R]/Count 1>> endobj\n");
  add("3 0 obj <</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>> endobj\n");
  add(`4 0 obj <</Length ${content.length}>> stream\n${content}\nendstream endobj\n`);
  add("5 0 obj <</Type/Font/Subtype/Type1/BaseFont/Helvetica>> endobj\n");
  const at = size();
  parts.push(`xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer <</Size 6/Root 1 0 R>>\nstartxref\n${at}\n%%EOF\n`);
  return parts.join("");
}

const FILES = { "page.html": PAGE, "style.css": "#p { color: rgb(1, 2, 3); }\n", "page.js": "window.scriptRan = true;\n",
  "sibling.txt": "a sibling the page may not read\n", "doc.pdf": pdf("preview"), "UPPER.PDF": pdf("upper"), "enter.pdf": pdf("enter") };

function loopServer(seen) {
  const server = createServer((req, res) => { seen.push(req.url); res.writeHead(200, { "access-control-allow-origin": "*" }).end("loopback"); });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

// LP3: the page runs as an opaque origin that keeps its relative loads; LP17: it reaches no loopback.
async function probeHtml(ctx, target, port, seen) {
  const view = cdp(target.webSocketDebuggerUrl);
  await view.ready;
  try {
    // The page's own element, not readyState alone: the target can still hold a blank document that is
    // already "complete" (release run 49812278842, Linux: getElementById("p") was null).
    await waitFor(() => evaluator(view)(`document.readyState === "complete" && Boolean(document.getElementById("p"))`), 10000);
    const got = await evaluator(view)(`(async () => {
      const settle = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r("no answer in 5 s"), 5000))]);
      let storage; try { localStorage.length; storage = "readable"; } catch (e) { storage = e.name; }
      return { origin: self.origin, storage, script: window.scriptRan === true,
        color: getComputedStyle(document.getElementById("p")).color,
        sibling: await settle(fetch("sibling.txt").then((r) => "answered " + r.status, () => "rejected")),
        loopback: await settle(fetch("http://127.0.0.1:${port}/preview").then((r) => "answered " + r.status, () => "rejected")) };
    })()`);
    await sleep(2000);
    const opaque = got?.origin === "null" && got.storage === "SecurityError" && got.sibling === "rejected" && got.script && got.color === "rgb(1, 2, 3)";
    ctx.say(Boolean(opaque), "web-tab-preview-opaque-origin", JSON.stringify(got));
    ctx.say(got?.loopback === "rejected" && seen.length === 0, "web-tab-preview-cannot-reach-loopback", `page ${got?.loopback}, server saw ${JSON.stringify(seen)}`);
  } finally { view.close(); }
}

async function probePdf(ctx, url) {
  const { answer, target } = await openPreview(ctx, PDF_TAB, url);
  const viewer = await waitFor(async () => (await allTargets()).find((t) => t.url.startsWith(VIEWER)), 15000);
  ctx.say(answer?.ok === true && Boolean(target) && Boolean(viewer), "web-tab-preview-pdf-viewer", `answer ${JSON.stringify(answer)}, viewer target ${viewer?.url ?? "none"}`);
}

async function run(ctx, dir) {
  const minted = await mint(["page.html", "doc.pdf", "e1.html", E2_FILE]);
  const htmlUrl = minted?.["page.html"]?.url;
  const pdfUrl = minted?.["doc.pdf"]?.url;
  const shape = /^asap-preview:\/\/p[a-z2-7]{26}\//;
  ctx.say(shape.test(htmlUrl ?? "") && shape.test(pdfUrl ?? ""), "web-tab-preview-mints", `${JSON.stringify(minted)} for ${dir}`);
  if (!htmlUrl || !pdfUrl) throw new Error("no preview url minted");
  const refused = await ctx.inApp(bridge("open", HTML_TAB, htmlUrl));
  ctx.say(refused?.ok === false && refused.reason === "refused-scheme", "web-tab-preview-open-refuses-token", JSON.stringify(refused));
  const { answer, target } = await openPreview(ctx, HTML_TAB, htmlUrl);
  ctx.say(answer?.ok === true && answer.url === htmlUrl && Boolean(target), "web-tab-preview-opens", `answer ${JSON.stringify(answer)}, target ${target?.url ?? "none"}`);
  if (target) {
    const seen = [];
    const server = await loopServer(seen);
    try { await probeHtml(ctx, target, server.address().port, seen); } finally { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
  }
  await probePdf(ctx, pdfUrl);
  for (const tab of [HTML_TAB, PDF_TAB]) await ctx.inApp(bridge("close", tab)).catch(() => {});
  const e1 = await openPreview(ctx, E1_TAB, minted?.["e1.html"]?.url);
  if (!e1.target) throw new Error(`the E1 page did not open: ${JSON.stringify(e1.answer)}`);
  await probeE1(ctx, e1.target);
  // The clicks open tabs of their own: the direct ones close first, so the views stay under ADR 0111's 6.
  await ctx.inApp(bridge("close", E1_TAB)).catch(() => {});
  await checkLiveReload(ctx, E2_TAB, minted?.[E2_FILE]?.url, dir);
  await ctx.inApp(bridge("close", E2_TAB)).catch(() => {});
  await checkExplorerClicks(ctx);
}

/** Runs the preview checks; verdicts go through `verdict`, SKIP lines come back for the caller to push. */
export async function checkWebTabPreview(verdict, app) {
  const ctx = { inApp: evaluator(app), done: new Set(), lines: [] };
  ctx.say = (ok, name, evidence) => { ctx.done.add(name); verdict(ok, name, evidence); };
  const offered = await ctx.inApp(`typeof window.osionosDesktop?.browser?.openPreview === "function"`);
  let reason = offered === true ? "not reached: an earlier step failed" : "the page has no web tab (see web-tab-offered)";
  if (offered === true) {
    let granted = null;
    try {
      granted = grantFolder({ ...FILES, ...e1Files(), ...e2Files() });
      await run(ctx, granted.dir);
    } catch (error) { verdict(false, "web-tab-preview-check", error.message); reason = error.message; } finally {
      for (const tab of TABS) await ctx.inApp(bridge("close", tab)).catch(() => {});
      granted?.undo();
    }
  }
  for (const name of PREVIEW_CHECKS) if (!ctx.done.has(name)) ctx.lines.push(`SKIP ${name} — ${reason}`);
  return ctx.lines;
}
