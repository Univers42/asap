// The web tab's local preview (groot ADR 0112, LP24) in the real app: a folder of its own is
// granted as a "This computer" root (the tour's workspace is ASAP's own folder, which a root may
// never be), the files frame mints a token through its fs op, the app page opens it with
// openPreview, and the checks run inside the view's own target. A loopback node:http server is
// the target of the page's probe; its request log is the evidence that nothing arrived.
// Caveat: the root is added by writing main's roots file under the OS's default userData; a run
// with another --user-data-dir reads a different file and every check fails as "unknown root".
// Caveat: every wait polls every 250 ms up to its limit; a slower answer reads as absent.
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CDP_HTTP, cdp, sleep } from "./smoke-cdp.mjs";
import { CLICK_CHECKS, checkExplorerClicks } from "./web-tab-open-click-check.mjs";

const FILES_PAGE = "app://files/index.html";
const VIEWER = "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/";
const ROOT_ID = "1b2c3d4e5f60718a";
const HTML_TAB = "smoke-preview-html";
const PDF_TAB = "smoke-preview-pdf";
export const PREVIEW_CHECKS = ["web-tab-preview-mints", "web-tab-preview-opens", "web-tab-preview-opaque-origin",
  "web-tab-preview-cannot-reach-loopback", "web-tab-preview-pdf-viewer", "web-tab-preview-open-refuses-token", ...CLICK_CHECKS];
const PAGE = `<!doctype html><title>preview page</title><link rel=stylesheet href="style.css">
<p id=p>a local page</p><script src="page.js"></script>`;

const allTargets = async () => (await (await fetch(`${CDP_HTTP}/json/list`)).json());
const evaluator = (client) => async (expression) => (await client.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression })).result?.result?.value;
const bridge = (call, ...args) => `window.osionosDesktop.browser.${call}(${args.map((a) => JSON.stringify(a)).join(", ")})`;

async function waitFor(probe, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
    const value = await probe();
    if (value) return value;
  }
  return null;
}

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

// Where Electron keeps userData for productName "osionos" when no --user-data-dir is given.
function userData() {
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "osionos");
  if (process.platform === "win32") return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "osionos");
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "osionos");
}

/** Writes the folder and grants it as a root; `undo()` puts the roots file back as it was. */
function grantFolder() {
  const dir = realpathSync(mkdtempSync(join(homedir(), "asap-preview-smoke-")));
  writeFileSync(join(dir, "page.html"), PAGE);
  writeFileSync(join(dir, "style.css"), "#p { color: rgb(1, 2, 3); }\n");
  writeFileSync(join(dir, "page.js"), "window.scriptRan = true;\n");
  writeFileSync(join(dir, "sibling.txt"), "a sibling the page may not read\n");
  writeFileSync(join(dir, "doc.pdf"), pdf("preview"));
  writeFileSync(join(dir, "UPPER.PDF"), pdf("upper"));
  writeFileSync(join(dir, "enter.pdf"), pdf("enter"));
  const store = join(userData(), "files-edition");
  const file = join(store, "folders.json");
  const before = existsSync(file) ? readFileSync(file, "utf8") : null;
  let roots = [];
  try { roots = before ? JSON.parse(before).roots ?? [] : []; } catch { roots = []; }
  mkdirSync(store, { recursive: true, mode: 0o700 });
  const record = { id: ROOT_ID, realpath: dir, appOrigin: "app://files", addedAt: new Date().toISOString() };
  writeFileSync(file, JSON.stringify({ roots: [...roots.filter((r) => r?.id !== ROOT_ID), record] }));
  const undo = () => {
    if (before === null) unlinkSync(file); else writeFileSync(file, before);
    rmSync(dir, { recursive: true, force: true });
  };
  return { dir, undo };
}

function loopServer(seen) {
  const server = createServer((req, res) => { seen.push(req.url); res.writeHead(200, { "access-control-allow-origin": "*" }).end("loopback"); });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

// The files frame's own fs op: a session first, then one preview per file. Answers what the frame got.
async function mint(rels) {
  const frame = await waitFor(async () => (await allTargets()).find((t) => t.url === FILES_PAGE), 15000);
  if (!frame) return { error: "no app://files frame is open" };
  const client = cdp(frame.webSocketDebuggerUrl);
  await client.ready;
  try {
    return await evaluator(client)(`(async () => {
      const call = (body) => fetch("app://files/api/fs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
      const hello = await call({ op: "hello" });
      if (!hello.ok) return { error: "hello " + JSON.stringify(hello) };
      const out = {};
      for (const rel of ${JSON.stringify(rels)}) out[rel] = await call({ op: "preview", session: hello.session, root: ${JSON.stringify(ROOT_ID)}, rel });
      return out;
    })()`);
  } finally { client.close(); }
}

async function openPreview(ctx, tab, url) {
  const answer = await ctx.inApp(bridge("openPreview", tab, url));
  const target = await waitFor(async () => (await allTargets()).find((t) => t.type === "page" && t.url === url), 15000);
  return { answer, target };
}

// LP3: the page runs as an opaque origin that keeps its relative loads; LP17: it reaches no loopback.
async function probeHtml(ctx, target, port, seen) {
  const view = cdp(target.webSocketDebuggerUrl);
  await view.ready;
  try {
    await waitFor(() => evaluator(view)(`document.readyState === "complete"`), 10000);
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
  const minted = await mint(["page.html", "doc.pdf"]);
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
  // The clicks open tabs of their own: the direct ones close first, so the views stay under ADR 0111's 6.
  for (const tab of [HTML_TAB, PDF_TAB]) await ctx.inApp(bridge("close", tab)).catch(() => {});
  await checkExplorerClicks(ctx);
}

/** Runs the preview checks; verdicts go through `verdict`, SKIP lines come back for the caller to push. */
export async function checkWebTabPreview(verdict, app) {
  const ctx = { inApp: evaluator(app), done: new Set(), lines: [] };
  ctx.say = (ok, name, evidence) => { ctx.done.add(name); verdict(ok, name, evidence); };
  const offered = await ctx.inApp(`typeof window.osionosDesktop?.browser?.openPreview === "function"`);
  let reason = offered === true ? "not reached: an earlier step failed" : "the page has no web tab (see web-tab-offered)";
  if (offered === true) {
    const granted = grantFolder();
    try { await run(ctx, granted.dir); } catch (error) { verdict(false, "web-tab-preview-check", error.message); reason = error.message; } finally {
      for (const tab of [HTML_TAB, PDF_TAB]) await ctx.inApp(bridge("close", tab)).catch(() => {});
      granted.undo();
    }
  }
  for (const name of PREVIEW_CHECKS) if (!ctx.done.has(name)) ctx.lines.push(`SKIP ${name} — ${reason}`);
  return ctx.lines;
}
