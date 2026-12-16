// The sessions behind app://files/api/fs (groot ADR 0098, ADR 0099). A session belongs
// to the frame that opened it (LF4), and main serves a bounded number of files frames of its own
// window: the Explorer's tree and one per file pane (ruling 2026-12-13 disk file tabs). Roots
// reach the page by label only (LF25), the folder dialog is focus-bound and rate-capped across
// every frame (LF11), a removed root stops answering everywhere (LF17), every queue is capped
// (LF19, LF21). The ops themselves are the Connector's (fs-ops, fs-save), copied byte-identical
// (LF10). The writes served are a file save, a new folder, a move or a rename inside one root, and a
// delete that only moves an entry to the system Trash after main's own box, into or from a folder
// whose owner allowed edits in main's own box, past the rules in hostFsWrites (LF32-LF37),
// hostFsFolders (LF49-LF52), hostFsMoves (LF53, LF65-LF67) and hostFsDeletes (LF56-LF59, MW3).
import { randomBytes } from "node:crypto";
import * as fsOps from "./.generated/hostfs/fs-ops.mjs";
import { createStagedSaves, save as fsSave } from "./.generated/hostfs/fs-save.mjs";
import { createWatchHub } from "./.generated/hostfs/fs-watch.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { createBoxLimiter } from "./hostFsBoxes.mjs";
import { createFolderOps } from "./hostFsFolders.mjs";
import { createWorkspaceOps } from "./hostFsWorkspaces.mjs";
import { createModeOps } from "./hostFsModeOps.mjs";
import { createReadOps } from "./hostFsReads.mjs";
import { createEditOps } from "./hostFsEdits.mjs";
import { createTransfers } from "./transferEngine.mjs";
import { refusalOf, refusedFor } from "./hostFsWhy.mjs";
import { ACTION_OPS, createHostActions } from "./hostFsActions.mjs";
import { createDownloads } from "./hostFsDownload.mjs";
import { GIT_OPS } from "./hostFsGit.mjs";
import { TASK_OPS } from "./hostFsTasks.mjs";
import { SERVE_OPS } from "./hostFsServe.mjs";
import { SESSION_LIMITS, GateRefusal, createLimiter } from "./hostFsLimits.mjs";
export { SESSION_LIMITS, GateRefusal, createLimiter } from "./hostFsLimits.mjs";

// The Connector browses $HOME by relative path; the desktop asks the OS dialog instead (chooseRoot).
const CONNECTOR_ONLY = new Set(["pick", "addRoot"]);

export function createFsSessions({
  roots, chooseFolder, confirmWritable = async () => false, confirmEdits = async () => false, confirmSensitive = async () => false, isFocused, isLive,
  confirmPrivate = async () => false, tellCannotRepair = async () => false,
  // The files edition's workspace registry and the owner's yes to a folder as workspace (ADR 0100).
  workspaces = null, confirmWorkspace = async () => false,
  ops = { ...fsOps, save: fsSave }, hub = createWatchHub(),
  newSecret = () => randomBytes(16).toString("hex"), now = Date.now, platform = process.platform,
  // Caveat: an op past this deadline is answered Interrupted, but the fs call cannot be cancelled;
  // it keeps its node-wide slot until the kernel answers, so a hung mount can hold both slots.
  opTimeoutMs = 10_000, nodeWide = 2, limits = SESSION_LIMITS,
  // The machines' roots (MS19): `({ inOneBox, broadcast, enqueue }) => dispatcher`, null when this
  // build has no machines. The dispatcher answers every op on a machine root and a scoped session.
  machines = null,
  // The host actions' deps (ADR 0109): `{ copyText, reveal, openTerminal }`, null when none is served.
  host = null,
  // The app's one box limiter (MS47), shared with the machine boxes; null: this host's own.
  inOneBox: sharedBoxes = null,
  // LF57's box (true: move to the Trash) and the Trash itself (shell.trashItem); null: no-trash.
  confirmDelete = async () => false, trash = null,
  // W3 (machines-writes MW21-MW32): main's copy box, the transfer journal (null: no paste), the
  // monotonic clock a clip also expires on, and the free bytes under a folder (null: statfs).
  confirmTransfer = async () => false, journal = null, monotonic = () => performance.now(), freeBytes = null,
  // ADR 0113 BF45: main's save dialog for "Download a copy", `(name) => path | null`; null: Unsupported.
  chooseSave = null,
  // ADR 0117 HL15: the Open in Browser confirm, `({ name }) => yes`, Cancel by default.
  confirmBrowser = async () => false,
  // Source Control (ADR 0109 U3): `({ rootOf, editable, inOneBox, platform, trash }) => ops`; null: Unsupported.
  git = null,
  // Run panel (ADR 0109 U4): `({ rootOf, inOneBox }) => ops`; null: Unsupported.
  tasks = null,
  // main's row menu, `(fields) => answer` (hostMenu; null: Unsupported).
  menu = null,
  // Live servers (ADR 0122): `({ rootOf, inOneBox, broadcast }) => ops`; null: Unsupported.
  serve = null,
}) {
  const sessions = new Map();
  const limiter = createLimiter(nodeWide);
  const inOneBox = sharedBoxes ?? createBoxLimiter({ isFocused, now, limits });

  function close(session) {
    sessions.delete(session.id);
    session.saves.drop();
    session.watches.closeAll();
    session.watchRoots.clear();
    remote?.close(session);
    downloads.cancel(session);
    transfers.dropSession(session.id);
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
  const { allowEdits, makeReadOnly, sensitiveRefusal, editable, write, inTurnFile } = createEditOps({ roots, spaces, ops, inOneBox, confirmEdits, confirmSensitive, broadcast, enqueue });
  const modes = createModeOps({ roots, spaces, editable, sensitiveRefusal, inOneBox, confirmSensitive, confirmWritable, confirmPrivate, tellCannotRepair, enqueue, inTurnFile, platform, now: monotonic });
  // A download runs outside the session queue: its 10 s answer deadline would cut a long copy (BF45).
  const downloads = createDownloads({ inOneBox, chooseSave });
  const remote = machines?.({ inOneBox, broadcast, enqueue, copyText: host?.copyText ?? null, previewBuffer: host?.previewBuffer ?? null, previewSource: host?.previewSource ?? null, previewSaved: host?.previewSaved ?? null, download: downloads.copy }) ?? null;
  const folders = createFolderOps({
    platform, ops, editable, sensitiveRefusal, enqueue,
    claimedDirs: () => roots.claimedDirs(), isWorkspaceRoot: (rootId) => Boolean(workspaces?.forRoot(rootId)),
    trashing: { describe: (rootId) => roots.describe(rootId), inOneBox, confirmDelete, trash },
  });
  const transfers = createTransfers({
    platform, roots, editable, sensitiveRefusal, inOneBox, confirmTransfer, trash, journal, freeBytes, push,
    move: async (session, request) => (await remote?.route(session, request)) ?? folders.move(session, request),
    machines: remote?.ends ?? null, inTurnFile, isWorkspaceRoot: (rootId) => Boolean(workspaces?.forRoot(rootId)), now, monotonic,
  });

  function sweep() {
    const cutoff = now() - limits.idleMs;
    for (const session of [...sessions.values()]) {
      const idle = session.seen < cutoff && session.waiters.size === 0 && session.running === 0;
      if (idle || !isLive(session.frameKey)) close(session);
    }
  }

  /** The new session's id, or null when `machine` names no stored ssh system (MS26). */
  function hello(frameKey, machine = null) {
    sweep();
    const held = new Map();
    const sameKind = new Set();
    for (const session of sessions.values()) {
      held.set(session.frameKey, (held.get(session.frameKey) ?? 0) + 1);
      if ((session.scope === null) === (machine === null)) sameKind.add(session.frameKey);
    }
    const frameCap = machine === null ? limits.maxFrames : limits.maxMachineFrames;
    if (!sameKind.has(frameKey) && sameKind.size >= frameCap) throw new GateRefusal(429);
    if ((held.get(frameKey) ?? 0) >= limits.perFrame || sessions.size >= limits.maxSessions) throw new GateRefusal(429);
    // After the caps: the scope check makes the machine's link, so a hello the caps refuse dials nothing.
    if (machine !== null && !remote?.scope(machine)) return null;
    const session = {
      id: newSecret(), frameKey, scope: machine, seen: now(), running: 0, queue: [], events: [], seq: 0,
      waiters: new Set(), watchRoots: new Map(), saves: createStagedSaves(), confirmed: new Set(),
    };
    session.watches = hub.forSocket((message) => push(session, message));
    remote?.open(session, (message) => push(session, message));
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
    // HL30: a removed root takes its live servers with it.
    serveOps?.stopRoot(rootId);
  }

  const actions = createHostActions({ rootOf, ...host });
  const gitOps = git?.({ rootOf, editable, inOneBox, platform, trash }) ?? null;
  const taskOps = tasks?.({ rootOf, inOneBox }) ?? null;
  const serveOps = serve?.({ rootOf, inOneBox, broadcast }) ?? null;

  const PERFORM = createReadOps({ roots, spaces, ops, platform, rootOf, transfers, endWatchesOf, broadcast });

  // `through` is main's fs limiter for a local op; a machine op passes its own, since it runs inside
  // its link's limiter and a hung remote read must not hold a local list behind it (MS9).
  function run(task, through = (work) => limiter.run(work)) {
    let timer;
    const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve({ error: "Interrupted" }), opTimeoutMs); });
    const work = through(task)
      .then((result) => ({ ok: true, ...result }), refusalOf);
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

  function enqueue(session, task, through) {
    if (session.running + session.queue.length >= limits.inFlight + limits.queued) throw new GateRefusal(429);
    return new Promise((resolve) => {
      session.queue.push(() => run(task, through).then(resolve));
      drain(session);
    });
  }

  // MW71: a "This computer" session sees the local roots, a machine session only that machine's.
  // Out of scope reads as an unknown root, so a frame cannot learn which ids the other scope holds.
  const inScope = (session, rootId) => (remote?.machineOf(rootId) ?? null) === session.scope;

  // HL14 HL15: the page is checked under the op deadline, asked about outside it (a box outlives
  // opTimeoutMs, as allowEdits' does), and checked again after the yes before main opens it.
  async function openInBrowser(session, request) {
    const asked = await enqueue(session, () => actions.browserPage(request));
    if (!asked.ok) return asked;
    const answer = await inOneBox(() => confirmBrowser({ name: asked.name })).catch((error) => ({ failed: error }));
    if (answer.failed) return refusalOf(answer.failed);
    if (answer.refused) return { error: "Interrupted" };
    if (answer.answer !== true) return refusalOf(refusedFor("declined"));
    return enqueue(session, () => actions.openInBrowser(request, asked.real));
  }

  async function download(session, request) {
    try {
      return await downloads.copy(session, await actions.sourceOf(request));
    } catch (error) {
      return refusalOf(error);
    }
  }

  /** One op for a session; resolves to the wire answer, rejects with GateRefusal (403, 429). */
  async function call(id, frameKey, request) {
    const session = sessionOf(id, frameKey);
    if (request.op === "menu") return menu ? menu({ items: request.items, held: request.held }) : { error: "Unsupported" };
    if (typeof request.root === "string" && !inScope(session, request.root)) return { error: "NotFound" };
    if (Object.hasOwn(modes, request.op) && !remote?.ownsModeOp?.(request)) return modes[request.op](session, request);
    const routed = remote ? await remote.route(session, request) : null;
    // A machine root's removal ends its clip and its drags as a local one's does (MW21, MW69).
    if (routed?.ok && request.op === "removeRoot") transfers.dropRoot(request.root);
    if (routed) return routed;
    if (request.op === "chooseRoot") return choose();
    if (request.op === "allowEdits") return allowEdits(request.root);
    if (request.op === "makeReadOnly") return makeReadOnly(session, request.root);
    if (request.op === "asWorkspace") return spaces.asWorkspace(request.root);
    if (request.op === "write") return write(session, request);
    if (request.op === "mkdir") return folders.mkdir(session, request);
    if (request.op === "move") return folders.move(session, request);
    if (request.op === "rename") return folders.rename(session, request);
    if (request.op === "delete") return folders.delete(session, request);
    if (["clip", "paste", "duplicate", "dragBegin", "dragRevoke", "dropTransfer"].includes(request.op)) return transfers[request.op](session, request);
    if (request.op === "downloadCopy") return download(session, request);
    if (request.op === "openInBrowser") return openInBrowser(session, request);
    // Outside the session queue: git has its own deadline and per-root queue (WB32).
    if (GIT_OPS.has(request.op)) return gitOps ? gitOps.call(request) : { error: "Unsupported" };
    if (TASK_OPS.has(request.op)) return taskOps ? taskOps.call(request) : { error: "Unsupported" };
    if (SERVE_OPS.has(request.op)) return serveOps ? serveOps.call(request) : { error: "Unsupported" };
    if (ACTION_OPS.has(request.op)) return enqueue(session, () => actions[request.op](request));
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
