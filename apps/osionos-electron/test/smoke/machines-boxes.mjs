// Answers main's native boxes the way the owner would, with the keyboard, under Xvfb with no window
// manager: the box is the visible X window that was not there before it opened; it gets the input
// focus, then the keys a person presses. Every box's default button is its Cancel, so the keys
// move off it first.
// Caveat: a box is found by "a new visible window", polled every 200 ms for 10 s; a host slower to
// draw it reads FAIL (no box), never a pass. Which button the keys land on is judged by the
// outcome the caller reads afterwards (an HTTP answer, a section), not by reading the box itself.
// A window under 60 px tall is a hover tooltip, not a box (Chromium draws a frame's title, e.g.
// "File on this computer", as its own 153x26 window): a box drawn that short would be missed.
import { execFileSync } from "node:child_process";
import { sleep } from "./smoke-cdp.mjs";

export const xdotool = (...args) => {
  try { return execFileSync("xdotool", args, { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; }
};
export const visibleWindows = () => new Set(xdotool("search", "--onlyvisible", "--name", "").split("\n").filter(Boolean));
// A window's place and size on the X screen, or null once it is gone.
export function geometryOf(id) {
  const out = xdotool("getwindowgeometry", id);
  const at = /Position: (-?\d+),(-?\d+)/.exec(out); const size = /Geometry: (\d+)x(\d+)/.exec(out);
  return at && size ? { x: Number(at[1]), y: Number(at[2]), w: Number(size[1]), h: Number(size[2]) } : null;
}
const heightOf = (id) => geometryOf(id)?.h ?? 0;
const TOOLTIP_MAX_HEIGHT = 60;

// Main refuses a box while one is up or after three in 10 s (hostFsBoxes.mjs createBoxLimiter).
const BOX_SPACING_MS = 3600;

const newWindows = (known) => [...visibleWindows()].filter((id) => !known.has(id) && heightOf(id) >= TOOLTIP_MAX_HEIGHT);

export function boxes() {
  let known = visibleWindows();
  let lastBox = 0;
  const awaitBox = async () => {
    for (let waited = 0; waited <= 10_000; waited += 200) {
      const fresh = newWindows(known);
      if (fresh.length) { lastBox = Date.now(); return fresh.at(-1); }
      await sleep(200);
    }
    return null;
  };
  return {
    // The windows open now are the app's own; every later one is a box.
    settle() { known = visibleWindows(); },
    // Waits until the last box is far enough back for main to draw the next one.
    async pace() { while (Date.now() - lastBox < BOX_SPACING_MS) await sleep(200); },
    // Waits out main's box cap (3 boxes per 10 s, native/hostFsLimits.mjs picks/pickWindowMs): an add
    // asks twice, so one right after another add's boxes is refused 429.
    async rested() { while (Date.now() - lastBox < 10_500) await sleep(200); },
    // Answer the next box: `keys` are xdotool key names ("Tab", "Return"); `drawn` runs once the
    // box is up, before the keys. Returns the box's window name, or null when no box opened.
    async answer(keys, drawn) {
      const id = await awaitBox();
      if (!id) return null;
      const name = xdotool("getwindowname", id);
      if (drawn) { await sleep(500); await drawn(); }
      xdotool("windowfocus", "--sync", id);
      await sleep(300);
      for (const key of keys) { xdotool("key", key); await sleep(150); }
      for (let waited = 0; waited <= 5000 && visibleWindows().has(id); waited += 200) await sleep(200);
      return name || "(no name)";
    },
    async open() { return Boolean(await awaitBox()); },
    // True when no window opened since settle(): a step that must ask nothing reads it at once.
    quiet() { return newWindows(known).length === 0; },
    // Whether a box is up right now, without waiting for one.
    isUp() { return [...visibleWindows()].some((id) => !known.has(id)); },
  };
}

// Every box lists Cancel first, as its default, and the yes second (MS47).
export const YES_SECOND = ["Tab", "Return"];
export const CANCEL = ["Escape"];
