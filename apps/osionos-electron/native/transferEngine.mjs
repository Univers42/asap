// W3 copy, cut and paste between a window's "This computer" roots (groot ruling machines-writes
// MW21-MW32). The clip lives here, in main; a paste names only where to. Every check runs before
// main's own box and again once the transfer's turn comes, so the box never words a stale tree.
// `transfer` takes both ends whole, so a cross-root drag (MW46) mints its clip and runs it unchanged.
import { lstat } from "node:fs/promises";
import path from "node:path";
import { isFsRel } from "./.generated/hostfs/fs-wire.mjs";
import { isInside } from "./.generated/hostfs/fs-confine.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { GateRefusal } from "./hostFsLimits.mjs";
import { createKeyedQueue } from "./hostFsWrites.mjs";
import { refusalOf, refusedFor } from "./hostFsWhy.mjs";
import { entryOf, isPage, relOf } from "./hostFsEntryChecks.mjs";
import { intoFolder } from "./hostFsMoves.mjs";
import { createClipboard } from "./transferClip.mjs";
import { walkTransfer } from "./transferWalk.mjs";
import { freeBytesOf, runTransfer, trashTakesBeside } from "./transferRun.mjs";

// MW32: one transfer runs per window and at most this many wait behind it, the running one included.
const MAX_PENDING = 8;
const posixDir = (rel) => (path.posix.dirname(rel) === "." ? "" : path.posix.dirname(rel));

// Caveat: identity is device, inode, birth time in ns and kind. A file removed and made again in
// the same nanosecond on a filesystem without birth times (birthtime 0) reads as the same entry.
async function identify(real, rel) {
  if (rel === "" || !isFsRel(rel)) throw fsFail("PermissionDenied");
  const entry = await entryOf(real, rel);
  const info = await lstat(entry, { bigint: true }).catch((error) => { throw fsFail(error); });
  const kind = info.isDirectory() ? "dir" : info.isFile() ? "file" : "other";
  return { entry, identity: `${info.dev}:${info.ino}:${info.birthtimeNs}:${kind}` };
}

const pageIn = (entry, walk) => isPage(entry) || walk.items.some((item) => isPage(item.rel));

/**
 * deps: platform, roots, editable, sensitiveRefusal, inOneBox, confirmTransfer, trash, journal,
 * freeBytes, push, move (the folder op), inTurnFile, isWorkspaceRoot, now, monotonic.
 */
export function createTransfers(deps) {
  const { roots, editable, inOneBox, confirmTransfer, journal, isWorkspaceRoot } = deps;
  const clipboard = createClipboard({ now: deps.now, monotonic: deps.monotonic });
  const oneAtATime = createKeyedQueue();
  const freeBytes = deps.freeBytes ?? freeBytesOf;
  let pending = 0;

  async function sourceReal(rootId, cut) {
    if (cut) return editable(rootId);
    const real = await roots.resolve(rootId);
    if (!real) throw fsFail("PermissionDenied");
    return real;
  }

  // Both ends as they are now: refusals in MW22's and MW24's order, then the walk the box words.
  async function checked({ from, to, cut }) {
    const destReal = await editable(to.root);
    const real = await sourceReal(from.root, cut);
    const { entry, identity } = await identify(real, from.rel);
    if (from.identity && from.identity !== identity) throw fsFail("Conflict");
    const destDir = await intoFolder(destReal, to.toDir);
    if (isInside(entry, destDir)) throw fsFail("Unsupported");
    const name = path.basename(entry);
    const walk = await walkTransfer(entry, { platform: deps.platform, baseBytes: Buffer.byteLength(path.join(destDir, name)) });
    if (cut && walk.holdsGit) throw refusedFor("git");
    if (cut && (await roots.claimedDirs()).some((dir) => isInside(entry, dir))) throw fsFail("PermissionDenied");
    const pages = isWorkspaceRoot(to.root) || (cut && isWorkspaceRoot(from.root));
    if (pages && pageIn(entry, walk)) throw refusedFor("page");
    return { entry, identity, destReal, destDir, name, walk };
  }

  async function asked(session, { from, to, cut }, ends) {
    const { destReal, destDir, name, walk } = ends;
    const target = relOf(destReal, path.join(destDir, name));
    const refused = await deps.sensitiveRefusal(session, to.root, target, { folder: walk.folder });
    if (refused) throw fsFail(refused);
    const [source, dest] = await Promise.all([roots.describe(from.root), roots.describe(to.root)]);
    if (!source || !dest) throw fsFail("PermissionDenied");
    const box = {
      mode: cut ? "cut" : "copy", from: source.label, to: dest.label, name, folder: walk.folder,
      count: walk.items.length, bytes: walk.bytes, skipped: walk.skipped,
    };
    const answer = await inOneBox(() => confirmTransfer(box));
    if (answer.refused) throw fsFail("Interrupted");
    return answer.answer === true;
  }

  async function inItsTurn(session, request, first) {
    const again = await checked({ ...request, from: { ...request.from, identity: first.identity } });
    if (again.walk.items.length !== first.walk.items.length) throw fsFail("Conflict");
    const run = {
      journal, inTurnFile: deps.inTurnFile, freeBytes, trash: deps.trash, platform: deps.platform,
      report: (progress) => deps.push(session, { op: "transfer", ...progress }),
    };
    const ends = { ...again, sourceRel: request.from.rel };
    const { taken, kept } = await runTransfer(run, ends, request.cut);
    return { ok: true, pasted: true, rel: relOf(again.destReal, path.join(again.destDir, taken)), kept };
  }

  /** One transfer: `{from:{root, rel, identity?}, to:{root, toDir}, mode}`; answers the wire answer. */
  async function transfer(session, { from, to, mode }) {
    const request = { from, to, cut: mode === "cut" };
    try {
      if (deps.platform === "win32") throw fsFail("ReadOnly");
      if (!journal) throw fsFail("Unsupported");
      if (request.cut && typeof deps.trash !== "function") throw refusedFor("no-trash");
      const first = await checked(request);
      if (pending >= MAX_PENDING) throw new GateRefusal(429);
      if (request.cut) await trashTakesBeside(deps.trash, first.entry);
      pending += 1;
      try {
        if (!(await asked(session, request, first))) return { ok: true, pasted: false };
        return await oneAtATime("window", () => inItsTurn(session, request, first));
      } finally {
        pending -= 1;
      }
    } catch (error) {
      if (error instanceof GateRefusal) throw error;
      return refusalOf(error);
    }
  }

  async function clip(session, { root, rel, mode }) {
    try {
      if (mode !== "copy" && mode !== "cut") throw fsFail("Unsupported");
      const real = await roots.resolve(root);
      if (!real) throw fsFail("PermissionDenied");
      const { identity } = await identify(real, rel);
      clipboard.set({ session: session.id, rootId: root, rel, mode, identity });
      return { ok: true };
    } catch (error) {
      return refusalOf(error);
    }
  }

  // Inside one root a cut is the folder move: no box past the move's own, nothing copied (MW33).
  async function moveWithin(session, held, toDir) {
    if (posixDir(held.rel) === toDir) return { ok: true, pasted: false };
    const moved = await deps.move(session, { op: "move", root: held.rootId, rel: held.rel, toDir });
    if (moved.error) return moved;
    clipboard.drop();
    return { ok: true, pasted: true, rel: moved.rel, kept: [] };
  }

  async function paste(session, { root, toDir }) {
    const held = clipboard.take();
    if (!held) return { error: "NotFound" };
    if (held.mode === "cut" && held.rootId === root) return moveWithin(session, held, toDir);
    const from = { root: held.rootId, rel: held.rel, identity: held.identity };
    const answer = await transfer(session, { from, to: { root, toDir }, mode: held.mode });
    if (held.mode === "cut" && answer.pasted && clipboard.take() === held) clipboard.drop();
    return answer;
  }

  async function duplicate(session, { root, rel }) {
    if (typeof rel !== "string" || rel === "" || !isFsRel(rel)) return { error: "PermissionDenied" };
    return transfer(session, { from: { root, rel }, to: { root, toDir: posixDir(rel) }, mode: "copy" });
  }

  return {
    clip, paste, duplicate, transfer,
    dropSession: (sessionId) => clipboard.dropSession(sessionId),
    dropRoot: (rootId) => clipboard.dropRoot(rootId),
  };
}
