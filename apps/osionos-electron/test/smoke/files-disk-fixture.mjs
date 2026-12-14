// The "This computer" folder the files smoke writes in (native-entry.sh, SMOKE_DISK=1): written
// before the app opens, and granted as a root the way main's own store keeps one: with no readOnly
// field it takes edits (MW35). Every name here is one check of files-steps-disk.mjs.
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeProblemFiles } from "./files-problems-fixture.mjs";

const HOME = process.env.HOME;
export const DISK_ROOT = join(HOME ?? "/tmp/home", "Local");
export const DISK = {
  anchor: "anchor", renameMenu: "rename-menu.txt", renameF2: "rename-f2.txt", trash: "trash-me.txt", save: "save-me.txt",
  link: "link.txt", linkTarget: "target-of-link.txt", git: "with-git",
};
export const LINK_TARGET_BODY = "the link points here\n";

function write() {
  mkdirSync(join(DISK_ROOT, DISK.anchor, "inside"), { recursive: true });
  mkdirSync(join(DISK_ROOT, DISK.git, ".git"), { recursive: true });
  writeFileSync(join(DISK_ROOT, DISK.git, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(DISK_ROOT, DISK.git, "README.txt"), "a repository\n");
  for (const name of [DISK.renameMenu, DISK.renameF2, DISK.trash, DISK.save]) writeFileSync(join(DISK_ROOT, name), `${name}\n`);
  writeFileSync(join(DISK_ROOT, DISK.linkTarget), LINK_TARGET_BODY);
  symlinkSync(DISK.linkTarget, join(DISK_ROOT, DISK.link));
  writeProblemFiles(DISK_ROOT);
  const store = join(HOME, ".config", "osionos", "files-edition");
  mkdirSync(store, { recursive: true, mode: 0o700 });
  const root = { id: "5a0c1e7d2b3f4a69", realpath: DISK_ROOT, appOrigin: "app://files", addedAt: Date.now() };
  writeFileSync(join(store, "folders.json"), `${JSON.stringify({ roots: [root] }, null, 2)}\n`, { mode: 0o600 });
}

if (process.argv[1]?.endsWith("files-disk-fixture.mjs")) write();
