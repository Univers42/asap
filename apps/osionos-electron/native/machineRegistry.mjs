// The files edition's machines (DESIGN §4.4, ruling machines-ssh MS13, MS17, MS35, MS49): one link
// per stored ssh system, made only by the add, a frame's hello, an op or connect. Reading state never
// makes one: a machine nobody opened reads idle and dials nothing. It is the only
// owner of a link's files on disk, and the only place a machine is forgotten.
import { rmSync } from "node:fs";
import grammar from "../desktop-ssh-grammar.js";
import { createMachineLink, refusedRecord } from "./machineLink.mjs";
import { pidFile, reapOrphans } from "./machinePids.mjs";
import { knownHostsPath } from "./sshArgv.mjs";

// The error names the file kind, never its path (MS16).
function removed(file) {
  try {
    rmSync(file, { force: true });
    return true;
  } catch (error) {
    console.error("[machines] a machine file could not be removed:", error?.code);
    return false;
  }
}

const routeNames = (record, state) => (state === "unsupported" ? [] : record.ssh.routes.map((route) => route.name));

/**
 * systems: the store (find). linkOptions go to every createMachineLink. Resolves once the last
 * launch's orphans are reaped (MS10): a link made before that could have its own child killed.
 */
export async function createMachineRegistry({ systems, dataDir, createLink = createMachineLink, linkOptions = {}, reap = reapOrphans }) {
  await reap(dataDir);
  const links = new Map();
  const forgetListeners = new Set();
  const forgetting = new Set();
  let closed = false;
  const machineRecord = (id) => {
    const record = systems.find(id);
    return record?.kind === "ssh" ? record : null;
  };

  // Every listener runs even after one throws; false when any did.
  const toldEveryListener = async (id) => {
    let told = true;
    for (const listener of forgetListeners) {
      try { await listener(id); } catch (error) { told = false; console.error("[machines] a forget listener failed:", error?.message); }
    }
    return told;
  };

  const registry = {
    /** The machine's link, or null when `id` is no stored ssh system. */
    link(id) {
      if (links.has(id)) return links.get(id).link;
      const machine = closed || forgetting.has(id) ? null : machineRecord(id);
      if (!machine) return null;
      const link = createLink({ ...linkOptions, machine, dataDir });
      links.set(id, { link, machine });
      return link;
    },

    /** The link made before, or null; never makes one (MS20: a file op on a forgotten machine dials nothing). */
    existing: (id) => links.get(id)?.link ?? null,

    /** {state, route, routes, notes?} with route names only (MS35), or null; never makes a link (MS49). */
    face(id) {
      const entry = links.get(id);
      if (!entry) {
        const machine = machineRecord(id);
        if (!machine) return null;
        const state = refusedRecord(machine, dataDir) ? "unsupported" : "idle";
        return { state, route: null, routes: routeNames(machine, state) };
      }
      const { state, route, notes } = entry.link.state();
      return { state, route, routes: routeNames(entry.machine, state), ...(notes ? { notes } : {}) };
    },

    /** Asks the link to retry now (it rate-limits itself, MS16); {state, route} or null. */
    connect(id) {
      const link = registry.link(id);
      if (!link) return null;
      link.connect();
      const { state, route } = link.state();
      return { state, route };
    },

    /**
     * Stops the link, deletes its known_hosts and pid file, awaits each listener, then
     * `removeRecord()`. A step that fails is logged and the rest of its kind still run, but the
     * record is kept and forget rejects with 500: the record never goes while its files stay, and
     * a retry redoes every step (F4). No link is made for `id` meanwhile.
     */
    async forget(id, removeRecord = () => {}) {
      if (!grammar.validId(id)) return;
      forgetting.add(id);
      try {
        const entry = links.get(id);
        links.delete(id);
        await entry?.link.stop();
        const kept = [knownHostsPath(dataDir, id), pidFile(dataDir, id)].filter((file) => !removed(file));
        if (kept.length || !(await toldEveryListener(id))) throw Object.assign(new Error("ASAP could not remove this machine's files, so it is still listed; try again."), { status: 500, error: "machine_not_forgotten" });
        removeRecord();
      } finally {
        forgetting.delete(id);
      }
    },

    /** `listener(id)` after forget(id) removed the machine's files; returns the unsubscribe. */
    onForget(listener) {
      forgetListeners.add(listener);
      return () => forgetListeners.delete(listener);
    },

    /** Stops every link (each bounded by its own stop budget, MS40); no link is made after. */
    async stopAll() {
      closed = true;
      await Promise.all([...links.values()].map(({ link }) => link.stop()));
    },

    /**
     * After a resume (MS13, MS33): every link pings. A ready one proves its session; an offline or
     * key-changed one sweeps again; needs-key and no-sftp stay put (MS38). The link decides.
     */
    async resumeAll() {
      await Promise.all([...links.values()].map(({ link }) => link.ping()));
    },
  };
  return registry;
}
