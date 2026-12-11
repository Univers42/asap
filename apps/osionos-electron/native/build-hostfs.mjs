// Copies the Connector's fs modules (apps/osionos/app/packages/osionos-node) byte-identical into
// native/.generated/hostfs/ for the files edition's app://files API (ADR 0098, LF10). A copy, not
// a bundle: the hash test can then prove there is no fork, and the modules' relative imports keep
// working because they all land in one folder. fs-save (writes) joins in the write round.
// Usage: node native/build-hostfs.mjs [out]
import { copyFile, mkdir, rename } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const HOSTFS_MODULES = Object.freeze([
  "fs-errors.mjs", "fs-confine.mjs", "wire-credentials.mjs", "fs-wire.mjs", "fs-ops.mjs", "fs-watch.mjs", "fs-roots.mjs",
]);

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(here, "..", "..", "osionos", "app", "packages", "osionos-node");

// Each file lands by rename, so test processes building in parallel never read a half-written copy.
export async function buildHostFs(out = join(here, ".generated", "hostfs")) {
  await mkdir(out, { recursive: true });
  for (const name of HOSTFS_MODULES) {
    const temp = join(out, `.${name}.${randomBytes(6).toString("hex")}.tmp`);
    await copyFile(join(source, name), temp);
    await rename(temp, join(out, name));
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(`hostfs -> ${await buildHostFs(process.argv[2] ? resolve(process.argv[2]) : undefined)}`);
}
