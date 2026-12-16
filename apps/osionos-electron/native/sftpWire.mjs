// The SFTP v3 codec (draft-ietf-secsh-filexfer-02) for the machines edition (groot rulings
// machines-ssh MS1, MS2 and machines-writes MW8, MW9, MW31). The request table below is the whole
// encoder: SETSTAT, SYMLINK and any server-side copy cannot be sent because no code builds one,
// OPEN takes no flags from its caller (READ, or WRITE|CREAT|EXCL for a fresh temp), and no request
// can carry a permission bit above 0o777. The reader treats the server as hostile: every length is
// checked before it is used.

export const REQUEST = Object.freeze({
  init: 1, open: 3, close: 4, read: 5, write: 6, lstat: 7, fstat: 8, fsetstat: 10, opendir: 11, readdir: 12,
  remove: 13, mkdir: 14, rmdir: 15, realpath: 16, stat: 17, rename: 18, extended: 200,
});
export const REPLY = Object.freeze({ version: 2, status: 101, handle: 102, data: 103, name: 104, attrs: 105, extended: 201 });
export const STATUS = Object.freeze({ ok: 0, eof: 1, failure: 4 });

// MW8: the only two OPEN shapes. EXCL is what refuses an existing name or a dangling link (F2);
// there is no truncate, so a save never rewrites a file in place (F3).
const OPEN_FLAGS = Object.freeze({ read: 0x01, create: 0x2a });
// MW31: exactly these four, by their OpenSSH names; any other extension has no encoder.
export const EXTENSIONS = Object.freeze({
  "posix-rename": "posix-rename@openssh.com", fsync: "fsync@openssh.com",
  hardlink: "hardlink@openssh.com", statvfs: "statvfs@openssh.com",
});
const ATTR = Object.freeze({ size: 0x1, uidgid: 0x2, permissions: 0x4, acmodtime: 0x8, extended: 0x80000000 });
const KNOWN_ATTRS = 0x8000000f;

/** A frame the server should never have sent; the session cannot be trusted past it. */
export class ProtocolError extends Error {}

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
const str = (v) => { const b = Buffer.isBuffer(v) ? v : Buffer.from(v, "utf8"); return Buffer.concat([u32(b.length), b]); };
const frame = (type, parts) => {
  const body = Buffer.concat([Buffer.from([type]), ...parts]);
  return Buffer.concat([u32(body.length), body]);
};

const NO_ATTRS = u32(0);
// MW9: setuid, setgid and sticky survive a save on OpenSSH (F5), so a mode is masked by the caller
// and refused here if it was not. Only Make private… keeps them (`keepSpecial`, ruling R262 on asap #262).
const permissions = (mode, highest = 0o777) => {
  if (!Number.isInteger(mode) || mode < 0 || mode > highest) throw new TypeError(`permissions ${String(mode)}`);
  return [u32(ATTR.permissions), u32(mode)];
};
const openFlags = (mode = "read") => {
  if (!Object.hasOwn(OPEN_FLAGS, mode)) throw new TypeError(`open mode ${String(mode)}`);
  return OPEN_FLAGS[mode];
};
const two = ({ from, to }) => [str(from), str(to)];
const extended = (name, body) => [REQUEST.extended, (args) => [str(EXTENSIONS[name]), ...body(args)]];

const BODIES = Object.freeze({
  open: [REQUEST.open, ({ path, mode }) => {
    const flags = openFlags(mode);
    return [str(path), u32(flags), ...(flags === OPEN_FLAGS.create ? permissions(0o600) : [NO_ATTRS])];
  }],
  close: [REQUEST.close, ({ handle }) => [str(handle)]],
  read: [REQUEST.read, ({ handle, offset, length }) => [str(handle), u64(offset), u32(length)]],
  write: [REQUEST.write, ({ handle, offset, data }) => [str(handle), u64(offset), str(data)]],
  lstat: [REQUEST.lstat, ({ path }) => [str(path)]],
  fstat: [REQUEST.fstat, ({ handle }) => [str(handle)]],
  fsetstat: [REQUEST.fsetstat, ({ handle, permissions: mode, keepSpecial }) => [str(handle), ...permissions(mode, keepSpecial === true ? 0o7777 : 0o777)]],
  opendir: [REQUEST.opendir, ({ path }) => [str(path)]],
  readdir: [REQUEST.readdir, ({ handle }) => [str(handle)]],
  remove: [REQUEST.remove, ({ path }) => [str(path)]],
  mkdir: [REQUEST.mkdir, ({ path, permissions: mode }) => [str(path), ...permissions(mode)]],
  rmdir: [REQUEST.rmdir, ({ path }) => [str(path)]],
  realpath: [REQUEST.realpath, ({ path }) => [str(path)]],
  stat: [REQUEST.stat, ({ path }) => [str(path)]],
  rename: [REQUEST.rename, two],
  "posix-rename": extended("posix-rename", two),
  hardlink: extended("hardlink", two),
  fsync: extended("fsync", ({ handle }) => [str(handle)]),
  statvfs: extended("statvfs", ({ path }) => [str(path)]),
});
export const ENCODABLE = Object.freeze(Object.keys(BODIES));

export const encodeInit = () => frame(REQUEST.init, [u32(3)]);

export function encodeRequest(name, id, args) {
  if (!Object.hasOwn(BODIES, name)) throw new TypeError(`no encoder for ${String(name)}`);
  const [type, body] = BODIES[name];
  return frame(type, [u32(id), ...body(args)]);
}

/** Bounded reads over one packet body; running past its end is a ProtocolError, never a throw from Buffer. */
export class Reader {
  constructor(buffer, at = 0) {
    this.buffer = buffer;
    this.at = at;
  }

  get remaining() { return this.buffer.length - this.at; }

  need(n) { if (this.remaining < n) throw new ProtocolError("truncated body"); }

  u32() { this.need(4); const v = this.buffer.readUInt32BE(this.at); this.at += 4; return v; }

  u64() {
    this.need(8);
    const v = this.buffer.readBigUInt64BE(this.at);
    this.at += 8;
    if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new ProtocolError("u64 past 2^53");
    return Number(v);
  }

  /** statvfs fields (fsid, block counts) may pass 2^53; they are read whole and judged by the caller. */
  bigU64() { this.need(8); const v = this.buffer.readBigUInt64BE(this.at); this.at += 8; return v; }

  bytes() { const n = this.u32(); this.need(n); const v = this.buffer.subarray(this.at, this.at + n); this.at += n; return v; }
}

export function readAttrs(reader) {
  const flags = reader.u32();
  if (flags & ~KNOWN_ATTRS) throw new ProtocolError("unknown attr flag");
  const out = { size: null, uid: null, gid: null, permissions: null, mtime: null };
  if (flags & ATTR.size) out.size = reader.u64();
  if (flags & ATTR.uidgid) { out.uid = reader.u32(); out.gid = reader.u32(); }
  if (flags & ATTR.permissions) out.permissions = reader.u32();
  if (flags & ATTR.acmodtime) { reader.u32(); out.mtime = reader.u32(); }
  if (flags & ATTR.extended) {
    const count = reader.u32();
    if (count > reader.remaining / 8) throw new ProtocolError("extended count past the body");
    for (let i = 0; i < count; i += 1) { reader.bytes(); reader.bytes(); }
  }
  return out;
}

/**
 * Cuts the byte stream into packets. A length is judged the moment its 4 bytes arrive, so a
 * hostile length never makes us buffer toward it: at most one packet (≤ maxPacket) plus one stream
 * chunk is ever held. The first packet has its own, smaller cap (it must be a VERSION).
 */
export function createFramer({ maxPacket, maxFirst, onPacket }) {
  const chunks = [];
  let held = 0;
  let first = true;
  const take = (n) => {
    const out = Buffer.allocUnsafe(n);
    for (let at = 0; at < n;) {
      const chunk = chunks[0];
      const count = Math.min(chunk.length, n - at);
      chunk.copy(out, at, 0, count);
      at += count;
      if (count === chunk.length) chunks.shift(); else chunks[0] = chunk.subarray(count);
    }
    held -= n;
    return out;
  };
  const lengthAhead = () => {
    if (chunks[0].length < 4) {
      let count = 0;
      for (let bytes = 0; bytes < 4; count += 1) bytes += chunks[count].length;
      chunks.splice(0, count, Buffer.concat(chunks.slice(0, count)));
    }
    const length = chunks[0].readUInt32BE(0);
    if (length < 5 || length > (first ? maxFirst : maxPacket)) throw new ProtocolError(`packet length ${length}`);
    return length;
  };
  return {
    push(chunk) {
      chunks.push(chunk);
      held += chunk.length;
      while (held >= 4) {
        const length = lengthAhead();
        if (held < 4 + length) return;
        take(4);
        first = false;
        onPacket(take(length));
      }
    },
  };
}
