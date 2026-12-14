// Checks a structural op (move, rename, delete) runs on an entry of a "This computer" root, on
// realpaths (ruling 2026-12-13 disk file tabs, LF54, LF58, LF66). One copy, so a page or `.git` rule
// cannot drift between the ops that need it.
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { resolveEntry } from "./.generated/hostfs/fs-confine.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { isPage, walkFolder } from "./folderWalk.mjs";
import { touchesGit } from "./hostFsWrites.mjs";
import { refusedFor } from "./hostFsWhy.mjs";

export { isPage };
export const relOf = (real, abs) => path.relative(real, abs).split(path.sep).join("/");
// An unreadable folder is a plain PermissionDenied: no why in the set names it.
const WALK_REFUSALS = { git: () => refusedFor("git"), page: () => refusedFor("page"), budget: () => refusedFor("too-large"), unreadable: () => fsFail("PermissionDenied") };

/**
 * The entry a structural op acts on: itself, never where a link at its end leads, in a folder strictly
 * inside the root and never under a `.git` reached through a link (LF49, LF51). resolveEntry turns
 * "." and "a/.." into the root, so the root itself is refused here too.
 */
export async function entryOf(real, rel) {
  const entry = await resolveEntry(real, rel);
  if (entry === real || touchesGit(relOf(real, entry))) throw fsFail("PermissionDenied");
  return entry;
}

export async function isThere(abs) {
  try {
    await lstat(abs);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw fsFail(error);
  }
}

const pageBeside = async (abs) => {
  const wanted = `${path.basename(abs)}.omd`.toLowerCase();
  return (await readdir(path.dirname(abs))).some((name) => name.toLowerCase() === wanted);
};

// LF54: in a workspace root a page never moves, nor a folder holding one or standing beside its own
// `<name>.omd`, at either end. `target` is null when the op has one end (a delete).
export async function pageRefusal(entry, target, folder) {
  if (isPage(entry) || (target !== null && isPage(target))) return true;
  if (!folder) return false;
  return (await pageBeside(entry)) || (target !== null && (await pageBeside(target)));
}

/** LF58/LF66: a folder walked with lstat only, within the walk's budget; answers what was walked. */
export async function walkedOrRefused(entry, pages) {
  const walked = await walkFolder(entry, { pages });
  if (walked.refused) throw WALK_REFUSALS[walked.refused]();
  return walked;
}
