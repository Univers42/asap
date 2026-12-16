// The write half of the SFTP client (groot ruling machines-writes MW8–MW11, MW31): each method is
// one or a few requests whose every status is checked, so a caller composes a save, a create or a
// delete from steps that either did what they say or threw. An extension the server did not
// advertise in its VERSION answers Unsupported before anything is sent.
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";

// Caveat: 32 KiB is the chunk every SFTP server must accept (draft-02 §7); 8 in flight is a guess
// at a link's bandwidth-delay product, not a measurement. A long fat link writes slower than it
// could, and a server that serialises writes gains nothing from the window.
export const WRITE_CHUNK = 32 << 10;
const WRITE_WINDOW = 8;
const MODE_BITS = 0o7777;

/** `inspect` keeps what describe() drops (owner, mode), for the trust checks only, never for a listing. */
export const ownerOf = (attrs, kindOf) => ({
  ...kindOf(attrs),
  uid: attrs.uid,
  gid: attrs.gid ?? null,
  mode: attrs.permissions === null ? null : attrs.permissions & MODE_BITS,
});

// Every lane stops taking chunks at the first failure, and the caller hears it only once every
// request already sent has been answered, so a temp is never removed while a WRITE to it is in flight.
async function writeAll(session, handle, bytes, base = 0) {
  const count = Math.ceil(bytes.length / WRITE_CHUNK);
  let next = 0;
  let failure = null;
  const lane = async () => {
    while (failure === null && next < count) {
      const at = WRITE_CHUNK * next;
      next += 1;
      try {
        await session.call("write", { handle, offset: base + at, data: bytes.subarray(at, at + WRITE_CHUNK) });
      } catch (error) {
        failure ??= error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(WRITE_WINDOW, count) }, lane));
  if (failure !== null) throw failure;
}

// Caveat: statvfs is a hint (F12): quota, reserved blocks and a concurrent writer all make it
// over-report, so the per-WRITE status stays the real test. A count past 2^53 reads as 2^53 - 1.
function freeOf({ frsize, bavail }) {
  const free = frsize * bavail;
  return free > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(free);
}

export function writeMethods(session, { checkPath, kindOf }) {
  const advertised = async (name) => {
    const { extensions } = await session.ready;
    return extensions.includes(name);
  };
  const needs = async (name) => {
    if (!(await advertised(name))) throw fsFail("Unsupported");
  };
  const two = (from, to) => ({ from: checkPath(from), to: checkPath(to) });
  return {
    advertised,
    inspect: async (path) => ownerOf(await session.call("lstat", { path: checkPath(path) }), kindOf),
    inspectHandle: async (handle) => ownerOf(await session.call("fstat", { handle }), kindOf),
    openRead: (path) => session.call("open", { path: checkPath(path) }),
    createExclusive: (path) => session.call("open", { path: checkPath(path), mode: "create" }),
    writeAll: (handle, bytes) => writeAll(session, handle, bytes),
    writeAt: (handle, offset, bytes) => writeAll(session, handle, bytes, offset),
    closeHandle: (handle) => session.call("close", { handle }),
    setMode: (handle, permissions, { keepSpecial = false } = {}) => session.call("fsetstat", { handle, permissions, keepSpecial }),
    async fsync(handle) {
      if (!(await advertised("fsync"))) return false;
      await session.call("fsync", { handle });
      return true;
    },
    mkdir: (path, permissions) => session.call("mkdir", { path: checkPath(path), permissions }),
    rmdir: (path) => session.call("rmdir", { path: checkPath(path) }),
    remove: (path) => session.call("remove", { path: checkPath(path) }),
    rename: (from, to) => session.call("rename", two(from, to)),
    async posixRename(from, to) {
      await needs("posix-rename");
      return session.call("posix-rename", two(from, to));
    },
    async hardlink(from, to) {
      await needs("hardlink");
      return session.call("hardlink", two(from, to));
    },
    async freeBytes(path) {
      if (!(await advertised("statvfs"))) return null;
      return freeOf(await session.call("statvfs", { path: checkPath(path) }));
    },
  };
}
