// Copies the Connector's fs modules (apps/osionos/app/packages/osionos-node) byte-identical into
// native/.generated/hostfs/ for the files edition's app://files API (ADR 0098, LF10). A copy, not
// a bundle: the hash test can then prove there is no fork, and the modules' relative imports keep
// working because they all land in one folder.
// Usage: node native/build-hostfs.mjs [out]
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, rename } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const HOSTFS_MODULES = Object.freeze([
  "fs-errors.mjs", "fs-confine.mjs", "wire-credentials.mjs", "fs-wire.mjs", "fs-ops.mjs", "fs-save.mjs", "fs-watch.mjs", "fs-roots.mjs",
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

// asap #252: a checkout off its pin copies other fs modules than the release ships, and the host-fs
// suites then fail far from the cause. Null when it is at its pin or git cannot tell.
export function offPin(app = resolve(source, "..", "..")) {
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  try {
    // An empty prefix says app is its repository's top folder; comparing --show-toplevel with app
    // failed on Windows, where git gives the long form of a tmp path Node keeps in 8.3 form.
    if (git(app, "rev-parse", "--show-prefix") !== "") return null;
    const pin = git(resolve(app, ".."), "ls-tree", "HEAD", "--", basename(app)).split(/\s+/)[2];
    const head = git(app, "rev-parse", "HEAD");
    return pin && head !== pin ? { head, pin } : null;
  } catch {
    return null;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const off = offPin();
  if (off) console.warn(`osionos checkout is not at its pin: apps/osionos/app is at ${off.head.slice(0, 9)}, the pin is ${off.pin.slice(0, 9)}. The host-fs tests may fail for that reason alone.`);
  console.log(`hostfs -> ${await buildHostFs(process.argv[2] ? resolve(process.argv[2]) : undefined)}`);
}
