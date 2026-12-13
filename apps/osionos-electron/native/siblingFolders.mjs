// What sits in a page's `<name>/` folder of an external workspace (groot ADR 0100 LF44): the
// store moves and trashes that folder with its page, so it must hold only pages. Every name
// counts, dot names included: a `.git` or `.env` in there is exactly what must not travel.
// Caveat: strict by design, so a folder of pages that also holds a Finder `.DS_Store` or a
// `Thumbs.db` reads as "other" and its page cannot be moved or deleted from ASAP until the
// stray file is removed; that over-refusal is the safe direction.
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { MAX_DEPTH, isPageEntry } from "./workspaceFs.mjs";

// .omd files under dir, or null when anything else (a link, another file, a tree deeper than
// MAX_DEPTH) is found.
function pagesIn(dir, depth) {
  if (depth > MAX_DEPTH) return null;
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const found = entry.isDirectory() ? pagesIn(join(dir, entry.name), depth + 1) : isPageEntry(entry) ? 1 : null;
    if (found === null) return null;
    count += found;
  }
  return count;
}

// {kind: "none"} when rel does not exist, "pages" with their count, or "other". A link in place
// of the folder is "other": trashing it would trash a target outside the workspace.
export function siblingKind(root, rel) {
  let st;
  try { st = lstatSync(join(root, rel)); } catch (e) {
    if (e.code === "ENOENT") return { kind: "none", count: 0 };
    throw e;
  }
  if (!st.isDirectory()) return { kind: "other", count: 0 };
  const count = pagesIn(join(root, rel), 0);
  return count === null ? { kind: "other", count: 0 } : { kind: "pages", count };
}
