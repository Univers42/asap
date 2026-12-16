// The page's "Make writable…" and "Make file read-only" (ruling os-permissions-change P4, P5): main re-derives
// every fact, asks the owner in its own box before adding a write bit, and runs the change in the file's save
// queue so a save and a mode change never interleave. Machines and Windows answer Unsupported (FC17, FC19).
import { lstat } from "node:fs/promises";
import path from "node:path";
import { resolveEntry } from "./.generated/hostfs/fs-confine.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { stat } from "./.generated/hostfs/fs-ops.mjs";
import { GateRefusal } from "./hostFsLimits.mjs";
import { finderLocks } from "./finderLock.mjs";
import { createChainOps } from "./hostFsChain.mjs";
import { changeOwnerWrite, liftCause, lockable, supported } from "./hostFsMode.mjs";
import { saveLanding, touchesGit } from "./hostFsWrites.mjs";
import { refusalOf } from "./hostFsWhy.mjs";

const checkReadOnly = async (entry) => (await stat(path.dirname(entry), path.basename(entry))).readOnly;

// Caveat: pending changes count too, so a slow disk can temporarily hold all twenty slots.
function lockBudget(now) {
  const sessions = new WeakMap();
  return (session) => {
    const slots = sessions.get(session) ?? new Set();
    sessions.set(session, slots);
    const at = now();
    for (const slot of slots) if (at - slot.time >= 60_000) slots.delete(slot);
    if (slots.size >= 20) throw new GateRefusal(429);
    const slot = { time: Infinity };
    slots.add(slot);
    return (changed) => {
      if (changed) slot.time = now();
      else slots.delete(slot);
    };
  };
}

// The folder as served now. Only a change needs its edits on: the button still shows in a folder
// whose edits are off, and its press answers ReadOnly so the page asks "Allow edits…" first (L3).
async function servedReal(roots, root) {
  const served = await roots.access(root);
  if (!served) throw fsFail("PermissionDenied");
  return served.real;
}

function createInspection({ roots, editable, spaces, platform, uid, isReadOnly, locks }) {
  return async function inspect({ root, rel }, lift, before, needEdits = true) {
    const real = needEdits ? await editable(root) : await servedReal(roots, root);
    if (touchesGit(rel)) throw fsFail("ReadOnly");
    const entry = await resolveEntry(real, rel);
    const expect = await lstat(entry);
    if (before && (entry !== before.entry || ["dev", "ino", "mode"].some((key) => expect[key] !== before.expect[key]))) {
      throw fsFail("Conflict");
    }
    if (touchesGit(path.relative(real, entry))) throw fsFail("ReadOnly");
    if (!expect.isFile()) throw fsFail("ReadOnly");
    const landing = await saveLanding(real, rel);
    if (entry !== landing || spaces.refusesSave(root, rel, landing)) throw fsFail("ReadOnly");
    const allowed = lift ? liftCause : lockable;
    const cause = await allowed({ platform, uid, entry, rel, expect, isReadOnly, locks });
    if (!cause) throw fsFail("PermissionDenied");
    return { entry, expect, landing, canonical: path.relative(real, entry), locked: cause === "locked" };
  };
}

function createApproval({ roots, inOneBox, sensitiveRefusal, confirmWritable }) {
  return async function approval(session, { root, rel }, before, lift) {
    for (const name of new Set([rel, before.canonical])) {
      const refusal = await sensitiveRefusal(session, root, name);
      if (refusal) return { error: refusal };
    }
    if (!lift) return null;
    const folder = await roots.describe(root);
    if (!folder) return { error: "PermissionDenied" };
    const asked = await inOneBox(() => confirmWritable({ label: folder.label, name: before.canonical, ...(before.locked ? { locked: true } : {}) }));
    if (asked.refused) return { error: "Interrupted" };
    return asked.answer === true ? null : { ok: true, changed: false };
  };
}

function createQueue({ reserve, inspect, enqueue, inTurnFile, isReadOnly, locks }) {
  return async function queue(session, request, before, lift) {
    const finish = lift ? null : reserve(session);
    // Session timeouts can answer before the change finishes. Keep the reservation until it settles.
    const apply = async () => {
      let changed = false;
      try {
        const { entry, expect, locked } = await inspect(request, lift, before);
        const result = await changeOwnerWrite(entry, { lift, expect, locked, locks, verify: () => isReadOnly(entry, false) });
        changed = true;
        return result;
      } finally {
        finish?.(changed);
      }
    };
    try {
      return await enqueue(session, () => inTurnFile(before.landing, apply));
    } catch (error) {
      finish?.(false);
      throw error;
    }
  };
}

export function createModeOps(deps) {
  const { platform = process.platform, uid = process.getuid?.(), now = Date.now, isReadOnly = checkReadOnly, locks = finderLocks } = deps;
  const inspect = createInspection({ ...deps, platform, uid, isReadOnly, locks });
  const approval = createApproval(deps);
  const queue = createQueue({ ...deps, reserve: lockBudget(now), inspect, isReadOnly, locks });

  async function unlockable(session, request) {
    if (session.scope !== null) return { error: "Unsupported" };
    try {
      if (supported(platform, uid)) {
        await inspect(request, true, null, false);
        return { ok: true, unlockable: true };
      }
    } catch {
      // The page cannot distinguish a missing file from any other ineligible file.
    }
    return { ok: true, unlockable: false };
  }

  async function change(session, request, lift) {
    if (session.scope !== null || !supported(platform, uid)) return { error: "Unsupported" };
    try {
      const before = await inspect(request, lift);
      const refused = await approval(session, request, before, lift);
      if (refused) return refused;
      return await queue(session, request, before, lift);
    } catch (error) {
      if (error instanceof GateRefusal) throw error;
      return refusalOf(error);
    }
  }

  return {
    unlockable,
    makeFileWritable: (session, request) => change(session, request, true),
    makeFileReadOnly: (session, request) => change(session, request, false),
    ...createChainOps({ ...deps, platform, uid, served: (root) => servedReal(deps.roots, root) }),
  };
}
