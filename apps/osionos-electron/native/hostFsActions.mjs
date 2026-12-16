// The host actions a files frame asks of main (ADR 0109, ruling WB5 WB6 WB10): copy a path, reveal an
// entry in the OS file manager, open a terminal in a folder, preview a page in the web tab (ADR 0112), stream a file to a copy the owner places (ADR 0113 BF45),
// and open a local HTML page in the default browser (ADR 0117 HL14).
// The frame names root + rel only (LF25); main resolves the realpath inside the granted root, never
// under `.git` (LF37), and answers `{ok}` or, for a preview, the minted URL: no path ever travels back.
// The clipboard, the file manager, the terminal and the preview registry are main's deps.
import { createReadStream } from "node:fs";
import { lstat, stat } from "node:fs/promises";
import path from "node:path";
import { resolveTarget } from "./.generated/hostfs/fs-confine.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { relOf } from "./hostFsEntryChecks.mjs";
import { touchesGit } from "./hostFsWrites.mjs";
import { CHUNK } from "./hostFsDownload.mjs";
import { openLocal, touchesPrivate } from "./hostFsOpen.mjs";
import { refusedFor } from "./hostFsWhy.mjs";

export const ACTION_OPS = new Set(["reveal", "copyPath", "openTerminal", "preview", "open", "openInBrowser"]);
const PREVIEWABLE = new Set([".html", ".htm", ".pdf"]);
const BROWSER_PAGES = new Set([".html", ".htm", ".xhtml"]);
// HL14: a dot segment is hidden, so the browser never gets a page from .config, .ssh or a dot folder.
const hidesAny = (rel) => touchesPrivate(rel) || rel.split(/[\\/]/u).some((segment) => segment.startsWith("."));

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

// A link whose target leaves the root is refused by name, so the frame can say so instead of "protected" (#264).
async function realInside(rootReal, rel) {
  if (touchesGit(rel)) throw refusedFor("git");
  const real = await resolveTarget(rootReal, rel).catch(async (error) => {
    const isLink = await lstat(path.join(rootReal, rel)).then((found) => found.isSymbolicLink(), () => false);
    throw fsFail(error).wireCode === "PermissionDenied" && isLink ? refusedFor("link-outside") : error;
  });
  if (touchesGit(relOf(rootReal, real))) throw refusedFor("git");
  return real;
}

/** `{ reveal, copyPath, openTerminal }` over `rootOf(id) → realpath`; a missing dep answers Unsupported. */
export function createHostActions({ rootOf, copyText, reveal, openTerminal, preview, openInBrowser }) {
  const needs = (dep) => { if (typeof dep !== "function") throw fsFail("Unsupported"); };
  // HL14: a regular file whose realpath ends in .html, .htm or .xhtml (so a.html linking to a .desktop
  // launcher is refused), with no private or hidden segment by the name asked or the name resolved.
  async function browserPage({ root, rel }) {
    needs(openInBrowser);
    const rootReal = await rootOf(root);
    const real = await realInside(rootReal, rel);
    if (hidesAny(rel) || hidesAny(relOf(rootReal, real))) throw refusedFor("private");
    const isFile = (await stat(real)).isFile();
    if (!isFile || !BROWSER_PAGES.has(path.extname(real).toLowerCase())) throw refusedFor("not-html");
    return { real, name: path.basename(real) };
  }
  return {
    browserPage,
    // HL14: checked again after the owner's yes; a page that now resolves elsewhere is not opened.
    async openInBrowser({ root, rel }, asked) {
      const { real } = await browserPage({ root, rel });
      if (real !== asked) throw fsFail("Conflict");
      await openInBrowser(real);
      return {};
    },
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
    // ADR 0113 BF4: the one resolver; the app asks it for every file it opens on the desktop.
    async open({ root, rel }) {
      const rootReal = await rootOf(root);
      return openLocal({ rootReal, rel, real: await realInside(rootReal, rel), preview });
    },
    // ADR 0113 BF45: what "Download a copy" streams; refused before any dialog when it is not a
    // plain file or names a private entry (BF12), by the name asked or the name it resolves to.
    async sourceOf({ root, rel }) {
      const rootReal = await rootOf(root);
      const real = await realInside(rootReal, rel);
      if (touchesPrivate(rel) || touchesPrivate(relOf(rootReal, real))) throw refusedFor("private");
      const found = await stat(real);
      if (found.isDirectory()) throw fsFail("IsADirectory");
      if (!found.isFile()) throw fsFail("Unsupported");
      return { name: path.basename(rel), chunks: (signal) => createReadStream(real, { highWaterMark: CHUNK, signal }) };
    },
    // Deprecated by ADR 0113 BF4 (`open`); kept until the app's last caller moves.
    // LP11: the token serves the realpath's folder, so a link inside the root previews its target's.
    async preview({ root, rel }) {
      if (typeof preview !== "function") throw refusedFor("no-web-tab");
      const real = await realInside(await rootOf(root), rel);
      const isFile = (await stat(real)).isFile();
      if (!isFile || !PREVIEWABLE.has(path.extname(real).toLowerCase())) throw refusedFor("not-previewable");
      const url = preview(path.dirname(real), path.basename(real));
      if (!url) throw refusedFor("no-web-tab");
      return { url };
    },
  };
}
