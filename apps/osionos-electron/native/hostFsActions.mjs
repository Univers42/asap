// The host actions a files frame asks of main (ADR 0109, ruling WB5 WB6 WB10): copy a path, reveal an
// entry in the OS file manager, open a terminal in a folder. The frame names root + rel only (LF25);
// main resolves the realpath inside the granted root, never under `.git` (LF37), and answers `{ok}`:
// no path ever travels back. The clipboard, the file manager and the terminal are main's deps.
import { stat } from "node:fs/promises";
import path from "node:path";
import { resolveTarget } from "./.generated/hostfs/fs-confine.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { relOf } from "./hostFsEntryChecks.mjs";
import { touchesGit } from "./hostFsWrites.mjs";
import { refusedFor } from "./hostFsWhy.mjs";

export const ACTION_OPS = new Set(["reveal", "copyPath", "openTerminal"]);

// A C0 control or DEL in a copied path would paste as a line break or an escape into a shell (WB5).
const UNSAFE_TEXT = /[\u0000-\u001f\u007f]/;

/** Writes `rel` ("." for the top) to the clipboard; the one relative copy, local or machine (WB5 WB8). */
export function copyRelative(copyText, rel) {
  if (typeof copyText !== "function") throw fsFail("Unsupported");
  if (touchesGit(rel)) throw refusedFor("git");
  const text = rel || ".";
  if (UNSAFE_TEXT.test(text)) throw refusedFor("unsafe-name");
  copyText(text);
  return {};
}

async function realInside(rootReal, rel) {
  if (touchesGit(rel)) throw refusedFor("git");
  const real = await resolveTarget(rootReal, rel);
  if (touchesGit(relOf(rootReal, real))) throw refusedFor("git");
  return real;
}

/** `{ reveal, copyPath, openTerminal }` over `rootOf(id) → realpath`; a missing dep answers Unsupported. */
export function createHostActions({ rootOf, copyText, reveal, openTerminal }) {
  const needs = (dep) => { if (typeof dep !== "function") throw fsFail("Unsupported"); };
  return {
    async copyPath({ root, rel, relative }) {
      needs(copyText);
      const real = await realInside(await rootOf(root), rel);
      if (relative) return copyRelative(copyText, rel);
      if (UNSAFE_TEXT.test(real)) throw refusedFor("unsafe-name");
      copyText(real);
      return {};
    },
    async reveal({ root, rel }) {
      needs(reveal);
      reveal(await realInside(await rootOf(root), rel));
      return {};
    },
    async openTerminal({ root, rel }) {
      needs(openTerminal);
      const real = await realInside(await rootOf(root), rel);
      const dir = (await stat(real)).isDirectory() ? real : path.dirname(real);
      if (!(await openTerminal(dir))) throw fsFail("PermissionDenied");
      return {};
    },
  };
}
