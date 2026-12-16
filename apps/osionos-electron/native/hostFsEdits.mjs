// The edits a files session serves on this computer's folders (groot ADR 0098 LF32-LF37): the
// owner's yes in main's own box turns a folder's edits on, a sensitive file asks once per session,
// and a save lands past the rules in hostFsWrites. Split from hostFsSessions to keep each file to
// one concern; the sessions own the queue, the box limiter and the broadcast these use.
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { refusalOf } from "./hostFsWhy.mjs";
import { GateRefusal } from "./hostFsLimits.mjs";
import { createKeyedQueue, saveLanding, saveMode, sensitivePattern } from "./hostFsWrites.mjs";

/** deps: roots, spaces, ops, inOneBox, confirmEdits, confirmSensitive, broadcast, enqueue. */
export function createEditOps({ roots, spaces, ops, inOneBox, confirmEdits, confirmSensitive, broadcast, enqueue }) {
  const oneSavePerFile = createKeyedQueue();

  // The owner's yes in main's own box is the only thing that lifts a folder's read-only (LF32, MW39).
  async function allowEdits(rootId) {
    try {
      const root = await roots.describe(rootId);
      if (!root) return { error: "PermissionDenied" };
      if (root.allowEdits) return { ok: true, allowEdits: true };
      const asked = await inOneBox(() => confirmEdits({ label: root.label, path: root.path }));
      if (asked.refused) return { error: "Interrupted" };
      if (asked.answer !== true) return { ok: true, allowEdits: false };
      await roots.allowEdits(rootId);
      broadcast({ op: "roots" });
      return { ok: true, allowEdits: true };
    } catch (error) {
      return { error: fsFail(error).wireCode };
    }
  }

  // No box: it only turns safety on (MW38). Queued like any op, so the session's limits hold.
  async function makeReadOnly(session, rootId) {
    return enqueue(session, async () => {
      if (!(await roots.describe(rootId))) throw fsFail("PermissionDenied");
      await roots.makeReadOnly(rootId);
      broadcast({ op: "roots" });
      return { allowEdits: false };
    });
  }

  // Once per session for each (folder, pattern): a file that tools on this computer run (LF37). A new
  // folder is checked as the file it will hold, `rel/x`, since the pattern matches parents (LF52). A
  // move names its landing `to` and the folder `into`, a rename its `newName`, and one box covers both
  // ends (LF55).
  async function sensitiveRefusal(session, rootId, rel, { folder = false, to = null, into, newName } = {}) {
    const patternOf = (name) => sensitivePattern(folder ? `${name}/x` : name);
    const keys = [rel, ...(to === null ? [] : [to])].map(patternOf).filter(Boolean).map((pattern) => `${rootId}:${pattern}`);
    if (keys.every((key) => session.confirmed.has(key))) return null;
    const root = await roots.describe(rootId);
    if (!root) return "PermissionDenied";
    const box = {
      label: root.label, name: rel, ...(folder && { folder }),
      ...(into !== undefined && { into }), ...(newName !== undefined && { newName }),
    };
    const asked = await inOneBox(() => confirmSensitive(box));
    if (asked.refused) return "Interrupted";
    if (asked.answer !== true) return "PermissionDenied";
    for (const key of keys) session.confirmed.add(key);
    return null;
  }

  // The folder as it is allowed now, read fresh (LF34), or the wire code that refuses the save.
  async function editable(rootId) {
    const served = await roots.access(rootId);
    if (!served) throw fsFail("PermissionDenied");
    if (!served.allowEdits) throw fsFail("ReadOnly");
    return served.real;
  }

  // Caveat: a save past the op deadline is answered Interrupted yet may still land; the page then
  // finds the disk differs from what it loaded and asks the person, it never saves over blindly.
  async function write(session, request) {
    try {
      if (!saveMode(request)) return { error: "Unsupported" };
      const root = await editable(request.root);
      const landing = await saveLanding(root, request.rel);
      if (spaces.refusesSave(request.root, request.rel, landing)) return { error: "ReadOnly" };
      const refused = await sensitiveRefusal(session, request.root, request.rel);
      if (refused) return { error: refused };
      const step = session.saves.take(request);
      if (!step.commit) return { ok: true, received: step.received };
      const { rel, bytes, options } = step.commit;
      return await enqueue(session, () => oneSavePerFile(landing, async () => {
        await ops.save(await editable(request.root), rel, bytes, options);
        return { saved: bytes.length };
      }));
    } catch (error) {
      session.saves.drop();
      if (error instanceof GateRefusal) throw error;
      return refusalOf(error);
    }
  }

  return { allowEdits, makeReadOnly, sensitiveRefusal, editable, write, inTurnFile: oneSavePerFile };
}
