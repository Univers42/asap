// A minimal X11 client for main: the requests a program pane needs (hold a program's window in a
// container main owns, place that container over ASAP's window, pass the keyboard the window
// manager gives the container on to the program) and the events it watches. No pointer or
// keyboard grab, no raw input, no screen read (devil ruling S9 PP8). Local displays only (a Unix
// socket); a network DISPLAY is refused. No dependency: the wire format is X11R7 core.
//
// Caveat: sequence numbers are 16 bits on the wire and widened against the last request sent; a
// reply more than 65 535 requests late would be paired with the wrong request. Requests here are
// awaited one batch at a time, so nothing is ever that far behind.

import net from "node:net";
import { readFile } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { join } from "node:path";

const ERROR_NAMES = ["", "BadRequest", "BadValue", "BadWindow", "BadPixmap", "BadAtom", "BadCursor", "BadFont", "BadMatch", "BadDrawable", "BadAccess", "BadAlloc", "BadColormap", "BadGContext", "BadIDChoice", "BadName", "BadLength", "BadImplementation"];
export const EVENT_MASK = { structure: 0x20000, substructureNotify: 0x80000, substructureRedirect: 0x100000, focus: 0x200000, property: 0x400000 };
const pad4 = (b) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]);
const u32s = (...n) => { const b = Buffer.alloc(4 * n.length); n.forEach((v, i) => b.writeUInt32LE(v >>> 0, 4 * i)); return b; };

// A ClientMessage event (format 32) for SendEvent: the window it is about, its type, then data.
export function clientMessage(window, type, ...data) {
  const event = Buffer.alloc(32);
  event[0] = 33;
  event[1] = 32;
  u32s(window, type, ...data).copy(event, 4);
  return event;
}

export function parseDisplay(name) {
  const m = /^(?:unix)?:(\d{1,4})(?:\.\d{1,3})?$/.exec(name ?? "");
  return m ? { number: m[1], path: `/tmp/.X11-unix/X${m[1]}` } : null;
}

// Xauthority entries: family (BE u16), then address, display number, auth name, auth data, each a
// BE u16 length and bytes. Local (256) entries count for this host only; 65535 is the wildcard.
export function cookieFor(file, number) {
  let at = 0;
  const field = () => {
    const n = file.readUInt16BE(at);
    if (at + 2 + n > file.length) throw new RangeError("truncated");
    at += 2 + n;
    return file.subarray(at - n, at);
  };
  try {
    while (at < file.length) {
      const family = file.readUInt16BE(at);
      at += 2;
      const [address, num, name, data] = [field().toString("latin1"), field().toString("latin1"), field().toString("latin1"), field()];
      const here = family === 65535 || (family === 256 && address === hostname());
      if (here && (num === number || num === "") && name === "MIT-MAGIC-COOKIE-1") return Buffer.from(data);
    }
  } catch {
    return null;
  }
  return null;
}

function decodeEvent(p) {
  const code = p[0] & 0x7f;
  const at = (o) => p.readUInt32LE(o);
  switch (code) {
    case 9: case 10: return { type: code === 9 ? "focusIn" : "focusOut", detail: p[1], window: at(4), mode: p[8] };
    case 17: return { type: "destroy", event: at(4), window: at(8) };
    case 18: return { type: "unmap", event: at(4), window: at(8) };
    case 19: return { type: "map", event: at(4), window: at(8) };
    case 21: return { type: "reparent", event: at(4), window: at(8), parent: at(12) };
    case 22: return { type: "configure", event: at(4), window: at(8), x: p.readInt16LE(16), y: p.readInt16LE(18), width: p.readUInt16LE(20), height: p.readUInt16LE(22) };
    case 28: return { type: "property", window: at(4), atom: at(8), deleted: p[16] === 1 };
    case 33: return { type: "client", window: at(4), atom: at(8), data: [at(12), at(16), at(20)] };
    default: return { type: "other", code };
  }
}

function openSocket(path, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(path);
    const timer = setTimeout(() => { socket.destroy(); reject(new Error(`X11: no answer from ${path} in ${timeoutMs} ms`)); }, timeoutMs);
    socket.once("connect", () => { clearTimeout(timer); resolve(socket); });
    socket.once("error", (e) => { clearTimeout(timer); reject(e); });
  });
}

function setupRequest(cookie) {
  const name = cookie ? Buffer.from("MIT-MAGIC-COOKIE-1") : Buffer.alloc(0);
  const head = Buffer.alloc(12);
  head.write("l", 0);
  head.writeUInt16LE(11, 2);
  head.writeUInt16LE(name.length, 6);
  head.writeUInt16LE(cookie ? cookie.length : 0, 8);
  return Buffer.concat([head, pad4(name), pad4(cookie ?? Buffer.alloc(0))]);
}

function parseSetup(b) {
  if (b[0] !== 1) throw new Error(`X11: connection refused: ${b.subarray(8, 8 + b[1]).toString("latin1") || "authentication needed"}`);
  const vendorLength = b.readUInt16LE(24);
  const screen = 40 + vendorLength + ((4 - (vendorLength % 4)) % 4) + 8 * b[29];
  return { idBase: b.readUInt32LE(12), idMask: b.readUInt32LE(16), root: b.readUInt32LE(screen), rootDepth: b[screen + 38] };
}

export async function connectX11({ display = process.env.DISPLAY, xauthority = process.env.XAUTHORITY || join(homedir(), ".Xauthority"), timeoutMs = 3000 } = {}) {
  const where = parseDisplay(display);
  if (!where) throw new Error(`X11: ${JSON.stringify(display ?? "")} is not a local display`);
  const cookie = cookieFor(await readFile(xauthority).catch(() => Buffer.alloc(0)), where.number);
  const socket = await openSocket(where.path, timeoutMs);
  let input = Buffer.alloc(0);
  const setup = await new Promise((resolve, reject) => {
    const onData = (chunk) => {
      input = Buffer.concat([input, chunk]);
      if (input.length < 8 || input.length < 8 + 4 * input.readUInt16LE(6)) return;
      socket.off("data", onData);
      const size = 8 + 4 * input.readUInt16LE(6);
      try { resolve(parseSetup(input.subarray(0, size))); } catch (e) { socket.destroy(); reject(e); }
      input = input.subarray(size);
    };
    socket.on("data", onData);
    socket.once("close", () => reject(new Error("X11: the server closed the connection during setup")));
    socket.write(setupRequest(cookie));
  });
  return wireClient(socket, setup, input);
}

function wireClient(socket, setup, leftover) {
  const pending = new Map();
  const listeners = new Set();
  const atoms = new Map();
  let lastSent = 0;
  let nextId = 0;
  let closed = false;
  let input = leftover;
  const shift = Math.log2(setup.idMask & -setup.idMask);

  const settleVoids = (upTo) => {
    for (const [seq, p] of pending) {
      if (seq > upTo) break;
      if (!p.reply) { pending.delete(seq); p.resolve(); }
    }
  };
  function onPacket(p) {
    const full = lastSent - ((((lastSent - p.readUInt16LE(2)) % 65536) + 65536) % 65536);
    if (p[0] === 0) {
      const err = new Error(`X error ${p[1]} (${ERROR_NAMES[p[1]] ?? "?"}) on request ${p[10]}`);
      pending.get(full)?.reject(err);
      pending.delete(full);
      settleVoids(full - 1);
    } else if (p[0] === 1) {
      settleVoids(full - 1);
      pending.get(full)?.resolve(p);
      pending.delete(full);
    } else {
      if ((p[0] & 0x7f) !== 11) settleVoids(full);
      const event = decodeEvent(p);
      for (const fn of listeners) fn(event);
    }
  }
  socket.on("data", (chunk) => {
    input = input.length ? Buffer.concat([input, chunk]) : chunk;
    while (input.length >= 32) {
      const size = input[0] === 1 || (input[0] & 0x7f) === 35 ? 32 + 4 * input.readUInt32LE(4) : 32;
      if (input.length < size) break;
      onPacket(input.subarray(0, size));
      input = input.subarray(size);
    }
  });
  socket.on("close", () => {
    closed = true;
    for (const p of pending.values()) p.reject(new Error("X11: connection closed"));
    pending.clear();
    for (const fn of listeners) fn({ type: "closed" });
  });
  socket.on("error", () => {});

  function send(opcode, data, body, reply) {
    if (closed) return Promise.reject(new Error("X11: connection closed"));
    const head = Buffer.alloc(4);
    head[0] = opcode;
    head[1] = data;
    head.writeUInt16LE(1 + body.length / 4, 2);
    socket.write(Buffer.concat([head, body]));
    const seq = ++lastSent;
    return new Promise((resolve, reject) => pending.set(seq, { resolve, reject, reply }));
  }
  const sync = () => send(43, 0, Buffer.alloc(0), true).then((r) => ({ focus: r.readUInt32LE(8) }));
  // A request with no reply settles when a later packet shows it was processed: sync() makes one.
  const act = (opcode, data, body) => Promise.all([send(opcode, data, body, false), sync()]).then(() => undefined);

  async function queryExtension(name) {
    const n = Buffer.from(name, "latin1");
    const head = Buffer.alloc(4);
    head.writeUInt16LE(n.length, 0);
    const r = await send(98, 0, pad4(Buffer.concat([head, n])), true);
    return { present: r[8] !== 0, major: r[8] !== 0 ? r[9] : 0 };
  }
  // The server refuses every XFIXES request from a client that has not stated its version first.
  let fixesMajor;
  function xfixes() {
    fixesMajor ??= queryExtension("XFIXES").then(async ({ present, major }) => {
      if (!present) return 0;
      await send(major, 0, u32s(5, 0), true);
      return major;
    });
    return fixesMajor;
  }

  return {
    root: setup.root,
    rootDepth: setup.rootDepth,
    onEvent: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    close: () => { if (!closed) socket.end(); },
    sync,
    getInputFocus: sync,
    async internAtom(name, onlyIfExists = false) {
      if (atoms.has(name)) return atoms.get(name);
      const n = Buffer.from(name, "latin1");
      const head = Buffer.alloc(4);
      head.writeUInt16LE(n.length, 0);
      const atom = (await send(16, onlyIfExists ? 1 : 0, pad4(Buffer.concat([head, n])), true)).readUInt32LE(8);
      if (atom) atoms.set(name, atom);
      return atom;
    },
    async getProperty(window, property, type = 0, longLength = 4096) {
      const r = await send(20, 0, u32s(window, property, type, 0, longLength), true);
      const format = r[1];
      const count = r.readUInt32LE(16);
      const raw = r.subarray(32, 32 + count * (format / 8));
      const values = format === 32 ? Array.from({ length: count }, (_, i) => raw.readUInt32LE(4 * i)) : format === 16 ? Array.from({ length: count }, (_, i) => raw.readUInt16LE(2 * i)) : raw;
      return { type: r.readUInt32LE(8), format, values };
    },
    // values: numbers (format 32) or a Buffer (format 8, a STRING).
    changeProperty(window, property, type, values) {
      const bytes = Buffer.isBuffer(values);
      const data = bytes ? pad4(values) : u32s(...values);
      return act(18, 0, Buffer.concat([u32s(window, property, type), Buffer.from([bytes ? 8 : 32, 0, 0, 0]), u32s(values.length), data]));
    },
    async createWindow({ parent, x, y, width, height, eventMask = 0 }) {
      const id = setup.idBase | ((nextId++ << shift) & setup.idMask);
      const geometry = Buffer.alloc(12);
      geometry.writeInt16LE(x, 0);
      geometry.writeInt16LE(y, 2);
      geometry.writeUInt16LE(width, 4);
      geometry.writeUInt16LE(height, 6);
      geometry.writeUInt16LE(1, 10);
      await act(1, 0, Buffer.concat([u32s(id, parent), geometry, u32s(0, 0x800, eventMask)]));
      return id;
    },
    changeWindowAttributes: (window, { eventMask }) => act(2, 0, u32s(window, 0x800, eventMask)),
    destroyWindow: (window) => act(4, 0, u32s(window)),
    // root: the server gives the window to the root on our death, not to the nearest ancestor we did not
    // create. A window manager that frames our window owns that ancestor and destroys it with ours.
    // Caveat: a server without XFIXES (Xorg, Xvfb and Xwayland all ship it) gets the core save-set,
    // which loses the window when a window manager frames ours and destroys the frame with it.
    async changeSaveSet(window, insert, { root = false } = {}) {
      const fixes = root ? await xfixes() : 0;
      if (!fixes) return act(6, insert ? 0 : 1, u32s(window));
      return act(fixes, 1, Buffer.concat([Buffer.from([insert ? 0 : 1, 1, 0, 0]), u32s(window)]));
    },
    queryExtension,
    // An extension request that has a reply, for callers that own the extension's encoding.
    request: (opcode, data, body) => send(opcode, data, pad4(body), true),
    reparentWindow(window, parent, x, y) {
      const at = Buffer.alloc(4);
      at.writeInt16LE(x, 0);
      at.writeInt16LE(y, 2);
      return act(7, 0, Buffer.concat([u32s(window, parent), at]));
    },
    mapWindow: (window) => act(8, 0, u32s(window)),
    unmapWindow: (window) => act(10, 0, u32s(window)),
    configureWindow(window, { x, y, width, height }) {
      const fields = [[0x1, x], [0x2, y], [0x4, width], [0x8, height]].filter(([, v]) => Number.isInteger(v));
      const head = Buffer.alloc(8);
      head.writeUInt32LE(window, 0);
      head.writeUInt16LE(fields.reduce((m, [bit]) => m | bit, 0), 4);
      return act(12, 0, Buffer.concat([head, u32s(...fields.map(([, v]) => v))]));
    },
    async getGeometry(window) {
      const r = await send(14, 0, u32s(window), true);
      return { x: r.readInt16LE(12), y: r.readInt16LE(14), width: r.readUInt16LE(16), height: r.readUInt16LE(18) };
    },
    async queryTree(window) {
      const r = await send(15, 0, u32s(window), true);
      return { root: r.readUInt32LE(8), parent: r.readUInt32LE(12), children: Array.from({ length: r.readUInt16LE(16) }, (_, i) => r.readUInt32LE(32 + 4 * i)) };
    },
    setInputFocus: (window, revertTo = 2) => act(42, revertTo, u32s(window, 0)),
    async getWindowAttributes(window) {
      const r = await send(3, 0, u32s(window), true);
      return { mapped: r[26] !== 0, viewable: r[26] === 2, yourEventMask: r.readUInt32LE(36) };
    },
    async translateCoordinates(from, to, x = 0, y = 0) {
      const at = Buffer.alloc(4);
      at.writeInt16LE(x, 0);
      at.writeInt16LE(y, 2);
      const r = await send(40, 0, Buffer.concat([u32s(from, to), at]), true);
      return { x: r.readInt16LE(12), y: r.readInt16LE(14) };
    },
    sendEvent: (destination, eventMask, event) => act(25, 0, Buffer.concat([u32s(destination, eventMask), event])),
  };
}
