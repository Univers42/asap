// macOS's user immutable flag (Finder's "Locked", `uchg`), read and cleared with the system's own tools:
// Node exposes neither st_flags nor fchflags (ruling R260 on asap #260). BSD stat(1) reads the link itself
// unless given -L, and chflags -h changes the link itself, so neither follows a link.
import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const UF_IMMUTABLE = 0x2;
// Flags the owner cannot lift or that mean more than "locked": UF_APPEND, UF_DATAVAULT, SF_IMMUTABLE,
// SF_APPEND, SF_RESTRICTED, SF_NOUNLINK (<sys/stat.h>).
const OTHER_LOCKS = 0x4 | 0x80 | 0x20000 | 0x40000 | 0x80000 | 0x100000;

/** True when `hex`, as `stat -f %Xf` prints the flags, holds uchg and no lock the owner cannot lift. */
export function onlyFinderLock(hex) {
  if (!/^[0-9a-f]{1,8}$/i.test(hex)) return false;
  const flags = Number.parseInt(hex, 16);
  return (flags & UF_IMMUTABLE) !== 0 && (flags & OTHER_LOCKS) === 0;
}

function absolute(entry) {
  if (!isAbsolute(entry)) throw new TypeError("finder lock needs an absolute path");
  return entry;
}

export const finderLocks = Object.freeze({
  async isLocked(entry) {
    const { stdout } = await run("/usr/bin/stat", ["-f", "%Xf", absolute(entry)]);
    return onlyFinderLock(stdout.trim());
  },
  async set(entry, locked) {
    await run("/usr/bin/chflags", ["-h", locked ? "uchg" : "nouchg", absolute(entry)]);
  },
});
