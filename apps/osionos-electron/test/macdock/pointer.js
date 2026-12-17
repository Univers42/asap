// Real input for the S10 measurement pass (MD4, MD5, MD16, MD27), run ON THE MAC by the drivers:
//   osascript -l JavaScript pointer.js <command> <args…>
// Test tooling, never shipped: the product sends no events (MD17); only this script does, to play
// the user. Each command prints "<event> <epochMs>" lines so a driver lines them up with the
// oracle trace.
//   click x y [cmd]                    left click at a global point (cmd = hold Command)
//   drag x0 y0 x1 y1 steps stepMs      press, move in steps, release ("down t", "up t")
//   key code [cmd]                     one key press (Tab 48, Return 36, Escape 53)
//   type text                          a-z, 0-9 and space on a US layout
//   cmdtab                             Command-Tab once (back to the previous app)
//   dockicon title                     "count x y" of Dock items with that title (centre of the first)
//   axtext pid                         JSON string: the value of the first text area of the
//                                      app's focused window, read through AX
// Caveat: unverified on a Mac until the first measurement pass; CGEvent struct passing by a JS
// object ({x, y}) is the documented JXA bridge, but a JXA build that drops it posts nothing and
// every case reads as a miss (over-reports failure, never a pass). Events go to whatever is under
// the point or frontmost: a locked console takes them, so drivers call guard.sh first.
// Caveat: `type` maps keys on a US layout only; another layout types other characters, and the
// MD16 grader then reads "misdirected" (over-reports).
ObjC.import("CoreGraphics");
ObjC.import("ApplicationServices");

const DOWN = 1;
const UP = 2;
const MOVED = 5;
const DRAGGED = 6;
const HID_TAP = 0;
const CMD_FLAG = 0x100000;
const CMD_KEY = 55;
const TAB_KEY = 48;
const KEYS = { a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13, e: 14, r: 15,
  y: 16, t: 17, 1: 18, 2: 19, 3: 20, 4: 21, 6: 22, 5: 23, 9: 25, 7: 26, 8: 28, 0: 29, o: 31, u: 32,
  i: 34, p: 35, l: 37, j: 38, k: 40, n: 45, m: 46, " ": 49 };

const out = [];
const stamp = (event) => out.push(`${event} ${Date.now()}`);
const num = (s) => {
  const n = Number(s);
  if (!Number.isFinite(n)) throw new Error(`not a number: ${s}`);
  return n;
};

function mouse(type, x, y, flags) {
  const e = $.CGEventCreateMouseEvent(null, type, { x, y }, 0);
  if (flags) $.CGEventSetFlags(e, flags);
  $.CGEventPost(HID_TAP, e);
}
function key(code, down, flags) {
  const e = $.CGEventCreateKeyboardEvent(null, code, down);
  if (flags) $.CGEventSetFlags(e, flags);
  $.CGEventPost(HID_TAP, e);
}
function press(code, flags) {
  key(code, true, flags);
  delay(0.01);
  key(code, false, flags);
}

function axValue(el, attr) {
  const r = Ref();
  if ($.AXUIElementCopyAttributeValue(el, $(attr), r) !== 0) return null;
  return ObjC.castRefToObject(r[0]);
}
function firstText(el, depth) {
  if (depth > 12 || !el) return null;
  const role = axValue(el, "AXRole");
  if (role && ["AXTextArea", "AXTextField"].includes(role.js)) {
    const v = axValue(el, "AXValue");
    return v ? String(v.js) : "";
  }
  const kids = axValue(el, "AXChildren");
  if (!kids) return null;
  for (let i = 0; i < kids.count; i++) {
    const found = firstText(kids.objectAtIndex(i), depth + 1);
    if (found !== null) return found;
  }
  return null;
}
// Caveat: reads an AXValue point/size from its CFCopyDescription text ("x:… y:…" / "w:… h:…"),
// because the bridged AXValueGetValue crashes osascript (exit 139, MD25). A macOS that changes the
// description format yields null, and the MD5 Dock case is skipped, never passed.
function pairOf(el, attr) {
  const v = axValue(el, attr);
  if (!v) return null;
  const text = ObjC.castRefToObject($.CFCopyDescription(v)).js;
  const m = /(?:x|w):\s*(-?[\d.]+)\s+(?:y|h):\s*(-?[\d.]+)/u.exec(text);
  return m ? [Number(m[1]), Number(m[2])] : null;
}
function dockItems(title) {
  const dock = $.NSRunningApplication.runningApplicationsWithBundleIdentifier("com.apple.dock").firstObject;
  const list = axValue($.AXUIElementCreateApplication(dock.processIdentifier), "AXChildren");
  const found = [];
  const lists = list ? Array.from({ length: list.count }, (_, i) => list.objectAtIndex(i)) : [];
  for (const l of lists) {
    const kids = axValue(l, "AXChildren");
    for (let i = 0; kids && i < kids.count; i++) {
      const item = kids.objectAtIndex(i);
      const t = axValue(item, "AXTitle");
      if (t && t.js === title) found.push(item);
    }
  }
  return found;
}

const COMMANDS = {
  click(a) {
    const flags = a[2] === "cmd" ? CMD_FLAG : 0;
    const [x, y] = [num(a[0]), num(a[1])];
    mouse(MOVED, x, y, 0);
    stamp("down");
    mouse(DOWN, x, y, flags);
    delay(0.02);
    mouse(UP, x, y, flags);
    stamp("up");
  },
  drag(a) {
    const [x0, y0, x1, y1, steps, stepMs] = a.map(num);
    mouse(MOVED, x0, y0, 0);
    stamp("down");
    mouse(DOWN, x0, y0, 0);
    for (let i = 1; i <= steps; i++) {
      delay(stepMs / 1000);
      mouse(DRAGGED, x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps, 0);
    }
    mouse(UP, x1, y1, 0);
    stamp("up");
  },
  key(a) {
    stamp("key");
    press(num(a[0]), a[1] === "cmd" ? CMD_FLAG : 0);
  },
  type(a) {
    const text = a.join(" ");
    for (const ch of text) if (!(ch in KEYS)) throw new Error(`no key for '${ch}'`);
    stamp("type");
    for (const ch of text) press(KEYS[ch], 0);
  },
  cmdtab() {
    key(CMD_KEY, true, CMD_FLAG);
    stamp("cmdtab");
    press(TAB_KEY, CMD_FLAG);
    key(CMD_KEY, false, 0);
  },
  dockicon(a) {
    const items = dockItems(a.join(" "));
    const p = items.length ? pairOf(items[0], "AXPosition") : null;
    const z = items.length ? pairOf(items[0], "AXSize") : null;
    out.push(p && z ? `${items.length} ${Math.round(p[0] + z[0] / 2)} ${Math.round(p[1] + z[1] / 2)}` : `${items.length} 0 0`);
  },
  axtext(a) {
    const win = axValue($.AXUIElementCreateApplication(num(a[0])), "AXFocusedWindow");
    out.push(JSON.stringify(win ? firstText(win, 0) : null));
  },
};

// osascript calls run(argv) and prints what it returns.
function run(argv) {
  const command = COMMANDS[argv[0]];
  if (!command) throw new Error(`unknown command: ${argv[0]}`);
  command(argv.slice(1));
  return out.join("\n");
}
