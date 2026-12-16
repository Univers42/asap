// A machine's folders behind the files frame's fs API (ruling machines-ssh MS18-MS24, MS26). A root
// id names exactly one kind: an id in the machine-roots store is served here and never reaches the
// local roots, and a local id never reaches a link (MS19). A machine root takes edits once shown,
// unless its server cannot be written safely (then it is shown read-only with that why) or its owner
// made it read-only (machines-writes MW35-MW39, remoteEdits); every op on one checks the link first
// and refuses without dialling when it is not up (MS20).
import * as remoteFsOps from "./remoteFsOps.mjs";
import { createPollHub } from "./remotePollHub.mjs";
import { createMachineEdits } from "./remoteEdits.mjs";
import { createMachineEnds } from "./remoteTransferEnd.mjs";
import { isLabel } from "./machineRoots.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { ACTION_OPS, copyRelative } from "./hostFsActions.mjs";
import { refusalOf, refusedFor } from "./hostFsWhy.mjs";
import { createMachineOpen } from "./machineOpen.mjs";
import { createMachineAssets } from "./machineAssets.mjs";
import { createPreviewLanes } from "./previewLane.mjs";
import { chunksOf } from "./hostFsDownload.mjs";
import { touchesPrivate } from "./hostFsOpen.mjs";
import { GIT_OPS } from "./hostFsGit.mjs";
import { TASK_OPS } from "./hostFsTasks.mjs";
import { SERVE_OPS } from "./hostFsServe.mjs";
import { posix } from "node:path";

const SERVED = new Set(["list", "stat", "read", "watch"]);
// Copy, cut and paste reach a machine root through the window's transfers (MW21-MW32), not here.
const TRANSFERS = new Set(["clip", "paste", "duplicate", "dragBegin", "dropTransfer"]);
const EDITS = new Set(["allowEdits", "makePrivate", "makeReadOnly", "unlockable", "makeFileWritable", "write", "mkdir", "rename", "move", "delete"]);
// The mode ops a machine root answers itself (rulings R261, R265); the rest stay with this computer's own (P4, FC17).
const MACHINE_MODE_OPS = new Set(["unlockable", "makeFileWritable", "makePrivate"]);
// "connecting" goes on to run(), whose client() waits up to 5 s for the sweep; any other state is
// refused here, so a key-changed, offline or forgotten machine is never dialled by a file op.
const USABLE = new Set(["ready", "connecting"]);
// A machine op runs inside its link's own limiter, never main's local one (MS9).
const direct = (work) => Promise.resolve().then(work);

export function createMachineFs({ registry, systems, store, ops = remoteFsOps, hub = createPollHub(), confirmShow, confirmEdits, confirmPrivate, tellCannotRepair, confirmSensitive, confirmDelete, confirmWritable }) {
  // Caveat: a root's MS21 check is cached per link client, so a root replaced by a link while the
  // same connection stays up is still served until the next reconnect or hello; target() refuses
  // anything that resolves outside the stored path on every op, so only a swap to inside is missed.
  const checks = new Map();

  function checksOf(machine, client) {
    let known = checks.get(machine);
    if (!known || known.client !== client) {
      known = { client, ok: new Set(), failed: new Set() };
      checks.set(machine, known);
    }
    return known;
  }

  async function holds(record, client) {
    const known = checksOf(record.machine, client);
    if (known.ok.has(record.id)) return;
    if (!(await ops.rootHolds(client, record.path))) {
      known.failed.add(record.id);
      throw fsFail("PermissionDenied");
    }
    known.failed.delete(record.id);
    known.ok.add(record.id);
  }

  const isUp = (machine) => USABLE.has(registry.existing(machine)?.state().state);

  function usable(machine) {
    const link = registry.existing(machine);
    if (!link || !USABLE.has(link.state().state)) throw fsFail("Interrupted");
    return link;
  }

  async function gate(machine, task, record = null) {
    return usable(machine).run(async (client) => {
      if (record) await holds(record, client);
      return task(client);
    });
  }

  // ADR 0113 BF13 BF34: a preview read runs outside the session queue, whose 10 s answer deadline
  // would cut the 60 s ceiling (cap5); the machine's one preview lane (one limiter slot, so the
  // Explorer keeps the other) and the 48 MiB budget (cap3) bound it instead. `dead()` true skips a
  // read still waiting in the lane (its tab closed, BF40).
  const lanes = createPreviewLanes();
  const runLong = (record, task, dead) => lanes.inLane(record.machine, () => usable(record.machine).runLong(async (client, pace) => {
    await pace.step(holds(record, client));
    return task(client, pace);
  }), { dead });
  const sourceFor = createMachineAssets({ run: runLong, target: ops.target, isLaneFull: lanes.isLaneFull });
  const openMachine = createMachineOpen({ run: runLong, isLaneFull: lanes.isLaneFull, sourceFor });

  const isMissing = (machine, id) => !isUp(machine) || Boolean(checks.get(machine)?.failed.has(id));

  // ADR 0113 BF45: each 1 MiB chunk is its own long read, so every READ keeps the 10 s step and the
  // copy as a whole has no ceiling; the root check (MS21) runs again on each chunk's client.
  // Caveat: the stat and the reads are separate requests, so a file replaced under the same name
  // mid-copy is saved as a splice of both; the target dialog only ever names the owner's choice.
  async function sourceOf(record, rel) {
    if (touchesPrivate(rel)) throw refusedFor("private");
    const real = await runLong(record, async (client, { step }) => {
      const resolved = await step(ops.target(client, record.path, rel));
      if (touchesPrivate(posix.relative(record.path, resolved))) throw refusedFor("private");
      const { kind } = await step(client.stat(resolved));
      if (kind === "dir") throw fsFail("IsADirectory");
      if (kind !== "file") throw fsFail("Unsupported");
      return resolved;
    });
    const chunks = (signal) => chunksOf((offset, length) => runLong(record, (client, { step }) => client.read(real, offset, length, {
      step, before: () => { if (signal.aborted) throw fsFail("Interrupted"); },
    }), () => signal.aborted));
    return { name: posix.basename(rel), chunks };
  }

  return function machinesFor({ inOneBox, broadcast, enqueue, copyText = null, previewBuffer = null, previewSource = null, previewSaved = null, download = null }) {
    // A dropped machine root's id answers NotFound and never falls through to this computer's
    // folders (F12). Caveat: kept in memory for this run only, so after a relaunch the id is just
    // unknown again; a local root later drawn with the same id (chance 2^-64) would answer NotFound.
    const goneRoots = new Set();
    const edits = createMachineEdits({ store, systems, gate, direct, inOneBox, confirmEdits, confirmPrivate, tellCannotRepair, confirmSensitive, confirmDelete, confirmWritable, broadcast, enqueue, onSaved: previewSaved });

    registry.onForget(async (machine) => {
      for (const record of store.removeAllOf(machine)) goneRoots.add(record.id);
      hub.dropWhere((watch) => watch.machine === machine);
      checks.delete(machine);
      edits.forget(machine);
      broadcast({ op: "roots" });
    });

    // `held` is the server's refusal (MW37): the folder is still shown, read-only with its why.
    async function show(session, { path, label }, held) {
      if (!isLabel(label)) return { error: "PermissionDenied" };
      const machine = systems.find(session.scope)?.label ?? "";
      const readOnly = held ? { readOnly: true } : {};
      try {
        const asked = await inOneBox(async () => ((await confirmShow({ label, machine, ...readOnly }))
          ? store.add({ machine: session.scope, path, label, ...readOnly, ...(held && { why: held.why }) })
          : null));
        if (asked.refused) return { error: "Interrupted" };
        if (asked.answer) broadcast({ op: "roots" });
        return { ok: true, root: asked.answer };
      } catch (error) {
        return { error: fsFail(error).wireCode };
      }
    }

    async function addRoot(session, { rel }) {
      const found = await enqueue(session, () => gate(session.scope, (client) => ops.addable(client, rel)), direct);
      if (found.error) return found;
      const held = await edits.grantRefusal(session, { machine: session.scope, path: found.path });
      if (held && typeof held.why !== "string") return held;
      return show(session, found, held);
    }

    function listed(machine, root) {
      const record = store.find(root.id);
      const why = record?.readOnly === true && record.why;
      return { ...root, missing: isMissing(machine, root.id), allowEdits: record !== null && record.readOnly !== true, ...(why && { why }) };
    }

    function scoped(session, request) {
      const machine = session.scope;
      if (request.op === "roots") {
        return { ok: true, roots: store.list(machine).map((root) => listed(machine, root)) };
      }
      if (request.op === "pick") return enqueue(session, () => gate(machine, (client) => ops.pick(client, request)), direct);
      if (request.op === "addRoot") return addRoot(session, request);
      if (request.op === "chooseRoot") return { error: "Unsupported" };
      return null;
    }

    async function watch(session, record, rel) {
      return gate(record.machine, async (client) => {
        const dir = await ops.watchDir(client, record.path, { rel });
        const first = await client.list(dir);
        const relist = () => gate(record.machine, async (again) => {
          if ((await ops.target(again, record.path, rel)) !== dir) throw fsFail("PermissionDenied");
          return again.list(dir);
        }, record);
        const id = session.remote.add({ machine: record.machine, root: record.id, relist, first });
        if (id === null) throw fsFail("NoSpace");
        return { watch: id };
      }, record);
    }

    async function stat(record, request) {
      if (edits.granted(record)) {
        let prepared = false;
        try {
          return await edits.probed(record, (client, uid) => {
            prepared = true;
            return ops.stat(client, record.path, request, uid);
          });
        } catch (error) {
          if (prepared) throw error;
        }
      }
      // A failed trust probe must leave the file readable without granting edits.
      return edits.reading(record, (client) => ops.stat(client, record.path, request, null));
    }

    function served(session, record, request) {
      const { op, rel } = request;
      if (op === "stat") return enqueue(session, () => stat(record, request), direct);
      if (op === "watch") return enqueue(session, () => watch(session, record, rel), direct);
      return enqueue(session, () => gate(record.machine, (client) => ops[op](client, record.path, request), record), direct);
    }

    function onRoot(session, record, request) {
      if (SERVED.has(request.op)) return served(session, record, request);
      if (EDITS.has(request.op)) return edits[request.op](session, record, request);
      if (TRANSFERS.has(request.op)) return null;
      if (request.op === "removeRoot") {
        store.remove(record.id);
        goneRoots.add(record.id);
        hub.dropWhere((held) => held.root === record.id);
        broadcast({ op: "roots" });
        return { ok: true };
      }
      if (request.op === "pageOf") return { error: "NotFound" };
      // ADR 0109 WB8: no machine path reaches a local clipboard, file manager or shell.
      if (request.op === "copyPath" && request.relative === true) return enqueue(session, async () => copyRelative(copyText, request.rel), direct);
      if (request.op === "open") {
        return openMachine({ record, rel: request.rel, target: ops.target, reserve: previewBuffer, mintSource: previewSource })
          .then((answer) => ({ ok: true, ...answer }), refusalOf);
      }
      if (request.op === "downloadCopy") {
        if (typeof download !== "function") return { error: "Unsupported" };
        return sourceOf(record, request.rel).then((source) => download(session, source), refusalOf);
      }
      if (request.op === "preview") return refusalOf(refusedFor("machine-root"));
      if (ACTION_OPS.has(request.op) || GIT_OPS.has(request.op) || TASK_OPS.has(request.op) || SERVE_OPS.has(request.op)) return refusalOf(refusedFor("machine"));
      return { error: "ReadOnly" };
    }

    /** The answer for a machine-kind request, or null for the local path to serve it. */
    async function route(session, request) {
      if (session.scope !== null) {
        const answer = scoped(session, request);
        if (answer) return answer;
      }
      if (request.op === "unwatch" && session.remote?.has(request.watch)) {
        session.remote.remove(request.watch);
        return { ok: true };
      }
      if (typeof request.root !== "string") return null;
      if (goneRoots.has(request.root)) return { error: "NotFound" };
      const record = store.find(request.root);
      return record ? onRoot(session, record, request) : null;
    }

    return {
      /** Whether a mode op names a machine root, which answers it here instead of this computer's mode ops. */
      ownsModeOp: (request) => MACHINE_MODE_OPS.has(request.op) && typeof request.root === "string" && Boolean(store.find(request.root)),
      /** Whether `machine` is a stored ssh system; a hello re-checks its roots on the next op. */
      scope(machine) {
        checks.delete(machine);
        edits.forget(machine);
        return Boolean(registry.link(machine));
      },
      open(session, push) { session.remote = hub.forSocket(push); },
      close(session) { session.remote?.closeAll(); },
      route,
      /** The machine a root id belongs to, or null for any other id (MW71's scope check). */
      machineOf: (rootId) => store.find(rootId)?.machine ?? null,
      ends: createMachineEnds({ store, edits }),
    };
  };
}
