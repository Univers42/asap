// Answers main's native boxes the way the owner would, with the keyboard, under Xvfb with no window
// manager: the box is the visible X window that was not there before it opened; it gets the input
// focus, then the keys a person presses. Every box's default button is its Cancel, so the keys
// move off it first.
// Caveat: a box is found by "a new visible window", polled every 200 ms for 10 s; a host slower to
// draw it reads FAIL (no box), never a pass. Which button the keys land on is judged by the
// outcome the caller reads afterwards (an HTTP answer, a section), not by reading the box itself.
import { execFileSync } from "node:child_process";
import { sleep } from "./smoke-cdp.mjs";

const xdotool = (...args) => {
  try { return execFileSync("xdotool", args, { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; }
};
const visible = () => new Set(xdotool("search", "--onlyvisible", "--name", "").split("\n").filter(Boolean));

export function boxes() {
  let known = visible();
  const awaitBox = async () => {
    for (let waited = 0; waited <= 10_000; waited += 200) {
      const fresh = [...visible()].filter((id) => !known.has(id));
      if (fresh.length) return fresh.at(-1);
      await sleep(200);
    }
    return null;
  };
  return {
    // The windows open now are the app's own; every later one is a box.
    settle() { known = visible(); },
    // Answer the next box: `keys` are xdotool key names ("Tab", "Return"). Returns the box's
    // window name, or null when no box opened.
    async answer(keys) {
      const id = await awaitBox();
      if (!id) return null;
      const name = xdotool("getwindowname", id);
      xdotool("windowfocus", "--sync", id);
      await sleep(300);
      for (const key of keys) { xdotool("key", key); await sleep(150); }
      for (let waited = 0; waited <= 5000 && visible().has(id); waited += 200) await sleep(200);
      return name || "(no name)";
    },
    async open() { return Boolean(await awaitBox()); },
  };
}

// Box 1 and box 2 list the yes button first, default on the second; box 3 lists Cancel first.
export const YES_FIRST = ["shift+Tab", "Return"];
export const YES_SECOND = ["Tab", "Return"];
export const CANCEL = ["Escape"];
