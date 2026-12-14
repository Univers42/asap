// The app://files frames as the machines smoke sees them: each one is its own DevTools target (a
// cross-origin frame runs in its own process), attached once and kept, so its console, CSP reports
// and HTTP answers are counted with the page's. A press inside a frame is a real press at window
// coordinates: the iframe's place in the page plus the element's place in the frame.
// Caveat: a frame is attached when live() first sees it; lines it logged before that are not seen
// (under-reports errors), and a frame that opened and closed between two live() calls is never
// attached. find() polls through until(): a host slower than its timeout reads FAIL, never a pass.
import { CDP_HTTP, cdp } from "./smoke-cdp.mjs";
import { until } from "./machines-page.mjs";

export const FILES_PAGE = "app://files/index.html";

async function evaluateIn(session, expression) {
  const answer = await session.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression });
  if (answer.result?.exceptionDetails) throw new Error(answer.result.exceptionDetails.exception?.description ?? "evaluate failed");
  return answer.result?.result?.value;
}

// `p` is the page driver (machines-page.mjs); presses go through the page, the browser routes them.
export function frames(p) {
  const attached = new Map();
  const live = async () => {
    const list = await (await fetch(`${CDP_HTTP}/json`)).json();
    const files = list.filter((target) => target.url.startsWith(FILES_PAGE));
    for (const target of files) {
      if (attached.has(target.id)) continue;
      const session = cdp(target.webSocketDebuggerUrl);
      attached.set(target.id, { id: target.id, session });
      await session.ready;
      for (const domain of ["Runtime", "Log", "Network"]) await session.send(`${domain}.enable`).catch(() => undefined);
    }
    return files.map((target) => ({ ...attached.get(target.id), url: target.url }));
  };
  const evaluate = (frame, expression) => evaluateIn(frame.session, expression);
  // The first live frame for which `url(url, frame)` holds and whose page answers `probe` truthy.
  const find = (url, probe = "true", timeoutMs = 10_000) => until(async () => {
    for (const frame of await live()) if (url(frame.url, frame) && await evaluate(frame, probe).catch(() => false)) return frame;
    return null;
  }, Boolean, timeoutMs);
  // `iframe` finds the frame's element in the page; `point` is an expression giving {x, y} inside
  // the frame, or null. The answer is in window coordinates.
  const pointIn = async (frame, iframe, point) => {
    const outer = await p.evaluate(`(() => { const r = (${iframe})?.getBoundingClientRect(); return r && r.width ? { x: r.x, y: r.y } : null; })()`);
    const inner = await evaluate(frame, point).catch(() => null);
    return outer && inner ? { x: outer.x + inner.x, y: outer.y + inner.y } : null;
  };
  // `finder` finds the element inside the frame; the point is near its left end, mid-height.
  const at = (frame, iframe, finder) => pointIn(frame, iframe, `(() => {
    const node = ${finder};
    if (!node) return null;
    node.scrollIntoView({ block: "nearest" });
    const r = node.getBoundingClientRect();
    return r.width && r.height ? { x: r.x + Math.min(40, r.width / 2), y: r.y + r.height / 2 } : null;
  })()`);
  const press = async (frame, iframe, finder, clicks = 1, buttonName = "left") => {
    const spot = await until(() => at(frame, iframe, finder));
    if (!spot) return false;
    await p.clickAt(spot.x, spot.y, clicks, buttonName);
    return spot;
  };
  const rightPress = (frame, iframe, finder) => press(frame, iframe, finder, 1, "right");
  const events = () => [...attached.values()].flatMap((frame) => frame.session.events);
  const close = () => { for (const frame of attached.values()) frame.session.close(); };
  return { live, find, evaluate, pointIn, at, press, rightPress, events, close };
}

// The page's iframe of one machine's folders, and the widest files frame of a shown tab outside the
// sidebar. A machine file's tab frames the same scoped URL (MW71), so the folders frame is the one in
// the sidebar. A kept tab stays mounted under content-visibility: hidden with its old box, so a frame
// is only a target while its slot carries data-tab-visible.
export const machineIframe = (id) => `[...document.querySelectorAll(${JSON.stringify(`iframe[src="${FILES_PAGE}?machine=${id}"]`)})].find((f) => f.closest("aside") || f.closest("section"))`;
export const paneIframe = `[...document.querySelectorAll("iframe")].filter((f) => f.src.startsWith(${JSON.stringify(FILES_PAGE)}) && !f.closest("aside") && !f.closest("section") && f.closest("[data-tab-visible]")).sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width)[0]`;
// In the page: the titles of the workspace tabs (TabButton carries data-tab-id and the title).
export const tabTitles = `[...document.querySelectorAll("[data-tab-id]")].map((t) => t.getAttribute("title")).filter(Boolean)`;
// Inside a frame: a tree row or a picker option by its name, and a button by its text.
export const treeRow = (name) => `[...document.querySelectorAll("[role=treeitem]")].find((n) => n.getAttribute("aria-label") === ${JSON.stringify(name)})`;
export const option = (name) => `[...document.querySelectorAll("[role=listbox] [role=option]")].find((n) => n.textContent.trim() === ${JSON.stringify(name)})`;
export const button = (name) => `[...document.querySelectorAll("button")].find((n) => (n.getAttribute("aria-label") || n.textContent).trim() === ${JSON.stringify(name)})`;
