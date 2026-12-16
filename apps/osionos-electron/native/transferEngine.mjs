// W3 copy, cut and paste between a window's "This computer" roots (groot ruling machines-writes
// MW21-MW32). The clip lives here, in main; a paste names only where to. Every check runs before
// main's own box and again once the transfer's turn comes, so the box never words a stale tree.
// `transfer` takes both ends whole, so a cross-root drag (MW46) mints its clip and runs it unchanged.
import path from "node:path";
import { isFsRel } from "./.generated/hostfs/fs-wire.mjs";
import { isInside } from "./.generated/hostfs/fs-confine.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { GateRefusal } from "./hostFsLimits.mjs";
import { createKeyedQueue } from "./hostFsWrites.mjs";
import { notFoundAs, refusalOf, refusedFor } from "./hostFsWhy.mjs";
import { relOf } from "./hostFsEntryChecks.mjs";
import { intoFolder } from "./hostFsMoves.mjs";
import { createAcross } from "./transferAcross.mjs";
import { createClipboard } from "./transferClip.mjs";
import { createDragTokens } from "./transferDragTokens.mjs";
import { createLocalEnds, identify, pageIn } from "./transferLocalEnd.mjs";
import { walkTransfer } from "./transferWalk.mjs";
import { freeBytesOf, runTransfer, trashTakesBeside } from "./transferRun.mjs";

// MW32: one transfer runs per window and at most this many wait behind it, the running one included.
const MAX_PENDING = 8;
const posixDir = (rel) => (path.posix.dirname(rel) === "." ? "" : path.posix.dirname(rel));

/**
 * deps: platform, roots, editable, sensitiveRefusal, inOneBox, confirmTransfer, trash, journal,
 * freeBytes, push, move (the folder op), inTurnFile, isWorkspaceRoot, now, monotonic, and
 * machines (remoteTransferEnd) when machine folders can be an end.
 */
export function createTransfers(deps) {
  const { roots, editable, inOneBox, confirmTransfer, journal, isWorkspaceRoot } = deps;
  const clipboard = createClipboard({ now: deps.now, monotonic: deps.monotonic });
  const drags = createDragTokens({ now: deps.now, monotonic: deps.monotonic });
  const oneAtATime = createKeyedQueue();
  const freeBytes = deps.freeBytes ?? freeBytesOf;
  let pending = 0;
  const across = deps.machines
    ? createAcross({ machines: deps.machines, local: createLocalEnds(deps), journal, push: deps.push, isWorkspaceRoot })
    : null;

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
    const { entry, identity } = await identify(real, from.rel).catch(notFoundAs("source-gone"));
    if (from.identity && from.identity !== identity) throw fsFail("Conflict");
    const destDir = await intoFolder(destReal, to.toDir).catch(notFoundAs("target-gone"));
    if (isInside(entry, destDir)) throw fsFail("Unsupported");
    const name = path.basename(entry);
    const walk = await walkTransfer(entry, { platform: deps.platform, baseBytes: Buffer.byteLength(path.join(destDir, name)) });
    if (cut && walk.holdsGit) throw refusedFor("git");
    if (cut && (await roots.claimedDirs()).some((dir) => isInside(entry, dir))) throw fsFail("PermissionDenied");
    const pages = isWorkspaceRoot(to.root) || (cut && isWorkspaceRoot(from.root));
    if (pages && pageIn(entry, walk)) throw refusedFor("page");
    return { entry, identity, destReal, destDir, name, walk, sourceDir: relOf(real, path.dirname(entry)) };
  }

  async function boxOf(session, { from, to, cut }, ends) {
    const { destReal, destDir, name, walk, sourceDir } = ends;
    const target = relOf(destReal, path.join(destDir, name));
    const refused = await deps.sensitiveRefusal(session, to.root, target, { folder: walk.folder });
    if (refused) throw fsFail(refused);
    const [source, dest] = await Promise.all([roots.describe(from.root), roots.describe(to.root)]);
    if (!source || !dest) throw fsFail("PermissionDenied");
    const box = {
      mode: cut ? "cut" : "copy", from: source.label, to: dest.label, fromDir: sourceDir, toDir: relOf(destReal, destDir), name, folder: walk.folder,
      count: walk.items.length, bytes: walk.bytes, skipped: walk.skipped,
    };
    return box;
  }

  async function asked(box) {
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

  const localFlow = {
    async checked(request) {
      if (request.cut && typeof deps.trash !== "function") throw refusedFor("no-trash");
      return checked(request);
    },
    beforeBox: (first, request) => (request.cut ? trashTakesBeside(deps.trash, first.entry) : undefined),
    boxOf,
    run: inItsTurn,
  };

  /** One transfer: `{from:{root, rel, identity?}, to:{root, toDir}, mode}`; answers the wire answer. */
  async function transfer(session, { from, to, mode }) {
    const request = { from, to, cut: mode === "cut" };
    try {
      if (deps.platform === "win32") throw fsFail("ReadOnly");
      if (!journal) throw fsFail("Unsupported");
      const flow = across?.involves(request) ? across : localFlow;
      const first = await flow.checked(request);
      if (pending >= MAX_PENDING) throw new GateRefusal(429);
      await flow.beforeBox(first, request);
      pending += 1;
      try {
        if (!(await asked(await flow.boxOf(session, request, first)))) return { ok: true, pasted: false };
        return await oneAtATime("window", () => flow.run(session, request, first));
      } finally {
        pending -= 1;
      }
    } catch (error) {
      if (error instanceof GateRefusal) throw error;
      return refusalOf(error);
    }
  }

  async function identified(rootId, rel) {
    const real = await roots.resolve(rootId);
    if (!real) throw fsFail("PermissionDenied");
    return (await identify(real, rel)).identity;
  }

  const identityOf = (root, rel) => (across?.owns(root) ? across.identity(root, rel) : identified(root, rel));

  async function clip(session, { root, rel, mode }) {
    try {
      if (mode !== "copy" && mode !== "cut") throw fsFail("Unsupported");
      const identity = await identityOf(root, rel);
      clipboard.set({ session: session.id, rootId: root, rel, mode, identity });
      return { ok: true };
    } catch (error) {
      return refusalOf(error);
    }
  }

  // Inside one root a cut is the folder move: no box past the move's own, nothing copied (MW33).
  // `from` names the entry that moved, in the root the frame pasted or dropped into (it lists it
  // anyway), so its open tabs follow it the way they follow a drag (asap #239). The caller drops the
  // clipboard: a drag's move never touches it.
  async function moveWithin(session, { root, rel }, toDir) {
    if (posixDir(rel) === toDir) return { ok: true, pasted: false };
    const moved = await deps.move(session, { op: "move", root, rel, toDir });
    if (moved.error) return moved;
    return { ok: true, pasted: true, rel: moved.rel, from: rel, kept: [] };
  }

  async function paste(session, { root, toDir }) {
    const held = clipboard.take();
    if (!held) return { error: "NotFound" };
    const from = { root: held.rootId, rel: held.rel, identity: held.identity };
    const answer = held.mode === "cut" && held.rootId === root
      ? await moveWithin(session, from, toDir)
      : await transfer(session, { from, to: { root, toDir }, mode: held.mode });
    if (held.mode === "cut" && answer.pasted && clipboard.take() === held) clipboard.drop();
    return answer;
  }

  async function duplicate(session, { root, rel }) {
    if (typeof rel !== "string" || rel === "" || !isFsRel(rel)) return { error: "PermissionDenied" };
    return transfer(session, { from: { root, rel }, to: { root, toDir: posixDir(rel) }, mode: "copy" });
  }

  // MW69: what the source frame drags is named here, under its nonce; the identity is taken now and
  // read at the drop, so the token is held before the drop can ask for it.
  async function dragBegin(session, { nonce, root, rel }) {
    if (typeof rel !== "string" || rel === "" || !isFsRel(rel)) return { error: "PermissionDenied" };
    const identity = Promise.resolve().then(() => identityOf(root, rel)).catch(() => null);
    if (!drags.begin(nonce, { session: session.id, root, rel, identity })) return { error: "Conflict" };
    if (await identity) return { ok: true };
    drags.revoke(nonce, session.id);
    return { error: "NotFound" };
  }

  function dragRevoke(session, { token }) {
    drags.revoke(token, session.id);
    return { ok: true };
  }

  // MW70: the drop names the token and where to. One sessions instance serves one window
  // (desktop-files-host), so a token redeemed here was begun in the same window by construction.
  async function dropTransfer(session, { token, root, toDir, mode }) {
    if (mode !== "copy" && mode !== "cut") return { error: "Unsupported" };
    const held = await drags.redeem(token);
    if (!held) return refusalOf(refusedFor("drag-ended"));
    const identity = await held.identity;
    // A dragBegin that found no entry revokes its token; a redeem already waiting on it lands here.
    if (!identity) return refusalOf(refusedFor("source-gone"));
    const from = { root: held.root, rel: held.rel, identity };
    if (mode === "cut" && held.root === root) {
      const now = await identityOf(held.root, held.rel).catch(notFoundAs("source-gone")).catch(refusalOf);
      if (typeof now !== "string") return now;
      return now === identity ? moveWithin(session, from, toDir) : { error: "Conflict" };
    }
    return transfer(session, { from, to: { root, toDir }, mode });
  }

  return {
    clip, paste, duplicate, transfer, dragBegin, dragRevoke, dropTransfer,
    dropSession: (sessionId) => {
      clipboard.dropSession(sessionId);
      drags.dropSession(sessionId);
    },
    dropRoot: (rootId) => {
      clipboard.dropRoot(rootId);
      drags.dropRoot(rootId);
    },
  };
}
