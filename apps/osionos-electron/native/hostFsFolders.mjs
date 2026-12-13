// New folder in a "This computer" root (ruling 2026-12-13 disk file tabs, amendment D, LF49-LF52).
// The wire already refuses `.`, `..` and empty segments, but resolveEntry turns ".", "a/.." and
// "./" into the root itself, so main checks again here and never trusts the wire alone (LF49).
// A move shares the per-root queue and the landing rules; it lives in hostFsMoves (LF65-LF67).
// Renames and deletes are not served (LF53).
import path from "node:path";
import { isFsRel } from "./.generated/hostfs/fs-wire.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { GateRefusal } from "./hostFsLimits.mjs";
import { createKeyedQueue, saveLanding } from "./hostFsWrites.mjs";
import { createMove } from "./hostFsMoves.mjs";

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

export function createFolderOps({ platform, ops, editable, sensitiveRefusal, enqueue, claimedDirs, isWorkspaceRoot }) {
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

  const move = createMove({
    platform, ops, editable, sensitiveRefusal, enqueue, claimedDirs, isWorkspaceRoot,
    inTurn: oneStructuralOpPerRoot, landing: folderLanding,
  });

  return { mkdir, move };
}
