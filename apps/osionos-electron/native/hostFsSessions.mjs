// The sessions behind app://files/api/fs (groot ADR 0098, ADR 0099). A session belongs
// to the frame that opened it (LF4), and main serves a bounded number of files frames of its own
// window: the Explorer's tree and one per file pane (ruling 2026-12-13 disk file tabs). Roots
// reach the page by label only (LF25), the folder dialog is focus-bound and rate-capped across
// every frame (LF11), a removed root stops answering everywhere (LF17), every queue is capped
// (LF19, LF21). The ops themselves are the Connector's (fs-ops, fs-save), copied byte-identical
// (LF10). The writes served are a file save, a new folder and a move inside one root, into a folder
// whose owner allowed edits in main's own box, past the rules in hostFsWrites (LF32-LF37),
// hostFsFolders (LF49-LF52) and hostFsMoves (LF65-LF67); renames and deletes stay refused.
import { randomBytes } from "node:crypto";
import * as fsOps from "./.generated/hostfs/fs-ops.mjs";
import { createStagedSaves, save as fsSave } from "./.generated/hostfs/fs-save.mjs";
import { createWatchHub } from "./.generated/hostfs/fs-watch.mjs";
import { resolveTarget } from "./.generated/hostfs/fs-confine.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { createBoxLimiter } from "./hostFsBoxes.mjs";
import { createFolderOps } from "./hostFsFolders.mjs";
import { createWorkspaceOps } from "./hostFsWorkspaces.mjs";
import { createKeyedQueue, saveLanding, saveMode, sensitivePattern } from "./hostFsWrites.mjs";
import { SESSION_LIMITS, GateRefusal, createLimiter } from "./hostFsLimits.mjs";

export { SESSION_LIMITS, GateRefusal, createLimiter } from "./hostFsLimits.mjs";

// Ruled to ship only after LF38(d) is green and U4 is measured (amendment D). That gate is met for
// `move`, served on its own (LF65); `rename` stays refused so LF53 holds literally.
const REFUSED_WRITES = new Set(["rename", "delete"]);
// The Connector browses $HOME by relative path; the desktop asks the OS dialog instead (chooseRoot).
const CONNECTOR_ONLY = new Set(["pick", "addRoot"]);

export function createFsSessions({
  roots, chooseFolder, confirmEdits = async () => false, confirmSensitive = async () => false, isFocused, isLive,
  // The files edition's workspace registry and the owner's yes to a folder as workspace (ADR 0100).
  workspaces = null, confirmWorkspace = async () => false,
  ops = { ...fsOps, save: fsSave }, hub = createWatchHub(),
  newSecret = () => randomBytes(16).toString("hex"), now = Date.now, platform = process.platform,
  // Caveat: an op past this deadline is answered Interrupted, but the fs call cannot be cancelled;
  // it keeps its node-wide slot until the kernel answers, so a hung mount can hold both slots.
  opTimeoutMs = 10_000, nodeWide = 2, limits = SESSION_LIMITS,
}) {
  const sessions = new Map();
  const limiter = createLimiter(nodeWide);
  const oneSavePerFile = createKeyedQueue();
  const inOneBox = createBoxLimiter({ isFocused, now, limits });

  function close(session) {
    sessions.delete(session.id);
    session.saves.drop();
    session.watches.closeAll();
    session.watchRoots.clear();
    wake(session);
  }

  function wake(session) {
    const waiters = [...session.waiters];
    session.waiters.clear();
    for (const waiter of waiters) waiter();
  }

  function push(session, message) {
    session.seq += 1;
    if (session.events.length >= limits.maxEvents) session.events = [{ seq: session.seq, op: "overflow" }];
    else session.events.push({ seq: session.seq, ...message });
    wake(session);
  }

  const broadcast = (message) => { for (const session of sessions.values()) push(session, message); };
  const spaces = createWorkspaceOps({ roots, workspaces, confirmWorkspace, inOneBox, broadcast });
  const folders = createFolderOps({
    platform, ops, editable, sensitiveRefusal, enqueue,
    claimedDirs: () => roots.claimedDirs(), isWorkspaceRoot: (rootId) => Boolean(workspaces?.forRoot(rootId)),
  });

  function sweep() {
    const cutoff = now() - limits.idleMs;
    for (const session of [...sessions.values()]) {
      const idle = session.seen < cutoff && session.waiters.size === 0 && session.running === 0;
      if (idle || !isLive(session.frameKey)) close(session);
    }
  }

  function hello(frameKey) {
    sweep();
    const held = new Map();
    for (const session of sessions.values()) held.set(session.frameKey, (held.get(session.frameKey) ?? 0) + 1);
    if (!held.has(frameKey) && held.size >= limits.maxFrames) throw new GateRefusal(429);
    if ((held.get(frameKey) ?? 0) >= limits.perFrame || sessions.size >= limits.maxSessions) throw new GateRefusal(429);
    const session = {
      id: newSecret(), frameKey, seen: now(), running: 0, queue: [], events: [], seq: 0,
      waiters: new Set(), watchRoots: new Map(), saves: createStagedSaves(), confirmed: new Set(),
    };
    session.watches = hub.forSocket((message) => push(session, message));
    sessions.set(session.id, session);
    return session.id;
  }

  function sessionOf(id, frameKey) {
    const session = sessions.get(id);
    if (!session || session.frameKey !== frameKey) throw new GateRefusal(403);
    session.seen = now();
    return session;
  }

  async function rootOf(id) {
    const real = await roots.resolve(id);
    if (!real) throw fsFail("PermissionDenied");
    return real;
  }

  function endWatchesOf(rootId) {
    for (const session of sessions.values()) {
      for (const [watch, owner] of [...session.watchRoots]) {
        if (owner !== rootId) continue;
        session.watches.remove(watch);
        session.watchRoots.delete(watch);
      }
    }
  }

  const PERFORM = {
    roots: async () => ({ roots: spaces.markWorkspaces(await roots.list()) }),
    list: async (_s, { root, rel }) => ops.list(await rootOf(root), rel),
    stat: async (_s, { root, rel }) => ops.stat(await rootOf(root), rel),
    read: async (_s, { root, rel, offset, length }) => ops.read(await rootOf(root), rel, offset, length),
    watch: async (session, { root, rel }) => {
      const dir = await resolveTarget(await rootOf(root), rel);
      const watch = session.watches.add(dir);
      if (watch === null) throw fsFail("NoSpace");
      session.watchRoots.set(watch, root);
      return { watch };
    },
    unwatch: async (session, { watch }) => {
      session.watchRoots.delete(watch);
      if (!session.watches.remove(watch)) throw fsFail("NotFound");
      return {};
    },
    pageOf: async (_s, { root, rel }) => spaces.pageOf(root, rel),
    removeRoot: async (_s, { root }) => {
      spaces.detachRoot(root);
      await roots.remove(root);
      endWatchesOf(root);
      broadcast({ op: "roots" });
      return {};
    },
  };

  function run(task) {
    let timer;
    const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve({ error: "Interrupted" }), opTimeoutMs); });
    const work = limiter.run(task)
      .then((result) => ({ ok: true, ...result }), (error) => ({ error: fsFail(error).wireCode }));
    return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
  }

  function drain(session) {
    while (session.running < limits.inFlight && session.queue.length) {
      session.running += 1;
      session.queue.shift()().finally(() => {
        session.running -= 1;
        session.seen = now();
        drain(session);
      });
    }
  }

  async function choose() {
    try {
      const asked = await inOneBox(async () => {
        const chosen = await chooseFolder();
        return chosen ? roots.add(chosen) : null;
      });
      if (asked.refused) return { error: "Interrupted" };
      if (asked.answer) broadcast({ op: "roots" });
      return { ok: true, root: asked.answer };
    } catch (error) {
      return { error: fsFail(error).wireCode };
    }
  }

  // The owner's yes in main's own box is the only thing that turns a folder's edits on (LF32).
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

  // Once per session for each (folder, pattern): a file that tools on this computer run (LF37). A new
  // folder is checked as the file it will hold, `rel/x`, since the pattern matches parents (LF52). A
  // move names its landing `to` and the folder `into`, and one box covers both ends (LF55).
  async function sensitiveRefusal(session, rootId, rel, { folder = false, to = null, into } = {}) {
    const patternOf = (name) => sensitivePattern(folder ? `${name}/x` : name);
    const keys = [rel, ...(to === null ? [] : [to])].map(patternOf).filter(Boolean).map((pattern) => `${rootId}:${pattern}`);
    if (keys.every((key) => session.confirmed.has(key))) return null;
    const root = await roots.describe(rootId);
    if (!root) return "PermissionDenied";
    const box = { label: root.label, name: rel, ...(folder && { folder }), ...(to !== null && { into }) };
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
      return { error: fsFail(error).wireCode };
    }
  }

  function enqueue(session, task) {
    if (session.running + session.queue.length >= limits.inFlight + limits.queued) throw new GateRefusal(429);
    return new Promise((resolve) => {
      session.queue.push(() => run(task).then(resolve));
      drain(session);
    });
  }

  /** One op for a session; resolves to the wire answer, rejects with GateRefusal (403, 429). */
  async function call(id, frameKey, request) {
    const session = sessionOf(id, frameKey);
    if (REFUSED_WRITES.has(request.op)) return { error: "ReadOnly" };
    if (request.op === "chooseRoot") return choose();
    if (request.op === "allowEdits") return allowEdits(request.root);
    if (request.op === "asWorkspace") return spaces.asWorkspace(request.root);
    if (request.op === "write") return write(session, request);
    if (request.op === "mkdir") return folders.mkdir(session, request);
    if (request.op === "move") return folders.move(session, request);
    if (CONNECTOR_ONLY.has(request.op) || !Object.hasOwn(PERFORM, request.op)) return { error: "Unsupported" };
    return enqueue(session, () => PERFORM[request.op](session, request));
  }

  /** The events after `after` (the earlier ones are acknowledged and dropped), and the cursor. */
  function events(id, frameKey, after) {
    const session = sessionOf(id, frameKey);
    session.events = session.events.filter((event) => event.seq > after);
    return { events: session.events.slice(), next: session.seq };
  }

  /** Calls `wake` once on the next event or when the session ends; returns the unsubscribe. */
  function wait(id, frameKey, wakeUp) {
    const session = sessionOf(id, frameKey);
    session.waiters.add(wakeUp);
    return () => {
      session.waiters.delete(wakeUp);
      session.seen = now();
    };
  }

  return {
    hello, call, events, wait, sweep,
    size: () => sessions.size,
    closeAll: () => { for (const session of [...sessions.values()]) close(session); },
  };
}
