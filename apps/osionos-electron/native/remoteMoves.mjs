// A machine folder's rename and move (groot ruling machines-writes MW6, MW10, MW12; WRITES-CONTRACT
// rename, move). Both are one plain RENAME: OpenSSH refuses it onto any existing entry, file or
// folder (F4, checked by MW13's self-test), so nothing of the user's is ever replaced. posix-rename
// would replace an empty folder and is kept for the save's own temp only. A plan is made before the
// box and made again at commit; a folder is walked in between (git, too-large), as on this computer.
import { posix } from "node:path";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { touchesGit } from "./hostFsWrites.mjs";
import { checkNames, inspectOrNull, landingOf } from "./remoteLanding.mjs";
import { refused } from "./remoteTrust.mjs";
import { createWalk } from "./remoteWalk.mjs";

const folderOf = (rel) => (posix.dirname(rel) === "." ? "" : posix.dirname(rel));
const relOf = (root, path) => path.slice(root.length + 1);
const isWithin = (dir, path) => path === dir || path.startsWith(`${dir}/`);

// The entry itself, never what it points to: its parent's REALPATH plus its own name, so a link
// is renamed or moved as a link (MW7), with the parent's chain checked (MW6).
export async function sourceOf(machine, rel) {
  checkNames(rel);
  const { landing } = await landingOf(machine, rel);
  const node = await inspectOrNull(machine.client, landing);
  if (!node) throw fsFail("NotFound");
  return { path: landing, node };
}

async function landedAt(machine, rel) {
  const { parent, landing } = await landingOf(machine, rel);
  return { parent, landing };
}

async function vacant(machine, landing) {
  if (await inspectOrNull(machine.client, landing)) throw fsFail("AlreadyExists");
}

function planOf(machine, source, landing) {
  return { from: source.path, to: landing, kind: source.node.kind, rel: relOf(machine.root, landing) };
}

/** A rename's plan: `to` is a rel in the same folder, never taken (contract: nothing is replaced). */
export async function planRename(machine, { rel, to, overwrite }) {
  if (overwrite) throw fsFail("Unsupported");
  if (typeof rel === "string" && typeof to === "string" && (touchesGit(rel) || touchesGit(to))) throw refused("PermissionDenied", "git");
  checkNames(rel);
  checkNames(to);
  if (folderOf(rel) !== folderOf(to)) throw fsFail("Unsupported");
  const source = await sourceOf(machine, rel);
  const { landing } = await landedAt(machine, to);
  await vacant(machine, landing);
  return planOf(machine, source, landing);
}

/** A move's plan: `toDir` ("" for the top) inside the shown folder, never the entry or below it. */
export async function planMove(machine, { rel, toDir }) {
  checkNames(rel);
  if (toDir !== "") checkNames(toDir);
  if (isWithin(rel, toDir)) throw fsFail("Unsupported");
  const source = await sourceOf(machine, rel);
  const name = posix.basename(rel);
  const { parent, landing } = await landedAt(machine, toDir === "" ? name : `${toDir}/${name}`);
  // The lexical check above misses a link inside the shown folder that leads into the entry.
  if (source.node.kind === "dir" && isWithin(source.path, parent)) throw fsFail("Unsupported");
  await vacant(machine, landing);
  return planOf(machine, source, landing);
}

/** The walk a folder's move or rename runs before its commit, or null for anything else. */
export const walkOf = (plan) => (plan.kind === "dir" ? createWalk(plan.from) : null);

// STATUS 4 says nothing on its own (F6): the LSTATs after it tell a name taken meanwhile from an
// entry gone meanwhile; anything else is reported as the server's failure.
export async function renamed(client, { from, to }) {
  try {
    await client.rename(from, to);
  } catch (error) {
    if (await inspectOrNull(client, to)) throw fsFail("AlreadyExists");
    if (!(await inspectOrNull(client, from))) throw fsFail("NotFound");
    throw fsFail(error);
  }
}

/**
 * Commits `plan` once `fresh`, the same request planned again on this run, still names the same
 * entry and the same landing; anything else changed while the box was open (Conflict).
 * Caveat: the plan's checks and the RENAME are two requests; an entry swapped between them is
 * moved as found, bounded by MW6 (only the owner can write into a checked folder).
 */
export async function commitPlan(machine, plan, fresh) {
  if (fresh.from !== plan.from || fresh.to !== plan.to || fresh.kind !== plan.kind) throw fsFail("Conflict");
  await renamed(machine.client, plan);
  return { rel: plan.rel };
}

async function walked(machine, plan) {
  const walk = walkOf(plan);
  while (walk && !(await walk.step(machine.client)));
}

/** A rename on one client, from plan to commit; the session splits these over link runs. */
export async function renameEntry(machine, request) {
  const plan = await planRename(machine, request);
  await walked(machine, plan);
  return commitPlan(machine, plan, plan);
}

/** A move on one client, from plan to commit; the session splits these over link runs. */
export async function moveEntry(machine, request) {
  const plan = await planMove(machine, request);
  await walked(machine, plan);
  return commitPlan(machine, plan, plan);
}
