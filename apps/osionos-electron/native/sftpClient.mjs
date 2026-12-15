// An SFTP v3 client over two streams (an ssh child's stdout and stdin), for the machines edition
// (groot rulings machines-ssh MS1–MS3, machines-writes MW8–MW11, MW31). It owns no process, file or
// timer: a fault is reported once through onFatal and the owner of the child kills it. Every reply
// is checked against what was asked, because the far end is a machine the owner trusts less than
// this one. The write methods live in sftpWrites.mjs; this file is the session and the reads.
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { EXTENSIONS, REPLY, STATUS, Reader, createFramer, encodeInit, encodeRequest, readAttrs } from "./sftpWire.mjs";
import { writeMethods } from "./sftpWrites.mjs";

// Caveat: every number is a cap against a hostile server, not a measured need. A packet over
// 1 MiB, a listing whose replies pass 16 MiB or a read over 16 MiB is refused even from an honest
// server (OpenSSH sends ≤ 256 KiB packets and ~100 names per page, so 10 000 names with long
// longnames stay near 6 MiB). At 10 000 names (or 10 000 pages) a folder lists as truncated: a huge
// folder under-reports and says so, and one of exactly 10 000 is flagged truncated though complete.
export const SFTP_LIMITS = Object.freeze({
  maxPacket: 1 << 20, maxVersion: 1024, maxHandle: 256, maxName: 255, maxEntries: 10_000,
  opBytes: 16 << 20, maxRead: 16 << 20, readChunk: 32 << 10,
});

// OpenSSH folds ENOTDIR into NO_SUCH_FILE and lets a directory be opened, so NotADirectory and
// IsADirectory come from a STAT afterwards, not from this table.
const STATUS_WIRE = Object.freeze({ 2: "NotFound", 3: "PermissionDenied", 6: "Interrupted", 7: "Interrupted", 8: "Unsupported" });
const STATUS_ONLY = ["close", "write", "fsetstat", "remove", "mkdir", "rmdir", "rename", "posix-rename", "fsync", "hardlink"];
const EXPECTS = Object.freeze({
  open: REPLY.handle, opendir: REPLY.handle, read: REPLY.data, readdir: REPLY.name, realpath: REPLY.name,
  lstat: REPLY.attrs, stat: REPLY.attrs, fstat: REPLY.attrs, statvfs: REPLY.extended,
  ...Object.fromEntries(STATUS_ONLY.map((name) => [name, REPLY.status])),
});
const SHORT_NAME = new Map(Object.entries(EXTENSIONS).map(([short, full]) => [full, short]));
const STATVFS_FIELDS = ["bsize", "frsize", "blocks", "bfree", "bavail", "files", "ffree", "favail", "fsid", "flag", "namemax"];
const KIND = Object.freeze({ 0o040000: "dir", 0o100000: "file", 0o120000: "symlink" });
const EOF = Symbol("eof");
const utf8 = new TextDecoder("utf-8", { fatal: true });

// `mode` carries the permission bits so a stat can say read-only (owner write bit, VS Code's rule).
// The gid is for trust checks only. Keep it out of listing spreads and serialized stats.
const describe = ({ size, permissions, mtime, uid, gid }) => Object.defineProperty({
  uid: uid ?? null,
  kind: (permissions !== null && KIND[permissions & 0o170000]) || "other",
  size,
  mtimeMs: mtime === null ? null : mtime * 1000,
  mode: permissions === null ? null : permissions & 0o7777,
}, "gid", { value: gid ?? null });

function decodeUtf8(raw) {
  try {
    return utf8.decode(raw);
  } catch {
    return null;
  }
}

const decodeName = (raw, maxName) =>
  (raw.length === 0 || raw.length > maxName || raw.includes(0x2f) || raw.includes(0) ? null : decodeUtf8(raw));

function decodeBody(type, reader, request, limits) {
  if (type === REPLY.status) return { status: reader.u32() };
  if (type !== EXPECTS[request.name]) throw new Error(`reply ${type} to ${request.name}`);
  if (type === REPLY.attrs) return readAttrs(reader);
  if (type === REPLY.extended) return Object.fromEntries(STATVFS_FIELDS.map((name) => [name, reader.bigU64()]));
  if (type === REPLY.handle || type === REPLY.data) {
    const bytes = reader.bytes();
    const cap = type === REPLY.handle ? limits.maxHandle : request.args.length;
    if (bytes.length > cap) throw new Error(`${request.name} reply of ${bytes.length} bytes`);
    return bytes;
  }
  const count = reader.u32();
  if (count > Math.min(reader.remaining / 12, limits.maxEntries)) throw new Error(`name count ${count}`);
  const names = [];
  for (let i = 0; i < count; i += 1) {
    const raw = reader.bytes();
    reader.bytes();
    names.push({ raw, attrs: readAttrs(reader) });
  }
  return { names, bytes: reader.buffer.length };
}

function settle(request, type, value) {
  if (type !== REPLY.status) return request.resolve(value);
  if (value.status === STATUS.eof && (request.name === "read" || request.name === "readdir")) return request.resolve(EOF);
  if (value.status === STATUS.ok && EXPECTS[request.name] === REPLY.status) return request.resolve(null);
  return request.reject(fsFail(STATUS_WIRE[value.status] ?? "Io"));
}

function createSession({ input, output, onFatal, limits }) {
  const pending = new Map();
  let nextId = 1;
  let dead = false;
  let versionSeen = false;
  let readyHooks;
  const ready = new Promise((resolve, reject) => { readyHooks = { resolve, reject }; });
  ready.catch(() => {});

  const end = (reason) => {
    if (dead) return false;
    dead = true;
    for (const request of pending.values()) request.reject(fsFail("Interrupted"));
    pending.clear();
    readyHooks.reject(fsFail("Interrupted"));
    input.off("data", onData);
    input.resume();
    if (!output.writableEnded && !output.destroyed) output.end();
    if (reason) onFatal(reason);
    return true;
  };

  const onVersion = (reader) => {
    if (reader.u32() !== 3) throw new Error("not version 3");
    // MW31: an extension outside the four is not kept, so no code path can ever ask for it.
    const extensions = new Set();
    while (reader.remaining) {
      const short = SHORT_NAME.get(reader.bytes().toString("latin1"));
      reader.bytes();
      if (short) extensions.add(short);
    }
    versionSeen = true;
    readyHooks.resolve({ version: 3, extensions: [...extensions].sort() });
  };
  const onPacket = (packet) => {
    const type = packet[0];
    const reader = new Reader(packet, 1);
    if (!versionSeen) {
      if (type !== REPLY.version) throw new Error("first packet is not a VERSION");
      return onVersion(reader);
    }
    const known = (type >= REPLY.status && type <= REPLY.attrs) || type === REPLY.extended;
    if (!known || packet.length < 9) throw new Error(`packet type ${type}`);
    const request = pending.get(reader.u32());
    // An id we did not send or already answered: drop it, the stream itself is still in step.
    if (!request) return undefined;
    const value = decodeBody(type, reader, request, limits);
    pending.delete(request.id);
    return settle(request, type, value);
  };
  const framer = createFramer({ maxPacket: limits.maxPacket, maxFirst: limits.maxVersion, onPacket });
  function onData(chunk) {
    try {
      framer.push(chunk);
    } catch {
      end(versionSeen ? "protocol" : "no-sftp");
    }
  }
  input.on("data", onData);
  input.once("end", () => end("eof"));
  input.once("close", () => end("eof"));
  input.on("error", () => end("stream"));
  output.on("error", () => end("stream"));
  output.write(encodeInit());

  const call = async (name, args) => {
    await ready;
    if (dead) throw fsFail("Interrupted");
    const id = nextId;
    nextId = nextId === 0xffffffff ? 1 : nextId + 1;
    return new Promise((resolve, reject) => {
      pending.set(id, { id, name, args, resolve, reject });
      output.write(encodeRequest(name, id, args));
    });
  };
  return { ready, call, fatal: end, close: () => end(null) };
}

const checkPath = (path) => {
  if (typeof path !== "string" || path.includes("\0")) throw fsFail("NotFound");
  return path;
};
// A failed CLOSE of a read-only handle loses nothing: the answer is already in hand or the session
// is already being torn down, and either way the caller hears the outcome that matters.
const closeQuietly = (session, handle) => session.call("close", { handle }).catch(() => null);

async function notADirectory(session, path, error) {
  if (error?.wireCode !== "NotFound" && error?.wireCode !== "Io") throw error;
  const info = await session.call("stat", { path }).catch(() => null);
  throw info && describe(info).kind !== "dir" ? fsFail("NotADirectory") : error;
}

function protocolFault(session) {
  session.fatal("protocol");
  return fsFail("Interrupted");
}

async function readPages(session, handle, limits) {
  const entries = [];
  let skipped = 0;
  let bytes = 0;
  for (let pages = 0; pages < limits.maxEntries; pages += 1) {
    const page = await session.call("readdir", { handle });
    if (page === EOF) return { entries, skipped, truncated: false };
    bytes += page.bytes;
    if (bytes > limits.opBytes) throw protocolFault(session);
    for (const { raw, attrs } of page.names) {
      const text = raw.toString("latin1");
      if (text === "." || text === "..") continue;
      if (entries.length + skipped >= limits.maxEntries) return { entries, skipped, truncated: true };
      const name = decodeName(raw, limits.maxName);
      if (name === null) skipped += 1; else entries.push({ name, ...describe(attrs) });
    }
    if (entries.length + skipped >= limits.maxEntries) return { entries, skipped, truncated: true };
  }
  return { entries, skipped, truncated: true };
}

async function readRange(session, handle, { offset, length, limits, pace }) {
  const parts = [];
  for (let got = 0; got < length;) {
    pace.before();
    const data = await pace.step(session.call("read", { handle, offset: offset + got, length: Math.min(limits.readChunk, length - got) }));
    if (data === EOF || data.length === 0) break;
    parts.push(data);
    got += data.length;
  }
  return Buffer.concat(parts);
}

/** `input` carries the server's bytes, `output` takes ours; `onFatal(reason)` fires at most once. */
export function createSftpClient({ input, output, onFatal, limits: overrides = {} }) {
  const limits = { ...SFTP_LIMITS, ...overrides };
  const session = createSession({ input, output, onFatal, limits });
  const statOf = async (name, path) => describe(await session.call(name, { path: checkPath(path) }));
  return {
    ready: session.ready,
    async realpath(path) {
      const { names } = await session.call("realpath", { path: checkPath(path) });
      const text = names.length === 1 && !names[0].raw.includes(0) ? decodeUtf8(names[0].raw) : null;
      if (text === null) throw protocolFault(session);
      return text;
    },
    stat: (path) => statOf("stat", path),
    lstat: (path) => statOf("lstat", path),
    async list(path) {
      const handle = await session.call("opendir", { path: checkPath(path) }).catch((error) => notADirectory(session, path, error));
      try {
        return await readPages(session, handle, limits);
      } finally {
        await closeQuietly(session, handle);
      }
    },
    /**
     * `pace` (ADR 0113 BF13-cap5, cap7) wraps every request in `step` (the link's per-op deadline)
     * and calls `before()` ahead of each READ, which throws to stop; the handle is closed either way.
     */
    async read(path, offset, length, { step = (work) => work, before = () => {} } = {}) {
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 0) throw fsFail("Io");
      if (length > limits.maxRead) throw fsFail("TooLarge");
      if ((await step(statOf("stat", path))).kind === "dir") throw fsFail("IsADirectory");
      const handle = await step(session.call("open", { path }));
      try {
        return await readRange(session, handle, { offset, length, limits, pace: { step, before } });
      } finally {
        await step(closeQuietly(session, handle)).catch(() => null);
      }
    },
    /**
     * ADR 0113 BF38: the whole file through one handle, sized by FSTAT on that handle, so a preview
     * asset costs open, fstat, its READs and close. `admit({kind, size})` false closes it unread (null).
     */
    async readFile(path, { step = (work) => work, before = () => {}, admit = () => true } = {}) {
      const handle = await step(session.call("open", { path: checkPath(path) }));
      try {
        const { kind, size } = describe(await step(session.call("fstat", { handle })));
        if (kind === "file" && size > limits.maxRead) throw fsFail("TooLarge");
        if (!admit({ kind, size })) return null;
        return await readRange(session, handle, { offset: 0, length: size, limits, pace: { step, before } });
      } finally {
        await step(closeQuietly(session, handle)).catch(() => null);
      }
    },
    ...writeMethods(session, { checkPath, kindOf: describe }),
    close: session.close,
  };
}
