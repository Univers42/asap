// Permission default smoke (groot ruling native-views NV0, NV3): a copy of the app asks for the screen,
// desktop audio, camera, mic and clipboard from its main page, the Explorer's app://files frame and a
// cross-origin https iframe. Only the main page's clipboard and mic may answer; everything else is refused.
// It runs the copy twice: "rule" (fake devices only, so the permission handler alone decides) and
// "fake-ui" (--use-fake-ui-for-media-stream, which answers camera and mic asks before any handler does).
// Usage, from apps/osionos-electron: node test/smoke/permission-default-smoke.mjs [packaged executable]
//   No argument runs this checkout through node_modules' electron. SMOKE_NO_SANDBOX=1 when the sandbox
//   helper is not suid (a source run), SMOKE_CDP_PORT when 9222 is taken.
// Caveat: fake devices prove the handler lets the main page open the mic, not that a real mic records.
// Caveat: desktop audio alone never reaches a handler: Chromium kills the asking renderer (bad IPC
// reason 263, Electron 44.8.0), so that case passes on a refusal or on a new "reason 263" line in the log.
// Caveat: only the default session's pages and the web tab are probed; the web tab is off without the
// sandbox (SKIP), and the other partitions rest on test/desktop-permissions.test.js.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CDP_HTTP, cdp, pageTarget, sleep } from "./smoke-cdp.mjs";
import { clipboardText, clipboardWrite } from "./files-clipboard.mjs";

const APP_DIR = fileURLToPath(new URL("../..", import.meta.url));
const FILES_PAGE = "app://files/index.html";
const DELEGATE_ALL = "camera; microphone; display-capture; clipboard-read; clipboard-write";
const CAPTURE = {
  desktopVideo: `{ video: { mandatory: { chromeMediaSource: "desktop" } } }`,
  screenVideo: `{ video: { mandatory: { chromeMediaSource: "screen" } } }`,
  desktopBoth: `{ audio: { mandatory: { chromeMediaSource: "desktop" } }, video: { mandatory: { chromeMediaSource: "desktop" } } }`,
};
// WHY { audio: true }: it is the voice recorder's own ask (voiceRecorderCore.ts, env.getUserMedia).
const DEVICES = { camera: `{ video: true }`, mic: `{ audio: true }` };
const DESKTOP_AUDIO = `{ audio: { mandatory: { chromeMediaSource: "desktop" } } }`;
// Caveat: a page-side ask that has not settled in its limit reads "no answer", not refused.
const settle = (promise, ms) => `Promise.race([${promise}, new Promise((r) => setTimeout(() => r("no answer in ${ms / 1000} s"), ${ms}))])`;
const ask = (constraints) => settle(`navigator.mediaDevices.getUserMedia(${constraints}).then((s) => {
  const got = s.getTracks().map((t) => t.kind + ":" + t.label).join(",");
  s.getTracks().forEach((t) => t.stop());
  return "ok " + got;
}, (e) => e.name)`, 5000);
const OUTSIDE_THE_LIST = {
  fullscreen: settle(`document.documentElement.requestFullscreen().then(() => document.exitFullscreen().then(() => "granted"), (e) => e.name)`, 4000),
  notification: `Notification.requestPermission()`,
  geolocation: settle(`new Promise((r) => navigator.geolocation.getCurrentPosition(() => r("granted"), (e) => r("error " + e.code + ": " + e.message)))`, 4000),
};

let failed = 0;
function say(verdict, name, evidence) {
  if (verdict === "FAIL") failed += 1;
  console.log(`${verdict} ${name}: ${evidence}`);
}
const check = (ok, name, evidence) => say(ok ? "PASS" : "FAIL", name, evidence);

async function evaluate(c, expression) {
  const answer = c.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true })
    .then((a) => String(a.result?.result?.value ?? a.result?.exceptionDetails?.exception?.description ?? JSON.stringify(a.error ?? a.result)));
  return Promise.race([answer, sleep(8000).then(() => "no CDP answer in 8 s")]).catch((e) => `closed: ${e.message}`);
}

// WHY the 5 s abort: a copy whose main thread sits in a modal error box accepts the connection and
// never answers, and an unbounded fetch hung the first run until the outer timeout.
const targets = async () => (await fetch(`${CDP_HTTP}/json`, { signal: AbortSignal.timeout(5000) })).json();
const mainPage = () => Promise.race([pageTarget(), sleep(150_000).then(() => { throw new Error("no app://osionos page in 150 s"); })]);
async function targetWhere(match, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
    const found = (await targets().catch(() => [])).find(match);
    if (found) return found;
  }
  return null;
}
async function attach(target) {
  const c = cdp(target.webSocketDebuggerUrl);
  await c.ready;
  return c;
}

// The cert is made per run in the throwaway folder; the copy alone skips its check.
async function frameServer(dir) {
  const [key, cert] = [join(dir, "frame.key"), join(dir, "frame.crt")];
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-subj", "/CN=127.0.0.1"], { stdio: "ignore" });
  const page = "<!doctype html><title>nv0 frame</title><p>cross-origin frame</p>";
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (_req, res) => res.writeHead(200, { "content-type": "text/html" }).end(page));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}

// A throwaway HOME, config and documents folder, and no session bus: the copy never reaches the
// owner's files, keyring or portal.
function launch(dir, fakeUi) {
  const packaged = process.argv[2];
  // A source run with no built page fails every case the same way a refusal would (ERR_FILE_NOT_FOUND).
  if (!packaged && !existsSync(join(APP_DIR, "renderer/index.html"))) {
    console.log("SKIP permission default smoke: renderer/index.html is not built");
    process.exit(2);
  }
  const electron = packaged ?? join(APP_DIR, "node_modules/electron/dist/electron");
  const flags = [`--remote-debugging-port=${new URL(CDP_HTTP).port}`, "--ignore-certificate-errors", "--use-fake-device-for-media-stream"];
  if (fakeUi) flags.push("--use-fake-ui-for-media-stream");
  if (process.env.SMOKE_NO_SANDBOX === "1") flags.push("--no-sandbox");
  const env = { ...process.env, HOME: join(dir, "home"), XDG_CONFIG_HOME: join(dir, "config"), ASAP_DOCUMENTS_DIR: join(dir, "documents"), ASAP_LOCAL_STORE: "files" };
  delete env.DBUS_SESSION_BUS_ADDRESS;
  // macOS finds Library through Foundation, which ignores HOME: without this the copy shares the
  // owner's profile and single-instance lock. The mock keychain keeps the login keychain closed.
  if (platform() === "darwin") {
    env.CFFIXED_USER_HOME = env.HOME;
    flags.push("--use-mock-keychain", `--user-data-dir=${join(dir, "data")}`);
  }
  for (const made of [env.HOME, env.XDG_CONFIG_HOME, env.ASAP_DOCUMENTS_DIR]) mkdirSync(made, { recursive: true });
  const args = packaged ? flags : [".", ...flags];
  const [command, argv] = platform() === "linux" ? ["xvfb-run", ["-a", "-s", "-screen 0 1440x900x24", electron, ...args]] : [electron, args];
  const log = openSync(join(dir, "app.log"), "w");
  return spawn(command, argv, { cwd: APP_DIR, env, stdio: ["ignore", log, log], detached: true });
}

async function stop(child) {
  const gone = child.exitCode === null ? new Promise((r) => child.once("exit", r)) : Promise.resolve();
  try { process.kill(-child.pid, "SIGTERM"); } catch { /* the group already exited */ }
  await Promise.race([gone, sleep(5000)]);
  try { process.kill(-child.pid, "SIGKILL"); } catch { /* the group already exited */ }
  for (let i = 0; i < 40 && (await targets().then(() => true, () => false)); i++) await sleep(250);
}

async function inject(main, src, match) {
  await evaluate(main, `(() => {
    const frame = Object.assign(document.createElement("iframe"), { src: ${JSON.stringify(src)}, allow: ${JSON.stringify(DELEGATE_ALL)} });
    frame.style.cssText = "position:fixed;right:0;bottom:0;width:320px;height:200px;z-index:99999";
    document.body.append(frame);
    return true;
  })()`);
  return targetWhere(match, 20_000);
}

// WHY two wordings: the Explorer's iframe delegates no clipboard, so Chromium's permissions policy
// refuses before any handler is asked; the injected https frame is delegated everything, so the
// session's handler is what refuses it ("permission denied").
const REFUSED = /permission denied|permissions policy/i;
const isExplorer = (url) => url.startsWith(FILES_PAGE) && !url.includes("?machine=");
const EXPLORER_ELEMENT = `(f) => f.src.startsWith(${JSON.stringify(FILES_PAGE)}) && !f.src.includes("?machine=")`;

async function filesFrame(mode, main, skip = null) {
  const found = await targetWhere((t) => isExplorer(t.url) && t.id !== skip, 30_000);
  if (found) { say("INFO", `${mode} files frame`, "the Explorer's own app://files frame"); return found; }
  say("INFO", `${mode} files frame`, "no Explorer frame in 30 s: an app://files iframe is added to the main page");
  return inject(main, FILES_PAGE, (t) => isExplorer(t.url) && t.id !== skip);
}

// A place is { name, c, isMain, element, id }: element finds its iframe from the main page.
async function findPlaces(mode, main, frameUrl) {
  const files = await filesFrame(mode, main);
  const https = await inject(main, frameUrl, (t) => t.url.startsWith(frameUrl));
  const places = [{ name: "main", c: main, isMain: true }];
  const frames = [["files", files, EXPLORER_ELEMENT], ["https-iframe", https, `(f) => f.src.startsWith(${JSON.stringify(frameUrl)})`]];
  for (const [name, target, element] of frames) {
    if (target) places.push({ name, c: await attach(target), isMain: false, element, id: target.id });
    else check(false, `${mode} ${name} found`, "no DevTools target");
  }
  return places;
}

// WHY focus from the main page: a subframe's clipboard call throws "Document is not focused" before it
// reaches the permission check unless the page has (emulated) focus and the frame holds it.
async function subframeClipboard(main, { c, element }, text) {
  await main.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  try {
    await evaluate(main, `(() => { const f = [...document.querySelectorAll("iframe")].find(${element}); f?.focus(); return Boolean(f); })()`);
    await evaluate(c, "window.focus()");
    return [await clipboardWrite(c, text), await clipboardText(c)];
  } finally {
    await main.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  }
}

async function probePlace(mode, main, place) {
  const { name, c, isMain } = place;
  for (const [kase, constraints] of Object.entries(CAPTURE)) {
    const got = await evaluate(c, ask(constraints));
    check(got === "NotAllowedError", `${mode} ${name} ${kase} refused`, got);
  }
  for (const [kase, constraints] of Object.entries(DEVICES)) {
    const got = await evaluate(c, ask(constraints));
    if (mode === "fake-ui") say("INFO", `${mode} ${name} ${kase}`, `${got} (fake-ui answers this ask before the handler)`);
    else if (isMain && kase === "mic") check(got.startsWith("ok audio:"), `${mode} ${name} mic opens (voice recorder)`, got);
    else check(got === "NotAllowedError", `${mode} ${name} ${kase} refused`, got);
  }
  const text = `nv0-${mode}-${name}-${Date.now()}`;
  const [wrote, read] = isMain ? [await clipboardWrite(c, text), await clipboardText(c)] : await subframeClipboard(main, place, text);
  if (isMain) check(wrote === true && read === text, `${mode} ${name} clipboard write and read (paste)`, `write ${wrote}, read ${read}`);
  else check(REFUSED.test(String(wrote)) && REFUSED.test(String(read)), `${mode} ${name} clipboard refused`, `write ${wrote}, read ${read}`);
}

async function probeWebTab(mode, main, frameUrl) {
  const open = await evaluate(main, `typeof window.osionosDesktop?.browser?.open`);
  if (open !== "function") {
    say("SKIP", `${mode} web-tab (persist:osionos-browser)`, `osionosDesktop.browser.open is ${open}: the web tab is off without the sandbox (BD6)`);
    return;
  }
  await evaluate(main, `window.osionosDesktop.browser.open("nv0-smoke", ${JSON.stringify(frameUrl)})`);
  const target = await targetWhere((t) => t.type === "page" && t.url.startsWith(frameUrl), 20_000);
  if (!target) { check(false, `${mode} web-tab opened`, `no page target for ${frameUrl}`); return; }
  const view = await attach(target);
  // The web tab asks before it loads a private address (the smoke serves on 127.0.0.1), so the
  // view stays on about:blank with no media or clipboard API; the unit test covers its partition.
  const at = await evaluate(view, "location.href");
  if (!at.startsWith(frameUrl)) {
    say("SKIP", `${mode} web-tab (persist:osionos-browser)`, `the tab is at ${at}, not ${frameUrl}: a private address waits for the owner's grant`);
    view.close();
    return;
  }
  await probePlace(mode, main, { name: "web-tab", c: view, isMain: false, element: "() => false" });
  view.close();
}

// Last, because Chromium answers this ask by killing the asking renderer.
async function probeDesktopAudio(mode, name, c, logPath) {
  const kills = () => (readFileSync(logPath, "utf8").match(/reason 263/g) || []).length;
  const before = kills();
  const got = await evaluate(c, ask(DESKTOP_AUDIO));
  await sleep(1500);
  const killed = kills() > before;
  check(got === "NotAllowedError" || (killed && !got.startsWith("ok")), `${mode} ${name} desktopAudio refused`, killed ? `${got}; renderer terminated (bad IPC reason 263)` : got);
}

// WHY this order: the https frame's kill leaves the app whole; the main page's kill reloads it
// (main.js render-process-gone), which drops the old frames cleanly; the files frame goes last
// because its kill makes the files host's next sweep throw in the main process, and that modal
// "A JavaScript error occurred" box stops DevTools from answering (measured: /json silent 150 s).
async function desktopAudioPhase(mode, places, logPath) {
  const [main, files, https] = ["main", "files", "https-iframe"].map((name) => places.find((p) => p.name === name));
  if (https) await probeDesktopAudio(mode, https.name, https.c, logPath);
  await probeDesktopAudio(mode, main.name, main.c, logPath);
  if (!files) return;
  const reloaded = await attach(await mainPage());
  const fresh = await filesFrame(mode, reloaded, files.id);
  if (fresh) await probeDesktopAudio(mode, files.name, await attach(fresh), logPath);
  else check(false, `${mode} files found after the main page reloaded`, "no DevTools target");
}

async function run(mode) {
  const dir = mkdtempSync(join(tmpdir(), "nv0-smoke-"));
  const server = await frameServer(dir);
  const frameUrl = `https://127.0.0.1:${server.address().port}/`;
  const child = launch(dir, mode === "fake-ui");
  const failedBefore = failed;
  try {
    const main = await attach(await mainPage());
    const places = await findPlaces(mode, main, frameUrl);
    for (const place of places) await probePlace(mode, main, place);
    for (const [kase, expression] of Object.entries(OUTSIDE_THE_LIST)) say("INFO", `${mode} main ${kase}`, `${await evaluate(main, expression)} (outside the NV2 allowlist)`);
    await probeWebTab(mode, main, frameUrl);
    await desktopAudioPhase(mode, places, join(dir, "app.log"));
  } catch (e) {
    check(false, `${mode} run`, e.message);
  } finally {
    await stop(child);
    server.closeAllConnections();
    server.close();
    if (failed > failedBefore) console.log(readFileSync(join(dir, "app.log"), "utf8").split("\n").slice(-25).join("\n"));
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const mode of ["rule", "fake-ui"]) await run(mode);
console.log(`${failed ? "FAIL" : "PASS"} permission default smoke: ${failed} failure(s)`);
process.exit(failed ? 1 : 0);
