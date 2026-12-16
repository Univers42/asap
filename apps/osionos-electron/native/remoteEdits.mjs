// The edits a files session serves on a machine folder (groot ruling machines-writes MW5, MW6, MW13,
// MW17, MW18, MW35-MW39), the machine twin of hostFsEdits: a folder takes edits unless its record is
// read-only; Make read-only needs no box, and only the owner's yes in main's own box turns edits back
// on. No box is shown for a folder the link's server cannot write safely, and a save or new folder
// reads the grant again at commit.
import { posix } from "node:path";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { GateRefusal } from "./hostFsLimits.mjs";
import { createKeyedQueue, saveMode, sensitivePattern } from "./hostFsWrites.mjs";
import { createDeleteEdits } from "./remoteDeleteEdits.mjs";
import { createEntryEdits } from "./remoteEntryEdits.mjs";
import { createWritableEdits } from "./remoteMakeWritable.mjs";
import { cannotRepair, finishPrivate, preparePrivate, privateBox } from "./remotePrivate.mjs";
import { makeFolder, saveFile } from "./remoteSave.mjs";
import { chainRefusal, learnUid, readPrivateGroup, trustedClient, refused, renameRefusesTaken } from "./remoteTrust.mjs";

// The sessions' run() keeps only a rejection's wire code, so a refusal that names a `why` travels
// as a value and is unwrapped once the queue answers.
async function outcome(work) {
  try {
    return await work();
  } catch (error) {
    if (typeof error?.why === "string") return { refusal: { error: error.wireCode, why: error.why } };
    throw error;
  }
}
const unwrapped = (answer) => answer.refusal ?? answer;

async function identify(client, path) {
  const identity = {};
  identity.uid = await learnUid(client, path, identity);
  if (identity.uid === null) throw refused("ReadOnly", "server-read-only");
  const group = await readPrivateGroup(client, identity);
  return { uid: identity.uid, group };
}

// What one link client has proven about its server (MW5, MW6, MW13, and ruling A's private group).
// Caveat: kept per link client, so "at each ready link" is checked on the first edit op of a new
// connection, not when it comes up; a server whose behaviour changes while one connection stays up
// is caught only by the per-write chain check in remoteSave and the next reconnect. Group membership
// changed during a link is seen only after a fresh grant (Allow edits) or a new client.
function createLinkTrust() {
  const links = new Map();

  function knownOf(machine, client, fresh) {
    let known = links.get(machine);
    if (fresh || !known || known.client !== client) {
      const tested = known?.client === client ? known.tested : new Map();
      known = { client, group: null, uid: null, chained: new Set(), tested };
      links.set(machine, known);
    }
    return known;
  }

  // `fresh` (Allow edits) checks again whatever this link already proved for the folder.
  async function prepared(record, client, { fresh = false, repair = false } = {}) {
    const known = knownOf(record.machine, client, fresh);
    // Caveat: the uid's temp is made in the folder before its chain is checked, since the chain
    // check needs the uid; the temp is ours, EXCL, and removed at once (MW5).
    if (known.uid === null) {
      known.pending ??= identify(client, record.path);
      try {
        Object.assign(known, await known.pending);
      } finally {
        known.pending = null;
      }
    }
    const identity = { uid: known.uid, group: known.group };
    if (!known.chained.has(record.id)) {
      const chain = await chainRefusal(client, { ...identity, dir: record.path });
      // A shared root can itself need repair. Never cache it as safe or probe RENAME there.
      if (chain && repair) return identity;
      if (chain) throw refused(chain.error, chain.why);
      known.chained.add(record.id);
    }
    if (fresh || !known.tested.has(record.id)) known.tested.set(record.id, await renameRefusesTaken(client, record.path));
    if (!known.tested.get(record.id)) throw refused("ReadOnly", "unsafe-rename");
    return identity;
  }

  return { prepared, forget: (machine) => links.delete(machine) };
}

/** deps: store, systems, gate, direct, inOneBox, confirmEdits, confirmSensitive, confirmDelete, broadcast, enqueue. */
export function createMachineEdits(deps) {
  const { store, systems, gate, direct, inOneBox, broadcast, enqueue } = deps;
  const trust = createLinkTrust();
  const inTurn = createKeyedQueue();
  // A session deadline can answer before its gate settles. Keep the actual SFTP work
  // serialized even when the next turn starts after such an interruption.
  const active = createKeyedQueue();
  const editGate = (record, work) => active(record.machine, () => gate(record.machine, work, record));
  const oneSavePerFile = createKeyedQueue();
  const machineOf = (record) => systems.find(record.machine)?.label ?? "";
  const granted = (record) => {
    const current = store.find(record.id);
    return Boolean(current) && current.readOnly !== true;
  };

  // Runs `work(client, uid)` inside the folder's link once the link is proven and the grant read
  // again (LF34); resolves the wire answer, a named refusal unwrapped.
  function committed(session, record, work) {
    return inTurn(record.machine, () => commit(session, record, work));
  }

  async function stage(session, record, work) {
    const answer = await enqueue(session, () => editGate(record, (client) => outcome(() => {
      if (!granted(record)) throw fsFail("ReadOnly");
      return work(client);
    })), direct);
    return unwrapped(answer);
  }

  function commit(session, record, work) {
    return stage(session, record, async (client) => {
      const { uid, group } = await trust.prepared(record, client);
      return work(trustedClient(client, group), uid);
    });
  }

  async function tell(machine, { path, repair }) {
    const asked = await inOneBox(() => deps.tellCannotRepair({ machine, path, repair }));
    return asked.refused ? { error: "Interrupted" } : cannotRepair(repair);
  }

  // Keep the machine's turn across the box, but no link slot or session deadline while the owner decides.
  async function repairPath(session, record, rel) {
    const machine = machineOf(record);
    const plan = await stage(session, record, async (client) => {
      const identity = await trust.prepared(record, client, { fresh: true, repair: true });
      return preparePrivate(client, record, rel, identity);
    });
    if (plan.error) return plan;
    if (!granted(record)) return { error: "ReadOnly" };
    if (plan.repair) return tell(machine, plan);
    if (!plan.folders.length) return { ok: true, private: true, changed: 0, of: 0 };
    const asked = await inOneBox(() => deps.confirmPrivate(privateBox(record, machine, plan)));
    if (asked.refused) return { error: "Interrupted" };
    if (asked.answer !== true) return { ok: true, private: false };
    const done = await stage(session, record, async (client) => {
      const result = await finishPrivate(client, plan);
      return result.error ? { refusal: result } : result;
    });
    if (done.repair) return tell(machine, done);
    return done;
  }

  async function makePrivate(session, record, { rel }) {
    if (!granted(record)) return { error: "ReadOnly" };
    try {
      return await inTurn(record.machine, () => repairPath(session, record, rel));
    } catch (error) {
      if (error instanceof GateRefusal) throw error;
      return { error: fsFail(error).wireCode };
    }
  }

  async function allowEdits(session, record) {
    try {
      if (granted(record)) return { ok: true, allowEdits: true };
      const checked = unwrapped(await enqueue(session, () => gate(record.machine, (client) => outcome(async () => {
        await trust.prepared(record, client, { fresh: true });
        return {};
      }), record), direct));
      if (checked.error) return checked;
      const asked = await inOneBox(() => deps.confirmEdits({ label: record.label, machine: machineOf(record) }));
      if (asked.refused) return { error: "Interrupted" };
      if (asked.answer !== true) return { ok: true, allowEdits: false };
      if (!(await store.setAllowEdits(record.id, true))) return { error: "NotFound" };
      broadcast({ op: "roots" });
      return { ok: true, allowEdits: true };
    } catch (error) {
      if (error instanceof GateRefusal) throw error;
      return { error: fsFail(error).wireCode };
    }
  }

  // MW37: what a folder about to be shown would be refused at its first save, checked fresh; null
  // when the server writes it safely. No record exists yet, so the gate holds no folder.
  async function grantRefusal(session, { machine, path }) {
    const answer = unwrapped(await enqueue(session, () => gate(machine, (client) => outcome(async () => {
      await trust.prepared({ id: null, machine, path }, client, { fresh: true });
      return {};
    })), direct));
    return answer.error ? answer : null;
  }

  // MW38: no box; a save staged before it reads the grant again at commit and is refused.
  async function makeReadOnly(session, record) {
    return enqueue(session, async () => {
      if (!(await store.setAllowEdits(record.id, false))) throw fsFail("NotFound");
      broadcast({ op: "roots" });
      return { allowEdits: false };
    }, direct);
  }

  // Once per session for each (folder, pattern), as on this computer (LF37, MW17); a new folder is
  // checked as the file it will hold. `checks` are every rel the op touches (both ends of a move);
  // the first sensitive one asks, in one box worded from `box`.
  async function sensitiveRefusal(session, record, { name, checks = [name], folder = false, ...words }) {
    const pattern = checks.map((rel) => sensitivePattern(folder ? `${rel}/x` : rel)).find((found) => found !== null) ?? null;
    const key = `${record.id}:${pattern}`;
    if (pattern === null || session.confirmed.has(key)) return null;
    const box = { label: record.label, machine: machineOf(record), name, ...(folder && { folder }), ...words };
    const asked = await inOneBox(() => deps.confirmSensitive(box));
    if (asked.refused) return "Interrupted";
    if (asked.answer !== true) return "PermissionDenied";
    session.confirmed.add(key);
    return null;
  }

  // Caveat: a save past the op deadline is answered Interrupted yet may still land, as on this
  // computer; the page then finds the file differs from what it loaded and asks the person.
  async function write(session, record, request) {
    try {
      if (!granted(record)) return { error: "ReadOnly" };
      if (!saveMode(request)) return { error: "Unsupported" };
      const refusal = await sensitiveRefusal(session, record, { name: request.rel });
      if (refusal) return { error: refusal };
      const step = session.saves.take(request);
      if (!step.commit) return { ok: true, received: step.received };
      const { commit } = step;
      const answer = await oneSavePerFile(`${record.id}\0${commit.rel}`, () => committed(session, record, async (client, uid) => ({
        saved: await saveFile({ client, root: record.path, uid }, commit),
      })));
      // asap #242: the app's own landed save is what a machine page's live preview reloads on.
      if (answer?.saved !== undefined) deps.onSaved?.({ machine: record.machine, path: posix.join(record.path, commit.rel) });
      return answer;
    } catch (error) {
      session.saves.drop();
      if (error instanceof GateRefusal) throw error;
      return { error: fsFail(error).wireCode };
    }
  }

  async function mkdir(session, record, { rel }) {
    try {
      if (!granted(record)) return { error: "ReadOnly" };
      const refusal = await sensitiveRefusal(session, record, { name: rel, folder: true });
      if (refusal) return { error: refusal };
      return await committed(session, record, async (client, uid) => {
        await makeFolder({ client, root: record.path, uid }, { rel });
        return {};
      });
    } catch (error) {
      if (error instanceof GateRefusal) throw error;
      return { error: fsFail(error).wireCode };
    }
  }

  // A transfer's machine end (transferAcross): `linked` runs `work(client, uid)` as an edit does,
  // `reading` runs `work(client)` on a folder that may be read-only.
  const linked = (record, work) => inTurn(record.machine, () => editGate(record, async (client) => {
    if (!granted(record)) throw fsFail("ReadOnly");
    const { uid, group } = await trust.prepared(record, client);
    return work(trustedClient(client, group), uid);
  }));
  // A stat of a granted root: proven like `linked`, but outside the machine's turn, so a repair's open
  // box never holds the tree's stats (each would time out on its session slot).
  const probed = (record, work) => editGate(record, async (client) => {
    if (!granted(record)) throw fsFail("ReadOnly");
    const { uid, group } = await trust.prepared(record, client);
    return work(trustedClient(client, group), uid);
  });
  const reading = (record, work) => gate(record.machine, work, record);

  const entries = createEntryEdits({ granted, committed, sensitiveRefusal });
  const deletes = createDeleteEdits({ granted, committed, machineOf, inOneBox, confirmDelete: deps.confirmDelete });
  const writables = createWritableEdits({ granted, commit, inTurn, inOneBox, machineOf, confirmWritable: deps.confirmWritable ?? (async () => false) });
  return {
    allowEdits, makePrivate, makeReadOnly, grantRefusal, write, mkdir, ...entries, ...deletes, ...writables, forget: trust.forget,
    linked, probed, reading, granted, machineOf, sensitiveRefusal,
  };
}
