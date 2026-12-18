// The line protocol between main and the macOS docking helper (macDockHelper.js, ruling S10).
// Main checks every argument before it is written, so a bad number never reaches the helper; the
// helper checks again (MD25). The command list is the helper's whole surface (MD17).

const MAX_COORD = 1e6;
const PID_MAX = 0x7fffffff;
const WINDOW_MAX = 0xffffffff;

const isInt = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
const KINDS = {
  pid: (v) => isInt(v, 1, PID_MAX),
  window: (v) => isInt(v, 1, WINDOW_MAX),
  index: (v) => isInt(v, 0, 1000),
  coord: (v) => Number.isFinite(v) && Math.abs(v) <= MAX_COORD,
  extent: (v) => Number.isFinite(v) && v >= 1 && v <= MAX_COORD,
  prompt: (v) => v === "prompt" || v === "check",
  flag: (v) => v === 0 || v === 1,
};

export const COMMANDS = Object.freeze({
  ping: [],
  allow: ["pid"],
  drop: ["pid"],
  trust: ["prompt"],
  windows: ["pid"],
  bind: ["pid", "index"],
  frame: ["pid"],
  set: ["pid", "coord", "coord", "extent", "extent"],
  order: ["window", "window"],
  hide: ["pid"],
  unhide: ["pid"],
  hidden: ["pid"],
  follow: ["window", "pid", "coord", "coord", "coord", "coord", "flag"],
  unfollow: [],
});

/** One request line, or a thrown error naming the bad argument; never a line the helper must guess at. */
export function encode(id, command, args = []) {
  const kinds = COMMANDS[command];
  if (!Object.hasOwn(COMMANDS, command)) throw new Error(`unknown command ${command}`);
  if (!isInt(id, 1, Number.MAX_SAFE_INTEGER)) throw new Error("bad id");
  if (args.length !== kinds.length) throw new Error(`${command} takes ${kinds.length} arguments`);
  kinds.forEach((kind, i) => { if (!KINDS[kind](args[i])) throw new Error(`${command} argument ${i} is not a ${kind}`); });
  return [id, command, ...args].join(" ") + "\n";
}

/** The answer object with its numeric id, or null for a line that is not one. */
export function parseReply(line) {
  let value;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value) || !isInt(value.id, 1, Number.MAX_SAFE_INTEGER)) return null;
  return value;
}
