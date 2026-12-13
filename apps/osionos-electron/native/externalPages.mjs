// The rules a workspace attached from a folder the owner already had (groot ADR 0100) adds to
// the page store: a bounded scan (LF41), ids derived instead of written at scan (LF42), pages a
// save would change kept read-only (LF43) and page folders that hold anything but pages never
// moved or trashed (LF44). pageFiles.mjs calls these hooks only for such a workspace.
import { createHash } from "node:crypto";
import { opendir } from "node:fs/promises";
import { join, posix } from "node:path";
import { MAX_DEPTH, capCounter, hashOf, isPageEntry } from "./workspaceFs.mjs";
import { parsePage, summaryOf } from "./pageSummary.mjs";
import { fileTextOf } from "./pageFileText.mjs";
import { siblingKind } from "./siblingFolders.mjs";

// Caveat: the caps are a guess at "a notes folder, not a home directory or a node_modules
// tree"; a real notes folder past 5 000 pages is refused and needs a smaller folder attached.
export const EXTERNAL_CAP = Object.freeze({ entries: 50_000, pages: 5_000 });

// LF42: sha256(workspaceId ‖ "\0" ‖ rel) shaped as a UUID (version nibble 8, RFC variant), so
// the same file gets the same id on every scan until the app writes it into the file.
export function derivedId(workspaceId, rel) {
  const h = createHash("sha256").update(`${workspaceId}\0${rel}`, "utf8").digest("hex");
  const variant = ((Number.parseInt(h[16], 16) & 3) | 8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// LF41 at attach: the same counting rule as the scan (scanWorkspace's cap), walked with async
// reads so a huge folder never blocks the main process. Throws TooLargeError past the cap.
export async function countTree(dir, cap = EXTERNAL_CAP) {
  const count = capCounter(cap);
  const walk = async (path, depth) => {
    if (depth > MAX_DEPTH) return;
    for await (const entry of await opendir(path)) {
      if (entry.name.startsWith(".")) continue;
      count(isPageEntry(entry));
      if (entry.isDirectory()) await walk(join(path, entry.name), depth + 1);
    }
  };
  await walk(dir, 0);
}

// LF43: would saving this page, untouched, change how its body renders? A body that still
// carries the blocks the app saved with it is the app's own and never lossy.
// Caveat: costs one parse and two renders per file read; a construct both renders drop (an
// HTML comment, say) is not seen, so an edit can still lose it.
function isLossy(codec, parsed) {
  if (parsed.meta.asap_body_hash === hashOf(parsed.body)) return false;
  const saved = fileTextOf(codec, { ...parsed.patch, content: parsed.content }, "lossy-check");
  return !codec.rendersTheSame(parsed.body, codec.splitFrontMatter(saved).body);
}

export function externalRules({ root, workspaceId, codec, confirmTrashFolder = async () => false, cap = EXTERNAL_CAP }) {
  return {
    cap,
    derive(text) {
      const parsed = parsePage(codec, text);
      return { ...summaryOf(parsed), lossy: isLossy(codec, parsed) };
    },

    // An id-less file served under its derived id; a second file deriving the same id (it cannot
    // happen short of a sha256 collision, or a file stamped with another's id) gets F3's suffix.
    serveUnstamped(rel, hash, into) {
      const fileId = derivedId(workspaceId, rel);
      const id = into.has(fileId) ? `${fileId}~copy-${hashOf(rel).slice(0, 8)}` : fileId;
      into.set(id, { id, fileId, rel, hash, unstamped: true });
    },

    // The file with its id (and a title, so the rename does not lose the old name) written in,
    // or null when it already carries that id.
    stamped(text, id, rel) {
      const split = codec.splitFrontMatter(text);
      const meta = split.meta || {};
      if (meta.id === id) return null;
      return codec.joinFrontMatter({ ...meta, id, title: meta.title ?? posix.basename(rel.slice(0, -".omd".length)) }, split.body);
    },

    // LF44 for a move: neither the folder that travels nor the one it lands on may hold other files.
    moveRefusal(fromDir, toDir) {
      return [fromDir, toDir].some((dir) => siblingKind(root, dir).kind === "other") ? "sibling_folder_not_pages" : null;
    },

    // LF44 for a delete: other files refuse; a folder of pages goes only on the owner's yes.
    async trashRefusal(dir) {
      const { kind, count } = siblingKind(root, dir);
      if (kind === "other") return "sibling_folder_not_pages";
      if (kind === "none" || count === 0) return null;
      return (await confirmTrashFolder({ name: posix.basename(dir), count })) === true ? null : "sibling_folder_declined";
    },
  };
}
