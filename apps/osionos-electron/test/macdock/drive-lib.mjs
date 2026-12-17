// The copy's page as the measurement drivers see it: CDP evaluate against the app://osionos page,
// the page's own programs.* calls, and page geometry turned into global screen points. Every test-
// only DOM node (the click pad, the secret field) carries data-macdock and is removed by cleanup().
// Caveat: page → screen uses screenX/Y plus the outer-inner height gap as the content origin; a
// window with a side frame or a page zoom other than 1 places clicks off by that frame or factor.
import { oracle, options, sleep, waitFor, windowsOf } from "./mac-env.mjs";

export async function connect(port) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = list.find((t) => t.type === "page" && t.url.startsWith("app://osionos"));
  if (!page) throw new Error(`no app://osionos page on port ${port}: ${list.map((t) => t.url).join(", ")}`);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let next = 1;
  const waiting = new Map();
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    const w = waiting.get(msg.id);
    if (!w) return;
    waiting.delete(msg.id);
    if (msg.error) w.reject(new Error(msg.error.message));
    else if (msg.result.exceptionDetails) w.reject(new Error(msg.result.exceptionDetails.exception?.description ?? "page threw"));
    else w.resolve(msg.result.result?.value);
  };
  /** Evaluates an expression in the page (a promise is awaited); returns its JSON value. */
  const evaluate = (expression) => new Promise((resolve, reject) => {
    const id = next++;
    waiting.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
  });
  return { evaluate, close: () => ws.close() };
}

/**
 * One docked TextEdit as the drivers use it: the copy's host window, the program pid and window,
 * the page rect and its frame in screen points. open() records every programs:state message.
 */
export async function dockSession(page, copyPid, tabId = "macdock-1") {
  await page.evaluate(`(() => { window.__dockStates = []; window.__dockOff?.();
    window.__dockOff = window.osionosDesktop.programs.onState((m) => window.__dockStates.push({ ...m, t: Date.now() })); })()`);
  const list = await page.evaluate("window.osionosDesktop.systemApps.list()");
  const app = list.apps.find((a) => a.name === "TextEdit");
  if (!app) throw new Error("TextEdit is not in systemApps.list()");
  const host = windowsOf(copyPid).sort((a, b) => b.w * b.h - a.w * a.h)[0];
  const geometry = await page.evaluate(`({ x: screenX, y: screenY + outerHeight - innerHeight, w: innerWidth, h: innerHeight })`);
  const rect = { x: Math.round(geometry.w * 0.35), y: Math.round(geometry.h * 0.25), width: Math.round(geometry.w * 0.4), height: Math.round(geometry.h * 0.5) };
  const frame = { x: geometry.x + rect.x, y: geometry.y + rect.y, w: rect.width, h: rect.height };
  const s = { page, copyPid, tabId, appId: app.id, host, geometry, rect, frame, prog: null };

  s.open = async () => {
    const before = new Set(windowsOf("TextEdit").map((w) => w.wid));
    const answer = await page.evaluate(`window.osionosDesktop.programs.open(${JSON.stringify(tabId)}, ${JSON.stringify(app.id)})`);
    if (!answer?.ok) throw new Error(`programs.open refused: ${JSON.stringify(answer)}`);
    s.place(rect);
    await waitFor(async () => (await s.lastState()) === "held", 15000, "the held state");
    s.prog = await waitFor(() => windowsOf("TextEdit").find((w) => !before.has(w.wid)) ?? null, 5000, "the docked TextEdit window");
    await sleep(300);
    return s.prog;
  };
  s.place = (r) => page.evaluate(`window.osionosDesktop.programs.place(${JSON.stringify(tabId)}, ${JSON.stringify(r)})`);
  s.close = () => page.evaluate(`window.osionosDesktop.programs.close(${JSON.stringify(tabId)})`);
  s.lastState = () => s.stateLog().then((log) => log.at(-1) ?? null);
  s.stateLog = async () => (await page.evaluate("window.__dockStates")).filter((m) => m.tabId === tabId).map((m) => m.state);
  /** A screen point inside the docked rect / outside it on the host (the click pad). */
  s.inside = () => [frame.x + frame.w / 2, frame.y + frame.h / 2];
  s.pad = async () => {
    const pad = await page.evaluate(`(() => { let d = document.querySelector("[data-macdock=pad]");
      if (!d) { d = document.createElement("div"); d.dataset.macdock = "pad";
        d.style.cssText = "position:fixed;left:12px;bottom:12px;width:60px;height:40px;z-index:2147483647;background:#0000";
        document.body.append(d); }
      const r = d.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    return [geometry.x + pad.x, geometry.y + pad.y];
  };
  /** The title bar of the host: a point in its top strip, left of the centre. */
  s.titleBar = () => [host.x + host.w * 0.3, host.y + 12];
  s.hasFocus = () => page.evaluate("document.hasFocus()");
  s.cleanup = () => page.evaluate(`document.querySelectorAll("[data-macdock]").forEach((n) => n.remove())`);
  return s;
}

/** The isolated copy the README's copy.sh started: --port and --pid are required. */
export async function copyFromArgv(argv) {
  const opt = options(argv, ["port", "pid"]);
  const page = await connect(Number(opt.port));
  const available = await page.evaluate("window.osionosDesktop.programs?.available()");
  if (!available?.available) throw new Error(`programs.available() = ${JSON.stringify(available)}: start the copy with ASAP_MAC_DOCK=1`);
  return { opt, page, copyPid: Number(opt.pid) };
}

/** The window under a screen point, per the oracle: { pid, wid, owner }. */
export function topAt(x, y) {
  const [pid, wid, ...owner] = oracle("top", Math.round(x), Math.round(y)).trim().split(" ");
  return { pid: Number(pid), wid: Number(wid), owner: owner.join(" ") };
}
