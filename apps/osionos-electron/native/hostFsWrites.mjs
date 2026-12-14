// What a save to a granted folder must pass before the Connector's fs-save runs (groot ADR 0099):
// the request names exactly one of two outcomes and always carries what it expects on disk (LF35),
// nothing under a `.git` is written, by the path asked for or by where a link leads (LF12, LF37),
// a few files that tools run are named so main can ask first, and two saves of one file never
// overlap (LF36).
import path from "node:path";
import { resolveEntry, resolveTarget } from "./.generated/hostfs/fs-confine.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";

const SHA256 = /^[a-f0-9]{64}$/;

/** "replace" for a hash over an existing file, "create" for null over an absent one, else null. */
export function saveMode({ expect, create, overwrite }) {
  if (typeof expect === "string" && SHA256.test(expect) && overwrite === true && create === false) return "replace";
  if (expect === null && create === true && overwrite === false) return "create";
  return null;
}

const partsOf = (rel) => rel.split(/[\\/]+/).filter(Boolean).map((part) => part.toLowerCase());

/** Whether any part of the path is `.git`, in any letter case: a folder, a worktree's gitfile, a file inside. */
export const touchesGit = (rel) => partsOf(rel).includes(".git");

// Caveat: a name match on well-known places (LF37, MW17). A tool that runs another file (a Makefile,
// a package.json script, `.git` hooks moved by core.hooksPath, a shell file sourced under another
// name) is not asked about; the owner allowed edits in the folder knowing it holds code. A folder
// matches at any depth, so `src/bin/x` asks too: over-asking, never under-asking.
const SENSITIVE_FILES = [
  ".envrc", ".npmrc", ".bashrc", ".zshrc", ".profile", ".bash_profile", ".zprofile", ".zshenv", ".bash_login",
  ".gitconfig", ".pam_environment",
];
const SENSITIVE_FOLDERS = [
  ".vscode/", ".github/workflows/", ".husky/", ".ssh/", ".config/autostart/", ".config/systemd/user/",
  "Library/LaunchAgents/", ".local/bin/", "bin/",
];

/** The pattern the owner is asked about before this file is saved, or null. */
export function sensitivePattern(rel) {
  const parts = partsOf(rel);
  const name = parts.at(-1);
  if (SENSITIVE_FILES.includes(name)) return name;
  const folders = `/${parts.slice(0, -1).join("/")}/`;
  return SENSITIVE_FOLDERS.find((folder) => folders.includes(`/${folder.toLowerCase()}`)) ?? null;
}

// The file's own realpath when it exists, else its resolved folder plus its name.
async function landingOf(root, rel) {
  try {
    return await resolveTarget(root, rel);
  } catch (error) {
    if (fsFail(error).wireCode !== "NotFound") throw error;
    return resolveEntry(root, rel);
  }
}

/** Where a save lands inside `root`; PermissionDenied when the path asked for, or the place a link leads, is under a `.git`. */
export async function saveLanding(root, rel) {
  if (touchesGit(rel)) throw fsFail("PermissionDenied");
  const landing = await landingOf(root, rel);
  if (touchesGit(path.relative(root, landing))) throw fsFail("PermissionDenied");
  return landing;
}

/** Runs tasks that share a key one after another, in arrival order; other keys do not wait. */
export function createKeyedQueue() {
  const tails = new Map();
  return function inTurn(key, task) {
    const result = (tails.get(key) ?? Promise.resolve()).then(task);
    const tail = result.catch(() => {});
    tails.set(key, tail);
    void tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
    return result;
  };
}
