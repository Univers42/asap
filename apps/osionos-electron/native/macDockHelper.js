// The macOS docking helper (ruling S10, MD3–MD27): one long-lived `/usr/bin/osascript -l JavaScript`
// child of main. One request per stdin line `<id> <command> <args…>`, one JSON line per answer on
// stdout carrying the same id. stdin EOF ends the process (MD25: no orphan when main dies).
// It reads only window numbers, pids, layers and bounds (MD7), touches only pids main allowed (MD9),
// and sends the program no events, keys, AX actions or focus (MD17): position, size, window list,
// trust and app hide/unhide are its whole surface. It never reads the frontmost app (MD26).
// Caveat: JXA cannot pass a C struct by pointer, so every AXValue and the pollfd go through
// ObjC.bindFunction with a `void *` into NSData bytes (little-endian float64 pairs, MD25). A JXA
// build that drops bindFunction breaks docking; the bridged AXValue path crashed with exit 139.
ObjC.import("ApplicationServices");
ObjC.import("CoreGraphics");
ObjC.import("AppKit");
ObjC.bindFunction("AXValueCreate", ["id", ["unsigned int", "void *"]]);
ObjC.bindFunction("AXValueGetValue", ["bool", ["id", "unsigned int", "void *"]]);
ObjC.bindFunction("poll", ["int", ["void *", "unsigned int", "int"]]);

const AX_POINT = 1;
const AX_SIZE = 2;
const ON_SCREEN = 1;
const INCLUDING_WINDOW = 8;
const EXCLUDE_DESKTOP = 16;
// Caveat: 4 ms is a floor, not a period — each tick also lists the host's bounds (~0.5–3 ms).
const FOLLOW_TICK_MS = 4;
// MD19: the follow ends 100 ms after the host's last change.
const FOLLOW_IDLE_S = 0.1;
// LB16 (option 3a, off unless main asks): the follow places the program where the host will be
// this long from now, at the host's last measured speed. Half the host's step interval during a
// real drag (23–33 ms, MD-RESULTS), so the trail and the overshoot at a stop each get about half.
// Caveat: estimated from a TextEdit drag (N=3); the AX set lag of other programs is not known. At
// a stop the lead stays until a step interval passes with no move, so the program overshoots by
// speed × 12 ms (8 px at 667 px/s) for about one step plus the AX lag: the Mac run M7 measures it.
const LEAD_HORIZON_S = 0.012;
// Caveat: bounds the overshoot at a stop; a drag faster than 1333 px/s still trails by the excess.
const LEAD_MAX_PX = 16;
// Two host samples closer than this give a speed made of timing noise (the tick itself is 4 ms).
// Caveat: set by the ruling (LB16), not measured; a host stepping faster than this has its speed
// averaged over two or more steps, which lags a sharp speed change by one sample.
const LEAD_MIN_DT_S = 0.004;
const MAX_COORD = 1e6;
// Every AX call of this process gives up after this long. The system default is about 6 s, past
// main's 1 s answer deadline (macDockClient.mjs ANSWER_MS): one call on a program still starting
// got the helper killed as not answering, and three such deaths turned docking off (MDR8 run3,
// VS Code, 2026-12-18). A call that gives up answers -25204, which the match reads as not ready.
// Caveat: a program that answers AX slower than this is never docked; it is read as still starting
// until the match's 10 s ends, then left outside.
const AX_TIMEOUT_S = 0.25;

const allowed = {};
const lastWindows = {};
const bound = {};
let follow = null;

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function b64enc(u) {
  let s = "";
  for (let i = 0; i < u.length; i += 3) {
    const n = (u[i] << 16) | ((u[i + 1] || 0) << 8) | (u[i + 2] || 0);
    s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < u.length ? B64[(n >> 6) & 63] : "=") + (i + 2 < u.length ? B64[n & 63] : "=");
  }
  return s;
}
function b64dec(s) {
  const out = [];
  for (let i = 0; i < s.length; i += 4) {
    const v = [0, 1, 2, 3].map((k) => (s[i + k] === "=" ? 0 : B64.indexOf(s[i + k])));
    const n = (v[0] << 18) | (v[1] << 12) | (v[2] << 6) | v[3];
    out.push((n >> 16) & 255);
    if (s[i + 2] !== "=") out.push((n >> 8) & 255);
    if (s[i + 3] !== "=") out.push(n & 255);
  }
  return new Uint8Array(out);
}
const dataOf = (bytes) => $.NSMutableData.alloc.initWithBase64EncodedStringOptions($(b64enc(bytes)), 0);

function axPair(type, a, b) {
  const d = dataOf(new Uint8Array(new Float64Array([a, b]).buffer));
  return $.AXValueCreate(type, d.bytes);
}
function axGetPair(el, attr, type) {
  const r = Ref();
  if ($.AXUIElementCopyAttributeValue(el, $(attr), r) !== 0) return null;
  const value = ObjC.castRefToObject(r[0]);
  const buf = $.NSMutableData.dataWithLength(16);
  if (!$.AXValueGetValue(value, type, buf.mutableBytes)) return null;
  return Array.from(new Float64Array(b64dec(buf.base64EncodedStringWithOptions(0).js).buffer));
}
function axString(el, attr) {
  const r = Ref();
  if ($.AXUIElementCopyAttributeValue(el, $(attr), r) !== 0) return null;
  const o = ObjC.castRefToObject(r[0]);
  return o && o.js !== undefined ? String(o.js) : null;
}
function frameOf(el) {
  const p = axGetPair(el, "AXPosition", AX_POINT);
  const s = axGetPair(el, "AXSize", AX_SIZE);
  return p && s ? { x: p[0], y: p[1], w: s[0], h: s[1] } : null;
}

function windowList(options, relativeTo) {
  return ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(options, relativeTo))) || [];
}
function boundsOf(e) {
  const b = e.kCGWindowBounds;
  return { x: b.X, y: b.Y, w: b.Width, h: b.Height };
}
// MD8: exact pixel equality after rounding; AX reports points, the window server points too.
const sameBounds = (a, b) => ["x", "y", "w", "h"].every((k) => Math.round(a[k]) === Math.round(b[k]));

// An app that is still starting answers "cannot complete" (-25204) or "no value" (-25212): a cold
// Calculator for ~346 ms (macOS 27.2.1, 2026-12-18). Only "API disabled" (-25211) means no trust.
const AX_NOT_READY = [-25204, -25212];
const AX_API_DISABLED = -25211;
function axError(code) {
  if (code === AX_API_DISABLED) return "not_trusted";
  return AX_NOT_READY.indexOf(code) >= 0 ? "not_ready" : "no_ax";
}

function axWindows(pid) {
  const r = Ref();
  const code = $.AXUIElementCopyAttributeValue($.AXUIElementCreateApplication(pid), $("AXWindows"), r);
  if (code !== 0) return { err: axError(code), code };
  const arr = ObjC.castRefToObject(r[0]);
  const wins = [];
  for (let i = 0; i < arr.count; i++) wins.push(arr.objectAtIndex(i));
  return { wins };
}

// MD8, MD10: each AX window of the pid with its subrole and the one layer-0 entry of that pid with
// exactly its bounds; "none" or "ambiguous" otherwise.
function windowsOf(pid) {
  const read = axWindows(pid);
  if (read.err) return { err: read.err, code: read.code };
  const wins = read.wins;
  lastWindows[pid] = wins;
  const cg = windowList(ON_SCREEN | EXCLUDE_DESKTOP, 0).filter((e) => e.kCGWindowLayer === 0 && e.kCGWindowOwnerPID === pid).map((e) => ({ n: e.kCGWindowNumber, ...boundsOf(e) }));
  return {
    wins: wins.map((w, i) => {
      const f = frameOf(w);
      const hits = f ? cg.filter((c) => sameBounds(f, c)) : [];
      return { i, std: axString(w, "AXSubrole") === "AXStandardWindow", frame: f, n: hits.length === 1 ? hits[0].n : 0, why: hits.length === 1 ? "ok" : hits.length ? "ambiguous" : "none" };
    }),
  };
}

// MD5, MD6: the window directly below the program in layer 0 (the host excluded), and the
// topmost on-screen window with a layer below 0. A window above layer 0 is never returned.
function orderOf(progN, hostN) {
  const all = windowList(ON_SCREEN, 0);
  const layer0 = all.filter((e) => e.kCGWindowLayer === 0);
  const idx = layer0.findIndex((e) => e.kCGWindowNumber === progN);
  const hostIdx = layer0.findIndex((e) => e.kCGWindowNumber === hostN);
  const below = idx < 0 ? undefined : layer0.slice(idx + 1).find((e) => e.kCGWindowNumber !== hostN);
  const desktop = all.find((e) => e.kCGWindowLayer < 0);
  return { prog: idx >= 0, host: hostIdx >= 0, hostAbove: idx >= 0 && hostIdx >= 0 && hostIdx < idx, below: below ? below.kCGWindowNumber : 0, desktop: desktop ? desktop.kCGWindowNumber : 0 };
}

function runningApp(pid) {
  return $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
}

function setFrame(el, f) {
  const ep = $.AXUIElementSetAttributeValue(el, $("AXPosition"), axPair(AX_POINT, f.x, f.y));
  const es = f.w === undefined ? 0 : $.AXUIElementSetAttributeValue(el, $("AXSize"), axPair(AX_SIZE, f.w, f.h));
  return { ep, es };
}

function hostBounds(hostN) {
  const h = windowList(INCLUDING_WINDOW, hostN).find((e) => e.kCGWindowNumber === hostN);
  return h ? boundsOf(h) : null;
}

// MD4, MD19, MD27: one tick of the follow, run between reads of stdin, so a pending order or
// hide is answered within one tick. The program keeps its offset (dx, dy) and its size difference
// (dw, dh) from the host; its size is set on the first tick and whenever the host's size changes.
// Caveat: the size follow assumes the slot stretches with the window by the same amount; a slot
// that does not (a side panel taking the width) is off until the page's next place sets it exactly.
// LB16: one axis of the lead. A turn (the speed changed sign) leads by nothing until the next
// sample, so a reversal never throws the program further the old way.
const leadAxis = (speed, before) => (speed * before < 0 ? 0 : Math.max(-LEAD_MAX_PX, Math.min(LEAD_MAX_PX, Math.round(speed * LEAD_HORIZON_S))));

// LB16: the host moves in steps (~25 ms apart) while the follow ticks every 4 ms, so the speed is
// the last step over the time since the previous sample, not since the previous tick. A host still
// for longer than its last step interval has stopped: the lead goes, and the changed position makes
// followTick put the program back on the exact offset before the follow can end.
// Caveat: a drag whose steps arrive irregularly (one late step) reads as a stop for a tick and
// trails as with the toggle off; a change under 4 ms after the sample keeps the held lead.
function leadOf(h, now) {
  const s = follow.sample;
  if (!s || now < s.t) {
    follow.sample = { x: h.x, y: h.y, t: now, vx: 0, vy: 0, dt: Infinity };
    follow.lead = { x: 0, y: 0 };
  } else if (h.x === s.x && h.y === s.y) {
    if (now - s.t > Math.min(s.dt, FOLLOW_IDLE_S)) {
      Object.assign(s, { vx: 0, vy: 0, dt: Infinity });
      follow.lead = { x: 0, y: 0 };
    }
  } else if (now - s.t >= LEAD_MIN_DT_S) {
    const dt = now - s.t;
    const vx = (h.x - s.x) / dt;
    const vy = (h.y - s.y) / dt;
    follow.lead = { x: leadAxis(vx, s.vx), y: leadAxis(vy, s.vy) };
    follow.sample = { x: h.x, y: h.y, t: now, vx, vy, dt };
  }
  return follow.lead;
}

function followTick() {
  const now = $.CFAbsoluteTimeGetCurrent();
  const h = hostBounds(follow.hostN);
  const el = bound[follow.pid];
  if (!h || !el) { follow = null; return; }
  const lead = follow.extrapolate ? leadOf(h, now) : null;
  const at = lead ? (h.x + lead.x) + "," + (h.y + lead.y) : h.x + "," + h.y;
  const size = h.w + "," + h.h;
  if (at !== follow.last || size !== follow.size) {
    const resized = size !== follow.size;
    follow.last = at;
    follow.size = size;
    follow.changed = now;
    const frame = { x: h.x + follow.dx, y: h.y + follow.dy };
    if (resized) { frame.w = Math.max(1, h.w + follow.dw); frame.h = Math.max(1, h.h + follow.dh); }
    if (lead) { frame.x += lead.x; frame.y += lead.y; }
    setFrame(el, frame);
  }
  if (now - follow.changed > FOLLOW_IDLE_S) follow = null;
}

// MD25: every number is checked here too, so a fuzzed line answers an error, never a crash.
function num(s, min, max) {
  const n = Number(s);
  if (s === undefined || s === "" || !Number.isFinite(n) || n < min || n > max) throw new Error("bad_number");
  return n;
}
const int = (s, min, max) => {
  const n = num(s, min, max);
  if (!Number.isInteger(n)) throw new Error("bad_number");
  return n;
};
const windowNumber = (s) => int(s, 1, 0xffffffff);
function pidArg(s) {
  const pid = int(s, 1, 0x7fffffff);
  if (!allowed[pid]) throw new Error("pid_not_allowed");
  return pid;
}
const coord = (s) => num(s, -MAX_COORD, MAX_COORD);
const extent = (s) => num(s, 1, MAX_COORD);
function boundOf(pid) {
  const el = bound[pid];
  if (!el) throw new Error("not_bound");
  return el;
}

// MD17: this table is the whole surface; the grep test reads it.
const COMMANDS = {
  ping: () => ({ ok: true }),
  allow: (a) => { allowed[int(a[0], 1, 0x7fffffff)] = true; return { ok: true }; },
  drop: (a) => { const pid = pidArg(a[0]); delete allowed[pid]; delete bound[pid]; delete lastWindows[pid]; if (follow && follow.pid === pid) follow = null; return { ok: true }; },
  trust: (a) => ({ trusted: a[0] === "prompt" ? $.AXIsProcessTrustedWithOptions($({ AXTrustedCheckOptionPrompt: true })) : $.AXIsProcessTrusted() }),
  windows: (a) => windowsOf(pidArg(a[0])),
  bind: (a) => {
    const pid = pidArg(a[0]);
    const el = (lastWindows[pid] || [])[int(a[1], 0, 1000)];
    if (!el) return { err: "no_window" };
    bound[pid] = el;
    return { frame: frameOf(el) };
  },
  frame: (a) => {
    const el = boundOf(pidArg(a[0]));
    const f = frameOf(el);
    return f ? { frame: f } : { frame: null, code: $.AXUIElementCopyAttributeValue(el, $("AXPosition"), Ref()) };
  },
  set: (a) => setFrame(boundOf(pidArg(a[0])), { x: coord(a[1]), y: coord(a[2]), w: extent(a[3]), h: extent(a[4]) }),
  order: (a) => orderOf(windowNumber(a[0]), windowNumber(a[1])),
  hide: (a) => { const app = runningApp(pidArg(a[0])); return app.isNil() ? { err: "gone" } : { ok: app.hide }; },
  unhide: (a) => { const app = runningApp(pidArg(a[0])); return app.isNil() ? { err: "gone" } : { ok: app.unhide }; },
  hidden: (a) => { const app = runningApp(pidArg(a[0])); return app.isNil() ? { err: "gone" } : { hidden: app.hidden }; },
  follow: (a) => {
    const pid = pidArg(a[1]);
    boundOf(pid);
    const next = { hostN: windowNumber(a[0]), pid, dx: coord(a[2]), dy: coord(a[3]), dw: coord(a[4]), dh: coord(a[5]), extrapolate: int(a[6], 0, 1) === 1 };
    follow = follow && follow.pid === pid && follow.hostN === next.hostN ? Object.assign(follow, next, { changed: $.CFAbsoluteTimeGetCurrent() }) : Object.assign(next, { last: "", size: "", changed: $.CFAbsoluteTimeGetCurrent() });
    return { ok: true };
  },
  unfollow: () => { follow = null; return { ok: true }; },
};

function handle(line) {
  const parts = line.trim().split(/\s+/);
  const id = Number(parts[0]);
  const command = Object.prototype.hasOwnProperty.call(COMMANDS, parts[1]) ? COMMANDS[parts[1]] : null;
  let res;
  try {
    res = command ? command(parts.slice(2)) : { err: "unknown" };
  } catch (e) {
    res = { err: String(e.message || e) };
  }
  res.id = Number.isInteger(id) ? id : 0;
  return JSON.stringify(res);
}

// Caveat: the pollfd is fd 0, events POLLIN, packed little-endian; a big-endian Mac does not exist.
const POLL_STDIN = dataOf(new Uint8Array([0, 0, 0, 0, 1, 0, 0, 0]));

function run() {
  const stdin = $.NSFileHandle.fileHandleWithStandardInput;
  const stdout = $.NSFileHandle.fileHandleWithStandardOutput;
  let buf = "";
  for (;;) {
    if (follow && $.poll(POLL_STDIN.mutableBytes, 1, FOLLOW_TICK_MS) <= 0) {
      followTick();
      continue;
    }
    const d = stdin.availableData;
    // JXA hands NSData's length back as a string ("0" at EOF), so a strict === 0 never ended the
    // loop: a helper whose main died spun at 100 % CPU forever (Mac, 3 of 3, 2026-12-18).
    if (Number(d.length) === 0) return "";
    buf += $.NSString.alloc.initWithDataEncoding(d, 4).js;
    let k;
    while ((k = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, k);
      buf = buf.slice(k + 1);
      stdout.writeData($(handle(line) + "\n").dataUsingEncoding(4));
    }
    if (follow) followTick();
  }
}

$.AXUIElementSetMessagingTimeout($.AXUIElementCreateSystemWide(), AX_TIMEOUT_S);
run();
