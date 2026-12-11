// The files-only Local edition, in the real Electron app (groot ADR 0092), run by
// `native-smoke.sh files`: the owner is signed in by the handoff with no form, a page made
// through the app's own origin becomes a .omd file, a hand edit of that file is what the app
// reads back, nothing listens on TCP, and the whole package stays in the RAM budget.
// SMOKE_TOUR=1 runs the same tour on the host of any OS (groot workflow osionos-desktop-tour.yml,
// F9); the RAM and TCP checks read Linux /proc and the container's own network namespace, so
// there they are SKIP, and the caller stops Electron.
// Caveat: the page is created through the app's /api from inside the page (the real origin
// and headers), not by clicking the sidebar; the UI check is that the sidebar then lists it.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { cdp, pageTarget, pick, report, sleep } from "./smoke-cdp.mjs";

const OUT = process.env.SMOKE_OUT || "/out";
const TITLE = "Smoke page";
const TOUR = process.env.SMOKE_TOUR === "1";
const verdicts = [];
const verdict = (ok, name, evidence) => verdicts.push(`${ok ? "PASS" : "FAIL"} ${name} — ${evidence}`);

const target = await pageTarget();
const c = cdp(target.webSocketDebuggerUrl);
await c.ready;
await c.send("Runtime.enable"); await c.send("Log.enable"); await c.send("Network.enable"); await c.send("Page.enable");
await sleep(8000);
const evaluate = async (expression) => (await c.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression })).result?.result?.value;

// The handoff was spent on the first load, before this driver attached: the page must hold a session.
const api = await evaluate(`(async () => {
  const token = Object.values(localStorage).join(" ").match(/osionos_v1\\.[\\w-]+\\.[\\w-]+/)?.[0];
  if (!token) {
    const probe = await fetch("/api/auth/bridge/consume", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    return { error: "no session in the page; consume probe " + probe.status + " " + (await probe.text()) };
  }
  const h = { authorization: "Bearer " + token, "content-type": "application/json" };
  const call = async (method, path, body) => {
    const r = await fetch(path, { method, headers: h, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const ws = await call("GET", "/api/workspaces");
  const workspaceId = ws.body?.[0]?._id;
  const localFolder = ws.body?.[0]?.settings?.localFolder;
  const made = await call("POST", "/api/pages", { workspaceId, title: ${JSON.stringify(TITLE)}, content: [{ id: "b1", type: "paragraph", content: "written by the app" }] });
  const noOrigin = await fetch("/api/pages", { method: "POST", headers: { ...h, "content-type": "text/plain" }, body: "{}" });
  return { workspaces: ws.status, workspaceId, localFolder, created: made.status, pageId: made.body?._id, textPlain: noOrigin.status, token };
})()`);
verdict(api?.workspaces === 200 && Boolean(api?.workspaceId), "signed-in-by-handoff", `workspaces ${api?.workspaces} ${api?.error || ""}`);
verdict(api?.created === 201, "page-created-from-the-app", `POST /api/pages ${api?.created}`);
verdict(api?.textPlain === 415, "json-only-writes", `text/plain POST ${api?.textPlain}`);

const workspaceDir = String(api?.localFolder || "");
const file = join(workspaceDir, `${TITLE}.omd`);
const onDisk = existsSync(file) ? readFileSync(file, "utf8") : "";
verdict(onDisk.includes(`id: ${JSON.stringify(api?.pageId)}`) && onDisk.includes("written by the app"), "page-is-a-file", `${file} exists=${existsSync(file)} folder=${workspaceDir}`);

writeFileSync(file, onDisk.replace("written by the app", "edited in another editor"));
const reread = await evaluate(`(async () => {
  const r = await fetch("/api/pages/${api?.pageId}", { headers: { authorization: "Bearer ${api?.token}" } });
  return (await r.json()).content?.[0]?.content;
})()`);
verdict(reread === "edited in another editor", "outside-edit-read-back", String(reread));

// ADR 0092 portable names, on this OS's own filesystem (APFS and NTFS fold case; NTFS refuses
// reserved names and "?:"): titles that collide by case or Unicode form, or that Windows refuses,
// each get their own file, nested under a parent's folder, and every title reads back unchanged.
const TRICKY = ["Q1: plan? <a|b>", "CON", "été", "été", "ÉTÉ", "Notes", "notes", "trailing. "];
const names = await evaluate(`(async () => {
  const h = { authorization: "Bearer ${api?.token}", "content-type": "application/json" };
  const post = async (body) => (await fetch("/api/pages", { method: "POST", headers: h, body: JSON.stringify({ workspaceId: ${JSON.stringify(api?.workspaceId)}, ...body }) })).json();
  const parent = await post({ title: "Names parent" });
  const kids = [];
  for (const title of ${JSON.stringify(TRICKY)}) kids.push((await post({ title, parentPageId: parent._id }))._id);
  const back = await Promise.all(kids.map(async (id) => (await (await fetch("/api/pages/" + id, { headers: h })).json()).title));
  return { kids, back };
})()`);
const kidsDir = join(workspaceDir, "Names parent");
const kidFiles = existsSync(kidsDir) ? readdirSync(kidsDir).filter((n) => n.endsWith(".omd")) : [];
verdict(new Set(names?.kids).size === TRICKY.length && kidFiles.length === TRICKY.length, "portable-names-distinct-files", `${kidFiles.length} files for ${TRICKY.length} titles: ${JSON.stringify(kidFiles)}`);
verdict(JSON.stringify(names?.back) === JSON.stringify(TRICKY), "portable-names-titles-kept", JSON.stringify(names?.back));

await c.send("Page.reload", { ignoreCache: true });
await sleep(10000);
const listed = await evaluate(`document.body.innerText.includes(${JSON.stringify(TITLE)})`);
verdict(listed === true, "sidebar-lists-the-file", `after reload: ${listed}`);

// F8: one owner, no server: nothing offers sharing, people or a cloud sign-in.
const CLOUD_ONLY = ["Invite members", "Nothing shared yet", "Connect to see your tasks", "Ask an agent"];
const shown = await evaluate(`[...${JSON.stringify(CLOUD_ONLY)}.filter((t) => document.body.innerText.includes(t)), ...['[data-testid="machine-chip"]', "[data-osio-dock]"].filter((sel) => document.querySelector(sel))]`);
verdict(Array.isArray(shown) && shown.length === 0, "single-owner-ui", `shown: ${JSON.stringify(shown)}`);

// F16: a file dropped in by another program shows up in the open window, no reload.
const DROPPED = "Dropped in by another program";
writeFileSync(join(workspaceDir, `${DROPPED}.omd`), `# ${DROPPED}\n\nfrom outside\n`);
const droppedAt = Date.now();
let seen = false;
while (!seen && Date.now() - droppedAt < 5000) { await sleep(100); seen = await evaluate(`document.body.innerText.includes(${JSON.stringify(DROPPED)})`); }
verdict(seen === true && Date.now() - droppedAt <= 2000, "outside-file-appears-live", `${seen ? `${Date.now() - droppedAt} ms` : "not shown in 5 s"}`);
// The window's buttons. macOS keeps the system's own, which CDP cannot see or click: there the
// check is that the bar draws none and leaves their corner empty.
// Caveat: so on macOS nothing here proves the system's buttons act; that is checked by hand on a Mac.
// Elsewhere the bar's own maximize button is clicked twice through Blink's input path (a React
// onClick handed the bridge its event once, and the bridge's clone of it threw before any IPC).
// WHY it is located again before each click: restoring shrinks the window, the buttons move with
// its right edge, and the second click at the old point closed the app (Windows, CI run 48819304748).
// Caveat: X11 without a window manager (xvfb) ignores maximize, so Linux checks only that no exception is thrown.
const toggleAt = () => evaluate(`(() => { const b = document.querySelector('button[aria-label="Maximize window"], button[aria-label="Restore window"]'); const r = b?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2, label: b.getAttribute("aria-label"), size: outerWidth + "x" + outerHeight } : null; })()`);
const thrownCount = () => c.events.filter((e) => e.method === "Runtime.exceptionThrown").length;
const thrownBefore = thrownCount();
if (process.platform === "darwin") {
  const bar = await evaluate(`({ native: window.osionosDesktop?.nativeWindowButtons, own: document.querySelectorAll('button[aria-label$=" window"]').length, corner: document.querySelector('[data-testid="native-window-buttons-inset"]')?.getBoundingClientRect().width ?? 0 })`);
  verdict(bar?.native === true && bar.own === 0 && bar.corner >= 60, "window-controls-work", `system buttons: ${JSON.stringify(bar)}`);
} else {
  const seen = [];
  for (let click = 0; click < 2; click++) {
    const at = await toggleAt();
    if (!at) break;
    seen.push(`${at.label} at ${at.size}`);
    for (const type of ["mousePressed", "mouseReleased"]) await c.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1 });
    await sleep(1500);
  }
  const after = await toggleAt();
  const thrown = thrownCount() - thrownBefore;
  const resized = new Set([...seen, `${after?.label} at ${after?.size}`].map((line) => line.split(" at ")[1])).size > 1;
  verdict(seen.length === 2 && after !== null && thrown === 0 && (process.platform === "linux" || resized), "window-controls-work", `${seen.join(" -> ")} -> ${after?.label} at ${after?.size}, ${thrown} exceptions`);
}
const region = await evaluate(`getComputedStyle(document.querySelector('[data-testid="app-topbar"]')).getPropertyValue("-webkit-app-region")`);
verdict(region === "drag", "titlebar-drags", `top bar app-region: ${region}`);
const shot = await c.send("Page.captureScreenshot", { format: "png" });
writeFileSync(`${OUT}/files-screen.png`, Buffer.from(shot.result.data, "base64"));
const mem = TOUR ? "[mem] not measured on a host tour" : report("files edition, signed in, one page");

// The terminal (F14 T1-T5): the app's page holds no pty and cannot open the terminal's origin;
// Ctrl+Shift+X opens its own window, whose shell answers.
// Caveat: the command is typed with CDP Input.insertText into the focused terminal, then one CDP Enter key.
const appSide = await evaluate(`({ pty: typeof window.osionosDesktop?.pty, terminal: typeof window.osionosTerminal, opened: window.open("app://terminal/index.html") === null })`);
verdict(appSide?.pty === "undefined" && appSide?.terminal === "undefined", "app-has-no-pty", JSON.stringify(appSide));
verdict(appSide?.opened === true, "app-cannot-open-terminal", JSON.stringify(appSide));
let termEvents = [];
if (TOUR) verdicts.push("SKIP terminal-window — needs xdotool, Linux container only");
else {
  execFileSync("xdotool", ["key", "ctrl+shift+x"]);
  let tt = null;
  for (let i = 0; i < 40 && !tt; i++, await sleep(500)) tt = (await (await fetch("http://127.0.0.1:9222/json")).json()).find((x) => x.type === "page" && x.url.startsWith("app://terminal/"));
  verdict(Boolean(tt), "shortcut-opens-terminal", tt ? tt.url : "no app://terminal window in 20 s");
  if (tt) {
    const t = cdp(tt.webSocketDebuggerUrl);
    await t.ready;
    await t.send("Runtime.enable"); await t.send("Log.enable"); await t.send("Network.enable");
    const inTerm = async (expression) => (await t.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression })).result?.result?.value;
    const rows = () => inTerm(`[...document.querySelectorAll(".xterm-rows")].map((r) => r.innerText).join("\\n")`);
    for (let i = 0; i < 30 && !(await inTerm(`Boolean(document.querySelector(".xterm-helper-textarea"))`)); i++) await sleep(500);
    await inTerm(`document.querySelector(".xterm-helper-textarea")?.focus()`);
    await sleep(1500);
    await t.send("Input.insertText", { text: "echo smoke-$((6*7))" });
    for (const type of ["keyDown", "keyUp"]) await t.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: type === "keyDown" ? "\r" : undefined });
    let out = "";
    for (let i = 0; i < 20 && !out.includes("smoke-42"); i++, await sleep(500)) out = String(await rows());
    verdict(out.includes("smoke-42"), "terminal-shell-answers", out.includes("smoke-42") ? "smoke-42 echoed" : `rows: ${out.slice(-200)}`);
    const fetched = await inTerm(`fetch("app://osionos/api/workspaces").then(() => "fetched", (e) => "refused")`);
    verdict(fetched === "refused", "terminal-cannot-fetch", String(fetched));
    termEvents = t.events.map(pick).filter(Boolean);
    t.close();
  }
}

// Every TCP listener in this container, except the debugging port this driver uses.
const listeners = ["tcp", "tcp6"].flatMap((f) => { try { return readFileSync(`/proc/net/${f}`, "utf8").trim().split("\n").slice(1); } catch { return []; } })
  .map((l) => l.trim().split(/\s+/)).filter((col) => col[3] === "0A").map((col) => col[1]).filter((a) => !a.endsWith(":2406"));
if (TOUR) verdicts.push("SKIP no-tcp-listener — host tour, not a container"); else verdict(listeners.length === 0, "no-tcp-listener", `${listeners.length} ${listeners.join(" ")}`);

const lines = c.events.map(pick).filter(Boolean);
// The text/plain probe above is refused on purpose; it is the one expected non-2xx.
const errors = lines.filter((l) => /^(exception|console\.error|network failed|http )/.test(l) && l !== "http 415: app://osionos/api/pages");
// The terminal's one deliberate fetch of app://osionos is refused by its CSP (connect-src 'self'): that line is expected.
const termCsp = termEvents.filter((l) => /Content Security Policy|Content-Security-Policy/i.test(l) && !l.includes("app://osionos/api/workspaces"));
const termErrors = termEvents.filter((l) => /^(exception|console\.error)/.test(l) && !l.includes("app://osionos/api/workspaces"));
verdict(termErrors.length === 0 && termCsp.length === 0, "terminal-errors-and-csp", `${termErrors.length} errors, ${termCsp.length} csp: ${[...termErrors, ...termCsp].slice(0, 5).join(" | ")}`);
const csp = lines.filter((l) => /Content Security Policy|Content-Security-Policy/i.test(l));
verdict(errors.length === 0, "errors", `${errors.length}`);
verdict(csp.length === 0, "csp-violations", `${csp.length}`);
const total = Number(/PACKAGE TOTAL\s+PSS\s+([\d.]+)/.exec(mem)?.[1] || Infinity);
if (TOUR) verdicts.push("SKIP ram-budget — measured by native-smoke.sh files on Linux"); else verdict(total <= Number(process.env.NATIVE_SMOKE_BUDGET_MIB || 800), "ram-budget", `${total} MiB`);

const summary = [...verdicts, `errors:`, ...errors.slice(0, 40).map((l) => `  ${l}`), `csp:`, ...csp.slice(0, 20).map((l) => `  ${l}`), mem].join("\n");
writeFileSync(`${OUT}/files-summary.txt`, summary);
writeFileSync(`${OUT}/files-events.txt`, lines.join("\n"));
console.log(summary);
c.close();
if (!TOUR) execFileSync("sh", ["-c", "kill -TERM $(pgrep -f 'electron/dist/electron' | head -1) 2>/dev/null || true"]);
process.exit(verdicts.some((v) => v.startsWith("FAIL")) ? 1 : 0);
