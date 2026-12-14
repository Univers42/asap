// Move inside one "This computer" root (ruling 2026-12-13 disk file tabs, amendment E, LF65-LF67).
// A wire op of its own, so the refused `rename` stays literal (LF53): main builds the target as
// toDir/basename(rel) and the frame cannot choose a name; toDir "" is the top, the one place "" is
// taken (LF65). Both ends pass LF49-LF51, LF54 and LF55; a folder is walked first (LF66); the move is
// the Connector's fs-ops rename, so a failure is a refusal and never a copy plus delete (LF10, LF67).
// Caveat: the occupant check compares realpaths by prefix, so a link inside the folder that points at
// another root is moved as a link, not refused; and a same-user program can change the tree between
// the checks and the rename (the same gap LF53 names), which the rename itself does not re-check.
import { lstat } from "node:fs/promises";
import path from "node:path";
import { isFsRel } from "./.generated/hostfs/fs-wire.mjs";
import { isInside, resolveEntry, resolveTarget } from "./.generated/hostfs/fs-confine.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { GateRefusal } from "./hostFsLimits.mjs";
import { touchesGit } from "./hostFsWrites.mjs";
import { refusalOf, refusedFor } from "./hostFsWhy.mjs";
import { isThere, pageRefusal, relOf, walkedOrRefused } from "./hostFsEntryChecks.mjs";

// The folder the entry goes into, as a realpath inside the root; "" is the root itself (LF65).
async function intoFolder(real, toDir) {
  if (!isFsRel(toDir) || touchesGit(toDir)) throw fsFail("PermissionDenied");
  const dir = toDir === "" ? real : await resolveTarget(real, toDir);
  if (touchesGit(relOf(real, dir))) throw fsFail("PermissionDenied");
  if (!(await lstat(dir)).isDirectory()) throw fsFail("NotADirectory");
  return dir;
}

// A move's landing: toDir/basename(entry), never into the entry itself (LF65).
async function intoToDir({ real, entry, request }) {
  const dir = await intoFolder(real, request.toDir);
  if (isInside(entry, dir)) throw fsFail("Unsupported");
  return path.join(dir, path.basename(entry));
}

/** Both ends of a structural op checked on realpaths: what moves, where it lands, and whether it is a folder. */
async function checkEnds({ real, request, landing, claimed, pages, walk }, targetOf) {
  // landing refuses a `.git` by name or where a link leads (LF49, LF51); what moves is the entry
  // itself, a link included, so its name is basename(rel) (LF65).
  await landing(real, request.rel);
  const entry = await resolveEntry(real, request.rel);
  if (entry === real || touchesGit(relOf(real, entry))) throw fsFail("PermissionDenied");
  const info = await lstat(entry).catch((error) => { throw fsFail(error); });
  const folder = info.isDirectory();
  const target = await targetOf({ real, entry, request, landing });
  if (await isThere(target)) throw fsFail("AlreadyExists");
  // LF51: neither end may be, or hold, another root or a workspace folder, read fresh.
  if ((await claimed()).some((dirOf) => isInside(entry, dirOf) || isInside(target, dirOf))) {
    throw fsFail("PermissionDenied");
  }
  if (pages && (await pageRefusal(entry, target, folder))) throw refusedFor("page");
  if (walk && folder) await walkedOrRefused(entry, pages);
  return { targetRel: relOf(real, target), folder, into: relOf(real, path.dirname(target)) };
}

// deps: the folder ops' own (platform, ops, editable, sensitiveRefusal, enqueue), the LF50 queue
// `inTurn`, the LF49 `landing`, and the fresh LF51/LF54 reads `claimedDirs` and `isWorkspaceRoot`.
// `targetOf` names where the entry lands; the rest is the same for every op that relocates an entry.
function createRelocation({ platform, ops, editable, sensitiveRefusal, enqueue, inTurn, landing, claimedDirs, isWorkspaceRoot }, targetOf) {
  return async function relocate(session, request) {
    const { root, rel } = request;
    const checked = (real, walk) =>
      checkEnds({ real, request, landing, claimed: claimedDirs, pages: isWorkspaceRoot(root), walk }, targetOf);
    try {
      // LF49: Windows splits on `\` too, which the wire's segment rule does not see.
      if (platform === "win32") return { error: "ReadOnly" };
      const real = await editable(root);
      const { targetRel, folder, into } = await checked(real, false);
      const refused = await sensitiveRefusal(session, root, rel, { folder, to: targetRel, into });
      if (refused) return { error: refused };
      return await enqueue(session, () => inTurn(`root:${real}`, async () => {
        // LF49: the owner's yes and the tree are read again at commit; the walk runs only here (LF66).
        const now = await editable(root);
        const again = await checked(now, true);
        await ops.rename(now, rel, again.targetRel, false);
        return { rel: again.targetRel };
      }));
    } catch (error) {
      if (error instanceof GateRefusal) throw error;
      return refusalOf(error);
    }
  };
}

export const createMove = (deps) => createRelocation(deps, intoToDir);
