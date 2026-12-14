// Where a machine write lands (groot ruling machines-writes MW6, MW12, MW17): the checks a save, a new
// folder, a rename, a move and a delete all run before their first change on the server. `machine`
// is { client, root, uid }, as remoteSave names it.
import { posix } from "node:path";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { touchesGit } from "./hostFsWrites.mjs";
import { target } from "./remoteFsOps.mjs";
import { isWritableName } from "./remoteNames.mjs";
import { chainRefusal, refused } from "./remoteTrust.mjs";

// Cleanup after a failure: the first failure is the one the user is told, so a second one here
// (the link already gone) must not replace it.
export async function quietly(work) {
  try {
    await work();
  } catch {
    /* the original failure is reported */
  }
}

export async function inspectOrNull(client, path) {
  try {
    return await client.inspect(path);
  } catch (error) {
    if (error?.wireCode === "NotFound") return null;
    throw fsFail(error);
  }
}

// MW12: every name is checked before a single request, so a bad one costs the server nothing.
export function checkNames(rel) {
  if (typeof rel !== "string" || rel === "" || !rel.split("/").every(isWritableName)) throw refused("Unsupported", "name");
  if (touchesGit(rel)) throw refused("PermissionDenied", "git");
}

export function checkLanding(root, path) {
  if (touchesGit(path === root ? "" : path.slice(root.length + 1))) throw refused("PermissionDenied", "git");
}

export async function checkChain(machine, dir) {
  const chain = await chainRefusal(machine.client, { uid: machine.uid, dir });
  if (chain) throw refused(chain.error, chain.why);
}

// The landing of a new entry is its parent's REALPATH plus its own name, never the REALPATH of the
// name: a dangling link there must read as taken, not be written through. OpenSSH's REALPATH answers
// a missing last component with the joined path (measured, OpenSSH 9.6), so the parent is LSTATed.
export async function landingOf(machine, rel) {
  const parentRel = posix.dirname(rel) === "." ? "" : posix.dirname(rel);
  const parent = await target(machine.client, machine.root, parentRel);
  const landing = `${parent === "/" ? "" : parent}/${posix.basename(rel)}`;
  checkLanding(machine.root, landing);
  const folder = await inspectOrNull(machine.client, parent);
  if (!folder) throw fsFail("NotFound");
  if (folder.kind !== "dir") throw fsFail("NotADirectory");
  await checkChain(machine, parent);
  return { parent, landing };
}
