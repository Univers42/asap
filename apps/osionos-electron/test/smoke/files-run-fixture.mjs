// The folder the files smoke's Run steps start a task in (ADR 0109 U4, WB43): one granted root
// holding a package.json whose build script writes out.txt, so a file on disk proves the line ran
// and in which folder.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HOME = process.env.HOME ?? "/tmp/home";
export const BUILD_ROOT = join(HOME, "Build");
export const BUILD = { label: "Build", task: "build", out: "out.txt", body: "built" };

/** Writes the folder; returns the root entry for folders.json. */
export function writeBuild() {
  mkdirSync(BUILD_ROOT, { recursive: true });
  const pkg = { name: "smoke-build", private: true, scripts: { [BUILD.task]: `echo ${BUILD.body} > ${BUILD.out}` } };
  writeFileSync(join(BUILD_ROOT, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
  return { id: "3e4f5a6b7c8d9e01", realpath: BUILD_ROOT, appOrigin: "app://files", addedAt: Date.now() };
}
