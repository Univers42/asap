// The "This computer" folder the files smoke writes in (native-entry.sh, SMOKE_DISK=1): written
// before the app opens, and granted as a root the way main's own store keeps one: with no readOnly
// field it takes edits (MW35). OS permissions still constrain each save.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeProblemFiles } from "./files-problems-fixture.mjs";
import { writeRepo } from "./files-scm-fixture.mjs";
import { writeBuild } from "./files-run-fixture.mjs";

const HOME = process.env.HOME;
export const DISK_ROOT = join(HOME ?? "/tmp/home", "Local");
export const DISK = {
  arm: "arm-target.txt", osLocked: "os-locked.txt", osLockedDir: "os-locked-dir", osImmutable: "os-immutable.txt",
  anchor: "anchor", renameMenu: "rename-menu.txt", renameF2: "rename-f2.txt", trash: "trash-me.txt", save: "save-me.txt",
  link: "link.txt", linkTarget: "target-of-link.txt", git: "with-git", copy: "copy-me.txt", cut: "cut-me.txt",
  page: "menu-page.html",
};
export const diskPage = (marker) => `<!doctype html><title>menu page</title><p id=m>${marker}</p>\n`;
// A second granted folder, already editable, for a paste from one root into another (MW33 step 1).
export const OTHER_ROOT = join(HOME ?? "/tmp/home", "Other");
// tray/, onto-tray.txt and tray/raise-me.txt are the same-frame drags' (files-steps-same-frame.mjs):
// few enough rows that both a folder row and empty space below the rows stay in view.
export const OTHER = { inbox: "inbox", tray: "tray", ontoTray: "onto-tray.txt", raiseMe: "raise-me.txt" };
export const LINK_TARGET_BODY = "the link points here\n";

function write() {
  mkdirSync(join(DISK_ROOT, DISK.anchor, "inside"), { recursive: true });
  mkdirSync(join(DISK_ROOT, DISK.git, ".git"), { recursive: true });
  writeFileSync(join(DISK_ROOT, DISK.git, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(DISK_ROOT, DISK.git, "README.txt"), "a repository\n");
  mkdirSync(join(OTHER_ROOT, OTHER.inbox), { recursive: true });
  mkdirSync(join(OTHER_ROOT, OTHER.tray), { recursive: true });
  writeFileSync(join(OTHER_ROOT, OTHER.tray, OTHER.raiseMe), `${OTHER.raiseMe}\n`);
  writeFileSync(join(OTHER_ROOT, OTHER.ontoTray), `${OTHER.ontoTray}\n`);
  for (const name of [DISK.renameMenu, DISK.renameF2, DISK.trash, DISK.save, DISK.copy, DISK.cut]) writeFileSync(join(DISK_ROOT, name), `${name}\n`);
  writeFileSync(join(DISK_ROOT, DISK.page), diskPage("menu page"));
  writeFileSync(join(DISK_ROOT, DISK.arm), "arm target\n");
  chmodSync(join(DISK_ROOT, DISK.arm), 0o644);
  writeFileSync(join(DISK_ROOT, DISK.linkTarget), LINK_TARGET_BODY);
  symlinkSync(DISK.linkTarget, join(DISK_ROOT, DISK.link));
  writeProblemFiles(DISK_ROOT);
  const store = join(HOME, ".config", "osionos", "files-edition");
  mkdirSync(store, { recursive: true, mode: 0o700 });
  const root = { id: "5a0c1e7d2b3f4a69", realpath: DISK_ROOT, appOrigin: "app://files", addedAt: Date.now() };
  const other = { id: "7b1d2e8f3c4a5b60", realpath: OTHER_ROOT, appOrigin: "app://files", addedAt: Date.now(), allowEdits: true };
  writeFileSync(join(store, "folders.json"), `${JSON.stringify({ roots: [root, other, writeRepo(), writeBuild()] }, null, 2)}\n`, { mode: 0o600 });
  if (process.platform === "win32") return;
  const file = join(DISK_ROOT, DISK.osLocked);
  const dir = join(DISK_ROOT, DISK.osLockedDir);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, DISK.osLocked);
  writeFileSync(join(dir, "inside.txt"), "inside.txt");
  if (process.platform === "darwin") {
    const immutable = join(DISK_ROOT, DISK.osImmutable);
    writeFileSync(immutable, DISK.osImmutable);
    execFileSync("chflags", ["uchg", immutable]);
  }
  chmodSync(file, 0o444);
  chmodSync(dir, 0o555);
}

if (process.argv[1]?.endsWith("files-disk-fixture.mjs")) write();
