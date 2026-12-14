// A machine folder's rename and move as a files session serves them (groot ruling machines-writes
// MW6, MW10, MW17, MW18; WRITES-CONTRACT rename, move). Planned in one link run so a refusal costs
// no box, asked about once in main's own box when either end is sensitive, a folder walked over as
// many runs as it needs (each under the link's 10 s op deadline), then planned again and committed
// in a last run: an entry that changed while the box was open answers Conflict.
import { posix } from "node:path";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { GateRefusal } from "./hostFsLimits.mjs";
import { commitPlan, planMove, planRename, walkOf } from "./remoteMoves.mjs";

const PLANS = { rename: planRename, move: planMove };

function boxOf(request, plan) {
  const words = request.op === "move" ? { into: request.toDir } : { newName: posix.basename(request.to) };
  return { name: request.rel, checks: [request.rel, plan.rel], folder: plan.kind === "dir", ...words };
}

/** deps: granted(record), committed(session, record, work), sensitiveRefusal(session, record, box). */
export function createEntryEdits({ granted, committed, sensitiveRefusal }) {
  const machineOf = (record, client, uid) => ({ client, root: record.path, uid });

  // The plan holds server paths; it stays in main and only `rel` is ever answered (MS23).
  async function planned(session, record, request) {
    const answer = await committed(session, record, async (client, uid) => ({
      plan: await PLANS[request.op](machineOf(record, client, uid), request),
    }));
    return answer.error ? answer : answer.plan;
  }

  // Caveat: an entry added below the folder between its last walk step and the RENAME moves with
  // it unseen; the walk is the ruling's bound on what main looks at, not a lock on the server.
  async function walked(session, record, plan) {
    const walk = walkOf(plan);
    let done = walk === null;
    while (!done) {
      const answer = await committed(session, record, async (client) => ({ done: await walk.step(client) }));
      if (answer.error) return answer;
      done = answer.done;
    }
    return null;
  }

  async function moved(session, record, request) {
    try {
      if (!granted(record)) return { error: "ReadOnly" };
      const plan = await planned(session, record, request);
      if (plan.error) return plan;
      const refusal = await sensitiveRefusal(session, record, boxOf(request, plan));
      if (refusal) return { error: refusal };
      const stopped = await walked(session, record, plan);
      if (stopped) return stopped;
      return await committed(session, record, async (client, uid) => {
        const machine = machineOf(record, client, uid);
        return commitPlan(machine, plan, await PLANS[request.op](machine, request));
      });
    } catch (error) {
      if (error instanceof GateRefusal) throw error;
      return { error: fsFail(error).wireCode };
    }
  }

  return { rename: moved, move: moved };
}
