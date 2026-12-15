// Machine folder repair (MC15–MC23) narrows only the directories main showed the owner.
// Caveat: FSTAT cannot detect a swap to another folder of ours with equal attributes.
// The effect is a narrowing, and once the parents are private only root or we can do it.
import { posix } from "node:path";
import { target } from "./remoteFsOps.mjs";
import { checkLanding, checkNames } from "./remoteLanding.mjs";
import { ancestry, chainRefusal, isTrusted, passes, refused } from "./remoteTrust.mjs";

const narrow = (mode) => mode & 0o7777 & ~0o022;
const safe = (node, next, trust) => isTrusted(node, trust.uid) && passes(node, next, trust);

export function planPrivate(nodes, paths, trust) {
  const simulated = nodes.slice();
  const folders = [];
  for (const [i, node] of nodes.entries()) {
    const path = paths[i];
    const next = nodes[i + 1];
    if (safe(node, next, trust)) continue;
    if (trust.uid === 0) return { repair: "admin", path };
    if (path === "/" || node.uid === 0) return { repair: "root", path };
    if (!isTrusted(node, trust.uid)) return { repair: "other", path };
    // A sticky exception cannot establish ownership of someone else's next entry.
    if ((node.mode & 0o1000) && next && !isTrusted(next, trust.uid)) return { repair: "still-shared", path };
    if (node.mode & 0o7000) return { repair: "special", path };
    const after = narrow(node.mode);
    simulated[i] = { ...node, mode: after };
    folders.push({ path, node, after });
  }
  const blocked = simulated.findIndex((node, i) => !safe(node, simulated[i + 1], trust));
  return blocked < 0 ? { folders } : { repair: "still-shared", path: paths[blocked] };
}

const same = (a, b) => ["kind", "uid", "gid", "mode"].every((key) => a[key] === b[key]);

export async function applyPrivate(client, folders) {
  const result = { changed: 0, of: folders.length, stopped: null };
  const stop = (stopped) => ({ ...result, stopped });
  try {
    for (const { path, node } of folders) {
      const current = await client.inspect(path);
      if (!same(current, node)) return stop("changed");
      let handle;
      try {
        handle = await client.openRead(path);
      } catch {
        // A folder swapped or narrowed meanwhile is a change, not a server that refuses folder handles.
        if (!same(await client.inspect(path), node)) return stop("changed");
        return result.changed === 0 ? { repair: "server" } : stop("failed");
      }
      try {
        const opened = await client.inspectHandle(handle);
        if (!same(opened, current)) return stop("changed");
        await client.setMode(handle, narrow(opened.mode));
      } finally {
        await client.closeHandle(handle);
      }
      // Counted only once LSTAT shows the narrowed mode: a server may accept FSETSTAT and change nothing.
      if (!same(await client.inspect(path), { ...node, mode: narrow(node.mode) })) return stop("changed");
      result.changed++;
    }
    return result;
  } catch {
    return stop("failed");
  }
}

function rwx(mode) {
  const bits = [..."rwxrwxrwx"].map((char, i) => mode & (0o400 >> i) ? char : "-");
  for (const [index, flag, special] of [[2, 0o4000, "s"], [5, 0o2000, "s"], [8, 0o1000, "t"]]) {
    if (mode & flag) bits[index] = bits[index] === "x" ? special : special.toUpperCase();
  }
  return bits.join("");
}

export function privateBox(record, machine, { folders, identity }) {
  const proof = identity.group;
  const groups = folders.map(({ node }) => proof && proof.gid === node.gid ? proof.name : `group ${node.gid}`);
  return {
    label: record.label, machine, group: [...new Set(groups)].join(", "),
    folders: folders.map(({ path, node, after }) => ({ path, before: rwx(node.mode), after: rwx(after) })),
  };
}

export async function preparePrivate(client, record, rel, identity) {
  checkNames(rel);
  const landing = await target(client, record.path, rel);
  checkLanding(record.path, landing);
  // A final link to the shown root must never select its parent outside the grant.
  if (landing === record.path) throw refused("PermissionDenied", "shared-path");
  const dir = posix.dirname(landing);
  const paths = ancestry(dir);
  const nodes = await Promise.all(paths.map((path) => client.inspect(path)));
  return { ...planPrivate(nodes, paths, identity), dir, identity, client };
}

export async function finishPrivate(client, plan) {
  const { identity, dir, folders } = plan;
  // A new connection has not proved the identity that the owner approved.
  if (client !== plan.client) return { error: "Interrupted" };
  const result = await applyPrivate(client, folders);
  if (result.repair) return { repair: result.repair, path: folders[0].path };
  const refusal = await chainRefusal(client, { ...identity, dir });
  // MC18: the answer says what was done (changed of `of`) and, on a refusal, where it stopped.
  const { changed, of, stopped } = result;
  return refusal ? { ...refusal, changed, of, stopped } : { ok: true, private: true, changed, of };
}

export function cannotRepair(repair) {
  const { wireCode, why } = refused("PermissionDenied", "cannot-repair", repair);
  return { error: wireCode, why, repair };
}
