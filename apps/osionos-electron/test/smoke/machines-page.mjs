// The app's page as the machines smoke drives it: real mouse presses at an element's centre, typing
// into a field found by its label, screenshots of the whole window, and the app's own /api called
// from inside the page (its origin, its session).
// Caveat: until() polls every 250 ms up to its timeout; a host slower than that reads FAIL, never
// a pass. An element is found by its accessible name, so a renamed label reads FAIL (noisy, safe).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { sleep } from "./smoke-cdp.mjs";
import { screenPng } from "./machines-screen.mjs";

export async function until(read, accept = Boolean, timeoutMs = 10_000) {
  let last;
  for (let waited = 0; waited <= timeoutMs; waited += 250) {
    last = await read().catch(() => undefined);
    if (accept(last)) return last;
    await sleep(250);
  }
  return last;
}

const NAMED_KEYS = { Backspace: 8, Tab: 9, Enter: 13, Escape: 27, End: 35, Home: 36, ArrowUp: 38, ArrowDown: 40, Delete: 46, F2: 113 };

// `c` is a smoke-cdp session on the app's page.
export function page(c, shots) {
  const evaluate = async (expression) => {
    const answer = await c.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression });
    if (answer.result?.exceptionDetails) throw new Error(answer.result.exceptionDetails.exception?.description ?? "evaluate failed");
    return answer.result?.result?.value;
  };
  // The centre of the first element matching `finder` (a JS expression over `document`), or null.
  const centre = (finder) => evaluate(`(() => {
    const node = ${finder};
    if (!node) return null;
    node.scrollIntoView({ block: "nearest" });
    const box = node.getBoundingClientRect();
    return box.width && box.height ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;
  })()`);
  // A press at window coordinates; the browser routes it into whichever frame is drawn there.
  const clickAt = async (x, y, clicks = 1, button = "left") => {
    await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    for (let clickCount = 1; clickCount <= clicks; clickCount++) {
      await c.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, clickCount });
      await c.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, clickCount });
    }
  };
  // A person hovers before pressing, and a hover can reveal and move the target: a section's actions
  // stay sr-only (1px) until the header is hovered. So hover, then aim again at where it now is.
  const press = async (finder) => {
    const seen = await until(() => centre(finder));
    if (!seen) return false;
    await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: seen.x, y: seen.y });
    const at = (await centre(finder)) ?? seen;
    await clickAt(at.x, at.y);
    return true;
  };
  // A named key's code is its own (F2 is not "F"); a letter's is its upper case.
  const key = (keyName, code = keyName, modifiers = 0) => ["keyDown", "keyUp"].reduce((done, type) => done.then(() => c.send("Input.dispatchKeyEvent", { type, key: keyName, code, modifiers, windowsVirtualKeyCode: NAMED_KEYS[keyName] ?? keyName.toUpperCase().charCodeAt(0) })), Promise.resolve());
  const scheme = (value) => c.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
  const byName = (name, tag = "button") => `[...document.querySelectorAll(${JSON.stringify(tag)})].find((node) => (node.getAttribute("aria-label") || node.textContent).trim() === ${JSON.stringify(name)})`;
  const byLabel = (label) => `(() => { const l = [...document.querySelectorAll("label")].find((node) => node.textContent.trim() === ${JSON.stringify(label)}); return l && document.getElementById(l.htmlFor); })()`;
  const byAria = (label) => `document.querySelector(${JSON.stringify(`[aria-label="${label}"]`)})`;
  // Replace a field's text the way a person does: click into it, select all, type.
  const fill = async (finder, text) => {
    if (!(await press(finder))) return false;
    await evaluate(`(${finder})?.select?.()`);
    await c.send("Input.insertText", { text });
    return (await evaluate(`(${finder})?.value`)) === text;
  };
  let order = 0;
  const shot = async (name) => {
    const image = await c.send("Page.captureScreenshot", { format: "png" });
    const file = join(shots, `${String(++order).padStart(2, "0")}-${name}.png`);
    writeFileSync(file, Buffer.from(image.result.data, "base64"));
    return file;
  };
  // The X screen, main's boxes in it; null when the framebuffer cannot be read.
  const screen = (name) => {
    const png = screenPng();
    if (!png) return null;
    const file = join(shots, `${String(++order).padStart(2, "0")}-${name}.png`);
    writeFileSync(file, png);
    return file;
  };
  // The page's own fetch with its session token (the token never leaves the page).
  const api = (method, path, body) => evaluate(`(async () => {
    const token = Object.values(localStorage).join(" ").match(/osionos_v1\\.[\\w-]+\\.[\\w-]+/)?.[0];
    const r = await fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: ${body === undefined ? "undefined" : JSON.stringify(JSON.stringify(body))} });
    return { status: r.status, body: await r.json().catch(() => null) };
  })()`);
  const text = (finder) => evaluate(`(${finder})?.innerText ?? null`);
  return { evaluate, centre, clickAt, press, key, scheme, fill, shot, screen, api, text, byName, byLabel, byAria, send: c.send };
}

// The section of one machine (or of "This computer") in the Explorer.
export const sectionOf = (title) => `document.querySelector(${JSON.stringify(`section[aria-label="${title}"]`)})`;
