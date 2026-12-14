// A machine folder's delete as a files session serves it (groot ruling machines-writes MW6, MW15,
// MW18; WRITES-CONTRACT delete). Planned and walked over link runs before main's own box, so a
// refusal (git, too-large, a shared folder) costs no box; the box counts what the walk found; the
// delete then runs over as many link runs as it needs, each under the link's 10 s op deadline.
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { GateRefusal } from "./hostFsLimits.mjs";
import { createDeletion, planDelete, walkOfDelete } from "./remoteDelete.mjs";

/** deps: granted(record), committed(session, record, work), machineOf(record), inOneBox, confirmDelete(box). */
export function createDeleteEdits({ granted, committed, machineOf, inOneBox, confirmDelete }) {
  const machineAt = (record, client, uid) => ({ client, root: record.path, uid });

  // Runs `step(client, uid)` until it resolves true; the first refusal is the answer.
  async function repeated(session, record, step) {
    for (;;) {
      const answer = await committed(session, record, async (client, uid) => ({ done: await step(client, uid) }));
      if (answer.error || answer.done) return answer;
    }
  }

  // The plan and the walk hold server paths; they stay in main and only counts reach the box (MS23).
  async function walked(session, record, request) {
    const answer = await committed(session, record, async (client, uid) => ({
      plan: await planDelete(machineAt(record, client, uid), request),
    }));
    if (answer.error) return answer;
    const walk = walkOfDelete(answer.plan);
    const stopped = await repeated(session, record, (client) => walk.step(client));
    return stopped.error ? stopped : { plan: answer.plan, walk };
  }

  function boxOf(record, request, { plan, walk }) {
    const { files, folders, skipped } = walk.counts;
    return { label: record.label, machine: machineOf(record), name: request.rel, folder: plan.node.kind === "dir", files, folders, skipped };
  }

  // A stop after the first change says how far it went (removed/total, an addition to the contract).
  async function deleted(session, record, { plan, walk }) {
    const deletion = createDeletion(plan, walk);
    const answer = await repeated(session, record, (client, uid) => deletion.step(machineAt(record, client, uid)));
    if (!answer.error) return { ok: true, deleted: true };
    deletion.stop();
    return { ...answer, removed: deletion.removed, total: deletion.total };
  }

  async function remove(session, record, request) {
    try {
      if (!granted(record)) return { error: "ReadOnly" };
      const found = await walked(session, record, request);
      if (found.error) return found;
      const asked = await inOneBox(() => confirmDelete(boxOf(record, request, found)));
      if (asked.refused) return { error: "Interrupted" };
      if (asked.answer !== true) return { ok: true, deleted: false };
      return await deleted(session, record, found);
    } catch (error) {
      if (error instanceof GateRefusal) throw error;
      return { error: fsFail(error).wireCode };
    }
  }

  return { delete: remove };
}
