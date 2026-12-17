// The web page's right-click menu (ADR 0129) on each OS's own native menu: the page is
// right-clicked through CDP input on the view's own target, the OS's own keys pick "Copy Image
// Address" (Down ×4: Open Image in New Tab, Save Image As…, Copy Image, Copy Image Address), and
// the clipboard must then hold the image's address. Keys: xdotool (X11), System Events (macOS),
// SendKeys (Windows).
// Caveat: the keys go to whatever has the keyboard; a menu that opened behind another window, or a
// runner whose macOS refuses System Events, reads FAIL (keys sent, nothing copied) or SKIP (no key
// tool) — never PASS. The press is synthetic (CDP), so the #241 GTK replay is not exercised here;
// page-menu-smoke.sh does that with real X input.
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { CDP_HTTP, cdp, sleep } from "./smoke-cdp.mjs";
import { clipboardText, clipboardWrite } from "./files-clipboard.mjs";

const TAB = "smoke-menu";
const NAME = "web-tab-menu-copies-image-address";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const PAGE = `<!doctype html><title>menu-tour</title><body style="margin:0"><img id=img src="/a.png" width=120 height=120 style="display:block;margin:40px">`;

const evaluator = (client) => async (expression) => (await client.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression })).result?.result?.value;
const bridge = (call, ...args) => `window.osionosDesktop.browser.${call}(${args.map((a) => JSON.stringify(a)).join(", ")})`;
const targets = async () => (await (await fetch(`${CDP_HTTP}/json/list`)).json()).filter((t) => t.type === "page");
// Caveat: a CDP call the open native menu holds up for 3 s is let go, not waited on.
const bounded = (promise) => Promise.race([promise.catch(() => null), sleep(3000)]);

// Caveat: polls every 250 ms up to `ms`; a slower answer reads as absent.
async function waitFor(probe, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
    const value = await probe();
    if (value) return value;
  }
  return null;
}

function serve() {
  const server = createServer((req, res) => {
    if (req.url === "/a.png") return res.writeHead(200, { "content-type": "image/png" }).end(PNG);
    res.writeHead(200, { "content-type": "text/html" }).end(PAGE);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

/** The OS's own keys, as a person picks the 4th item; a reason string when they could not be pressed. */
function pickFourth() {
  const run = (cmd, args) => execFileSync(cmd, args, { stdio: "ignore", timeout: 15000 });
  if (process.platform === "win32") {
    run("powershell", ["-NoProfile", "-Command", "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('{DOWN}{DOWN}{DOWN}{DOWN}'); Start-Sleep -Milliseconds 200; [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')"]);
  } else if (process.platform === "darwin") {
    try { run("osascript", ["-e", 'tell application "System Events"\nrepeat 4 times\nkey code 125\ndelay 0.1\nend repeat\nkey code 36\nend tell']); } catch (error) { return `System Events refused the keys: ${error.message.split("\n")[0]}`; }
  } else {
    if (!process.env.DISPLAY) return "no DISPLAY to send X keys to";
    try { run("xdotool", ["version"]); } catch (error) { return `xdotool did not run: ${error.message.split("\n")[0]}`; }
    for (const key of ["Down", "Down", "Down", "Down", "Return"]) { run("xdotool", ["key", key]); }
  }
  return null;
}

async function rightClick(view, inView) {
  const at = await inView(`(() => { const r = document.getElementById("img").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  if (!at) return false;
  const base = { x: at.x, y: at.y, button: "right", buttons: 2, clickCount: 1 };
  await bounded(view.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y }));
  await bounded(view.send("Input.dispatchMouseEvent", { type: "mousePressed", ...base }));
  await bounded(view.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...base, buttons: 0 }));
  return true;
}

/** Runs the check; the verdict goes through `verdict`, a SKIP line comes back for the caller. */
export async function checkWebTabMenu(verdict, app) {
  const inApp = evaluator(app);
  if ((await inApp(`typeof window.osionosDesktop?.browser?.open`)) !== "function") return [`SKIP ${NAME} — the page has no web tab`];
  const server = await serve();
  const url = `http://127.0.0.1:${server.address().port}/`;
  const before = new Set((await targets()).map((t) => t.id));
  let view = null;
  try {
    await inApp(bridge("open", TAB, url));
    await inApp(bridge("place", TAB, { x: 0, y: 40, width: 800, height: 500 }));
    const target = await waitFor(async () => (await targets()).find((t) => !before.has(t.id) && t.url === url), 15000);
    if (!target) return verdict(false, NAME, `no view target for ${url}`), [];
    view = cdp(target.webSocketDebuggerUrl);
    await view.ready;
    const inView = evaluator(view);
    await waitFor(() => inView(`document.getElementById("img")?.complete === true`), 10000);
    const marker = `menu-tour-${Date.now()}`;
    await clipboardWrite(app, marker);
    if (!(await rightClick(view, inView))) return verdict(false, NAME, "the image was not found in the page"), [];
    await sleep(1000);
    const refused = pickFourth();
    if (refused) return [`SKIP ${NAME} — ${process.platform}: ${refused}`];
    const want = `${url}a.png`;
    const copied = await waitFor(async () => { const t = await clipboardText(app); return t === want ? t : null; }, 5000);
    verdict(copied === want, NAME, `clipboard ${JSON.stringify(copied ?? (await clipboardText(app)))}, want ${want}, marker ${marker}`);
    return [];
  } catch (error) {
    verdict(false, NAME, error.message);
    return [];
  } finally {
    view?.close();
    await inApp(bridge("place", null)).catch(() => {});
    await inApp(bridge("close", TAB)).catch(() => {});
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}
