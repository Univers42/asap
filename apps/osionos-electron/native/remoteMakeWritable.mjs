// Make writable… for a file on a machine (ruling R261 on asap #261): the owner bit only, through a handle
// opened for reading and checked by FSTAT, the steps Make private… proved on OpenSSH (MC18, MC23).
// Caveat: SFTP v3 attributes carry no link count, so a hard link is not seen and the bit lands on an inode
// that is ours by another name too; a machine ACL or flag that keeps the file read-only reads as Conflict.
import { posix } from "node:path";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { GateRefusal } from "./hostFsLimits.mjs";
import { touchesPrivate } from "./hostFsOpen.mjs";
import { target } from "./remoteFsOps.mjs";
import { checkLanding, checkNames } from "./remoteLanding.mjs";

const same = (a, b) => ["kind", "uid", "gid", "mode"].every((key) => a[key] === b[key]);
const withOwnerWrite = (mode) => (mode & 0o777) | 0o200;

/** `{ path, node }` for a file of `uid`'s whose only refusal is the absent owner bit; throws otherwise. */
export async function planWritable(client, record, rel, uid) {
  checkNames(rel);
  if (touchesPrivate(rel)) throw fsFail("PermissionDenied");
  const path = await target(client, record.path, rel);
  checkLanding(record.path, path);
  if (touchesPrivate(posix.relative(record.path, path))) throw fsFail("PermissionDenied");
  const node = await client.inspect(path);
  if (node.kind !== "file" || node.uid !== uid || (node.mode & 0o7000) || (node.mode & 0o200)) throw fsFail("PermissionDenied");
  return { path, node };
}

export async function applyWritable(client, { path, node }) {
  if (!same(await client.inspect(path), node)) throw fsFail("Conflict");
  const handle = await client.openRead(path);
  try {
    if (!same(await client.inspectHandle(handle), node)) throw fsFail("Conflict");
    await client.setMode(handle, withOwnerWrite(node.mode));
  } finally {
    await client.closeHandle(handle);
  }
  // Counted only once LSTAT shows the bit: a server may accept FSETSTAT and change nothing.
  if (!same(await client.inspect(path), { ...node, mode: withOwnerWrite(node.mode) })) throw fsFail("Conflict");
  return { ok: true, readOnly: false };
}

// `commit(session, record, work)` runs work(client, uid) on the proven link; `inTurn` holds the machine's
// turn across the box, as Make private… does, so no save to that machine runs between plan and change.
export function createWritableEdits({ granted, commit, inTurn, inOneBox, machineOf, confirmWritable }) {
  const plan = (session, record, rel) => commit(session, record, (client, uid) => planWritable(client, record, rel, uid));

  async function unlockable(session, record, { rel }) {
    if (!granted(record)) return { ok: true, unlockable: false };
    try {
      return { ok: true, unlockable: !(await plan(session, record, rel)).error };
    } catch (error) {
      if (error instanceof GateRefusal) throw error;
      return { ok: true, unlockable: false };
    }
  }

  async function makeFileWritable(session, record, { rel }) {
    if (!granted(record)) return { error: "ReadOnly" };
    try {
      return await inTurn(record.machine, async () => {
        const planned = await plan(session, record, rel);
        if (planned.error) return planned;
        if (!granted(record)) return { error: "ReadOnly" };
        const asked = await inOneBox(() => confirmWritable({ label: `${record.label} on ${machineOf(record)}`, name: rel }));
        if (asked.refused) return { error: "Interrupted" };
        if (asked.answer !== true) return { ok: true, changed: false };
        return commit(session, record, (client) => applyWritable(client, planned));
      });
    } catch (error) {
      if (error instanceof GateRefusal) throw error;
      return { error: fsFail(error).wireCode };
    }
  }

  return { unlockable, makeFileWritable };
}
