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
import { checkTerminalView } from "./terminal-view-check.mjs";
import { checkWebTab } from "./web-tab-check.mjs";
import { checkWebTabPreview } from "./web-tab-preview-check.mjs";
import { checkWebTabMenu } from "./web-tab-menu-check.mjs";
import { page } from "./machines-page.mjs";
import { frames } from "./machines-frames.mjs";
import { boxes } from "./machines-boxes.mjs";
import { stepsDisk } from "./files-steps-disk.mjs";
import { stepsPerms } from "./files-steps-perms.mjs";
import { stepsProblems } from "./files-steps-problems.mjs";
import { stepsScm } from "./files-steps-scm.mjs";
import { stepsRun } from "./files-steps-run.mjs";
import { stepsBoard } from "./files-steps-board.mjs";
import { isPictureSendLine } from "./files-steps-board-picture.mjs";
import { stepsGraph } from "./files-steps-graph.mjs";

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

// WHY wait: a reload while the Explorer's app://files frame was still loading cancelled that load,
// and the tour failed on its own ERR_ABORTED (release dry run 49495341731, Linux). If a load is
// still in flight after 15 s the reload goes ahead and the abort is reported, never hidden.
// Caveat: only loads seen after Network.enable count; one already in flight at attach is not waited on.
for (let i = 0; i < 30 && c.documentsInFlight().length; i++) await sleep(500);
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
// This computer's writes (SMOKE_DISK=1, native-smoke.sh files): the host tour has no granted folder.
const permissionResult = (name, pass, detail) => pass === null ? verdicts.push(`SKIP ${name} (${detail})`) : verdict(pass, name, detail);
if (process.env.SMOKE_DISK === "1") {
  const p = page(c, process.env.SMOKE_SHOTS);
  const fr = frames(p);
  const say = (name, pass, detail) => verdict(pass, name, detail);
  const info = (name, detail) => verdicts.push(`INFO ${name} — ${detail}`);
  const ctx = { p, c, fr, box: boxes(), say, info };
  ctx.box.settle();
  try { await stepsRun(ctx); } catch (error) { say("run-steps", false, `threw: ${error?.stack?.split("\n").slice(0, 3).join(" ") ?? error}`); }
  try { await stepsDisk(ctx); } catch (error) { say("disk-steps", false, `threw: ${error?.stack?.split("\n").slice(0, 3).join(" ") ?? error}`); }
  try { await stepsPerms({ ...ctx, say: permissionResult }); } catch (error) { say("perms-steps", false, `threw: ${error?.stack?.split("\n").slice(0, 3).join(" ") ?? error}`); }
  try { await stepsProblems(ctx); } catch (error) { say("problems-steps", false, `threw: ${error?.stack?.split("\n").slice(0, 3).join(" ") ?? error}`); }
  try { await stepsScm(ctx); } catch (error) { say("scm-steps", false, `threw: ${error?.stack?.split("\n").slice(0, 3).join(" ") ?? error}`); }
  const frameCsp = fr.events().map(pick).filter((l) => l && /Content Security Policy|Content-Security-Policy/i.test(l));
  say("wb22-files-frames-csp-violations", frameCsp.length === 0, `${frameCsp.length}${frameCsp.length ? `: ${frameCsp.slice(0, 5).join(" | ")}` : ""}`);
  const frameErrors = fr.events().filter((e) => e.method === "Runtime.exceptionThrown" || (e.method === "Runtime.consoleAPICalled" && e.params?.type === "error"));
  say("this-computer-frames-no-errors", frameErrors.length === 0, `${frameErrors.length} in the files frames${frameErrors.length ? `: ${JSON.stringify(frameErrors.slice(0, 2).map((e) => e.params?.exceptionDetails?.exception?.description ?? e.params?.args?.[0]?.value))}` : ""}`);
  fr.close();
} else if (process.platform === "win32") {
  await stepsPerms({ say: permissionResult });
}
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
// ram-budget is the app signed in with one page: read here, before the two embedded views open.
const mem = TOUR ? "[mem] not measured on a host tour" : report("files edition, signed in, one page");
// What those views leave in the package once closed and collected (ruling embedded-brain-board
// LG5). Caveat: one reading each, after three collections 300 ms apart; memory a closed view
// returns later than that still counts against it here, and the reading moves by tens of MiB
// between runs on a busy machine.
const RETAINED_MIB = 150;
const heldAfter = async (label) => {
  for (let pass = 0; pass < 3; pass++) { await c.send("HeapProfiler.collectGarbage"); await sleep(300); }
  return Number(/PACKAGE TOTAL\s+PSS\s+([\d.]+)/.exec(report(label))?.[1] || Infinity);
};
const embedded = TOUR ? [] : [await heldAfter("before the Second Brain")];
try { await stepsGraph({ evaluate, api, title: TITLE, say: (name, pass, detail) => verdict(pass, name, detail) }); } catch (error) { verdict(false, "graph-steps", `threw: ${error?.stack?.split("\n").slice(0, 3).join(" ") ?? error}`); }
if (!TOUR) embedded.push(await heldAfter("after the Second Brain"));
let board = {};
try { board = await stepsBoard({ c, evaluate, api, title: TITLE, measurePss: !TOUR, say: (name, pass, detail) => verdict(pass, name, detail) }); } catch (error) { verdict(false, "board-steps", `threw: ${error?.stack?.split("\n").slice(0, 3).join(" ") ?? error}`); }
if (!TOUR) {
  embedded.push(await heldAfter("after the whiteboard"));
  verdict(embedded[2] - embedded[0] <= RETAINED_MIB, "embedded-views-retained", `${(embedded[2] - embedded[0]).toFixed(1)} MiB kept (limit ${RETAINED_MIB}): ${embedded.join(" -> ")} MiB before the Second Brain, after it, after the whiteboard`);
}
const shot = await c.send("Page.captureScreenshot", { format: "png" });
writeFileSync(`${OUT}/files-screen.png`, Buffer.from(shot.result.data, "base64"));

// The terminal (ADR 0097): the app's page holds no pty and cannot load the terminal's origin; its
// own Terminal menu opens the shell in the panel, the same way on the container and on every OS's tour.
const appSide = await evaluate(`({ pty: typeof window.osionosDesktop?.pty, terminal: typeof window.osionosTerminal, opened: window.open("app://terminal/index.html") === null })`);
verdict(appSide?.pty === "undefined" && appSide?.terminal === "undefined", "app-has-no-pty", JSON.stringify(appSide));
verdict(appSide?.opened === true, "app-cannot-open-terminal", JSON.stringify(appSide));
const { logged: termEvents, focused } = await checkTerminalView(verdict, c);
verdicts.push(`INFO terminal-focused-on-open — ${focused}`);
// After the terminal (its view stays open, so it is in the start set) and before no-tcp-listener,
// which must not see the web check's two loopback servers: checkWebTab stops them in its finally.
verdicts.push(...(await checkWebTab(verdict, c)));
verdicts.push(...(await checkWebTabPreview(verdict, c)));
// Only where the tour workflow asks for it: in the packaged release tour (osionos-desktop-release.yml)
// this step turned the Explorer click checks red on Windows (runs 50128871049, 50139354695; green
// without it, 50146480056) for a reason not yet found.
if (process.env.SMOKE_PAGE_MENU === "1") verdicts.push(...(await checkWebTabMenu(verdict, c)));

// Every TCP listener in this container, except the debugging port this driver uses.
const listeners = ["tcp", "tcp6"].flatMap((f) => { try { return readFileSync(`/proc/net/${f}`, "utf8").trim().split("\n").slice(1); } catch { return []; } })
  .map((l) => l.trim().split(/\s+/)).filter((col) => col[3] === "0A").map((col) => col[1]).filter((a) => !a.endsWith(":2406"));
if (TOUR) verdicts.push("SKIP no-tcp-listener — host tour, not a container"); else verdict(listeners.length === 0, "no-tcp-listener", `${listeners.length} ${listeners.join(" ")}`);

const lines = c.events.map(pick).filter(Boolean);
// The text/plain probe above is refused on purpose; it is the one expected non-2xx.
// The board's own picture save: its 204 reads as a canceled load; dropped only when the board step saw the picture kept.
const isOwnPictureSave = (l) => board?.ownPictureKept === true && l.includes(`/boards/${board.slug}/thumbnail?`) && / canceled$/.test(l);
const errors = lines.filter((l) => /^(exception|console\.error|network failed|http )/.test(l) && l !== "http 415: app://osionos/api/pages" && !isPictureSendLine(l) && !isOwnPictureSave(l));
// The terminal's one deliberate fetch of app://osionos is refused by its CSP (connect-src 'self'): that line is expected.
const termCsp = termEvents.filter((l) => /Content Security Policy|Content-Security-Policy/i.test(l) && !l.includes("app://osionos/api/workspaces") && !isPictureSendLine(l));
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
