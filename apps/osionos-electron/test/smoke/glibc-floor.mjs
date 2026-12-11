// Fails when a packaged Linux binary asks for a newer glibc than the release notes promise.
// WHY: the 0.6.1 build compiled node-pty on Ubuntu 26.04, so its pty.node asked for GLIBC_2.42 and
// the terminal could not start a shell on Ubuntu 24.04 (glibc 2.39, measured 2026-12-11). The step
// that starts a shell runs on the machine that built the package, so it cannot see this.
// Caveat: versions are read as text ("GLIBC_2.42") from each ELF file, not from its version table,
// so a binary that only mentions such a name counts as needing it (it over-reports, never under);
// a function looked up by name at run time (dlsym) is not seen at all.
import { closeSync, openSync, readFileSync, readSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);

/** "2.35" → [2, 35]: compared as numbers, because "2.9" sorts after "2.35" as text. */
export const parseVersion = (text) => text.split(".").map(Number);
export const isNewer = (a, b) => a[0] !== b[0] ? a[0] > b[0] : a[1] > b[1];

/** The newest GLIBC_x.y named in a binary's bytes, as "x.y", or null when it names none. */
export function newestGlibc(bytes) {
  let newest = null;
  for (const [, version] of bytes.toString("latin1").matchAll(/GLIBC_(\d+\.\d+)/g)) {
    if (!newest || isNewer(parseVersion(version), parseVersion(newest))) newest = version;
  }
  return newest;
}

function isElf(file) {
  const head = Buffer.alloc(4);
  const fd = openSync(file, "r");
  try {
    return readSync(fd, head, 0, 4, 0) === 4 && head.equals(ELF_MAGIC);
  } finally {
    closeSync(fd);
  }
}

/** Every ELF file under dir with the newest glibc it names: [{ file, needs }]. */
export function glibcNeeds(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter(isElf)
    .map((file) => ({ file: path.relative(dir, file), needs: newestGlibc(readFileSync(file)) }))
    .filter((entry) => entry.needs);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [dir, floor] = process.argv.slice(2);
  if (!dir || !/^\d+\.\d+$/.test(floor ?? "")) throw new Error("Usage: node glibc-floor.mjs <unpacked app folder> <glibc floor, e.g. 2.35>");
  const needs = glibcNeeds(dir);
  if (needs.length === 0) throw new Error(`no ELF binary naming a glibc version under ${dir}: wrong folder?`);
  const above = needs.filter((entry) => isNewer(parseVersion(entry.needs), parseVersion(floor)));
  for (const entry of needs) console.log(`${above.includes(entry) ? "FAIL" : "ok  "} glibc ${entry.needs.padEnd(5)} ${entry.file}`);
  if (above.length > 0) {
    console.error(`FAIL ${above.length} binary(ies) need a glibc newer than ${floor}: build them on a system that has glibc ${floor} or older.`);
    process.exit(1);
  }
  console.log(`PASS ${needs.length} binaries run on glibc ${floor}`);
}
