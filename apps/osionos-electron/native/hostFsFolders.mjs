// New folder in a "This computer" root (ruling 2026-12-13 disk file tabs, amendment D, LF49-LF52).
// The wire already refuses `.`, `..` and empty segments, but resolveEntry turns ".", "a/.." and
// "./" into the root itself, so main checks again here and never trusts the wire alone (LF49).
// A move and a rename share the per-root queue and the landing rules; they live in hostFsMoves
// (LF53, LF65-LF67). A delete shares the queue and goes to the Trash only; it lives in hostFsDeletes
// (LF56-LF59, MW3).
import path from "node:path";
import { isFsRel } from "./.generated/hostfs/fs-wire.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { GateRefusal } from "./hostFsLimits.mjs";
import { createKeyedQueue, saveLanding } from "./hostFsWrites.mjs";
import { createMove, createRename } from "./hostFsMoves.mjs";
import { createDelete } from "./hostFsDeletes.mjs";

const strictlyInside = (real, entry) => {
  const rel = path.relative(real, entry);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
};

// Where the new folder lands: a real path strictly inside the root, never under a `.git` (LF49, LF51).
async function folderLanding(real, rel) {
  if (rel === "" || !isFsRel(rel)) throw fsFail("PermissionDenied");
  const landing = await saveLanding(real, rel);
  if (!strictlyInside(real, landing)) throw fsFail("PermissionDenied");
  return landing;
}

// The delete's box side rides along as `trashing`: { describe, inOneBox, confirmDelete, trash }.
export function createFolderOps({ platform, ops, editable, sensitiveRefusal, enqueue, claimedDirs, isWorkspaceRoot, trashing }) {
  // LF50: structural ops on one root run one at a time, keyed by the root's realpath.
  const oneStructuralOpPerRoot = createKeyedQueue();

  async function mkdir(session, { root, rel }) {
    try {
      // LF49: Windows splits on `\` too, which the wire's segment rule does not see.
      if (platform === "win32") return { error: "ReadOnly" };
      const real = await editable(root);
      await folderLanding(real, rel);
      const refused = await sensitiveRefusal(session, root, rel, { folder: true });
      if (refused) return { error: refused };
      return await enqueue(session, () => oneStructuralOpPerRoot(`root:${real}`, async () => {
        const now = await editable(root);
        await folderLanding(now, rel);
        await ops.mkdir(now, rel);
        return {};
      }));
    } catch (error) {
      if (error instanceof GateRefusal) throw error;
      return { error: fsFail(error).wireCode };
    }
  }

  const relocation = {
    platform, ops, editable, sensitiveRefusal, enqueue, claimedDirs, isWorkspaceRoot,
    inTurn: oneStructuralOpPerRoot, landing: folderLanding,
  };

  const remove = createDelete({ ...relocation, ...trashing });
  return { mkdir, move: createMove(relocation), rename: createRename(relocation), delete: remove };
}
