// What a machine folder must prove before it takes a write (groot ruling machines-writes MW5, MW6,
// MW13). SFTP v3 has no O_NOFOLLOW and no openat, so the only defence against another user on the
// server swapping a folder for a link between our REALPATH and our OPEN (F1) is that no folder on
// the way can be changed by anyone but us or root. Each check answers, never throws: a server that
// cannot be asked is a folder that stays read-only.
// Caveat: ruling A trusts g+w when /etc proves the group holds only us. SFTP cannot see
// POSIX ACLs (setfacl -m u:other:rwx can turn 755 into an accepted 775), /etc/gshadow
// members or newgrp passwords, setgid programs, or services and PAM handing out the gid.
// Shared mounts may map that gid elsewhere, as with uid. Membership changes wait for a
// fresh check or reconnect. Each needs root or owner action. macOS ACLs remain invisible
// even in the mode. On Linux chmod g-w also lowers the ACL mask. See
// research/rulings/machine-chain-private-group.md, A.
import { databases, evaluate, fileLimit, pam, protectedNode, sockets, sources, userDirs } from "./privateGroup.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { tempName } from "./remoteNames.mjs";

// The machine half of WRITES-CONTRACT's closed why set, each with the one code it travels with, so
// the frame words a refusal from a name and main never sends free text (mirrors W1's hostFsWhy).
// Why "Make private…" cannot repair a way (ADR 0116 B, MC16 MC23): its own closed set, carried only
// with "cannot-repair". "special" is a folder with setgid or sticky set: deliberate sharing, and the
// wire's permissions field never carries those bits, so it is left as it is.
export const REPAIRS = Object.freeze(["admin", "root", "other", "still-shared", "server", "special"]);

export const MACHINE_WHY = Object.freeze({
  os: "PermissionDenied", git: "PermissionDenied", "too-large": "TooLarge", "shared-path": "PermissionDenied", "not-yours": "ReadOnly",
  "unsafe-rename": "ReadOnly", "no-atomic-replace": "Unsupported", name: "Unsupported", "server-read-only": "ReadOnly",
  "cannot-repair": "PermissionDenied",
});

/** A wire error that carries the contract's `why`; a why outside the set, or with another code, is a bug here. */
export function refused(error, why, repair) {
  if (MACHINE_WHY[why] !== error || !Object.hasOwn(MACHINE_WHY, why)) throw new Error(`no such why for ${error}: ${why}`);
  if (why === "cannot-repair") {
    if (!REPAIRS.includes(repair)) throw new Error("unknown repair");
    return Object.assign(fsFail(error), { why, repair });
  }
  if (repair !== undefined) throw new Error("unexpected repair");
  return Object.assign(fsFail(error), { why });
}

const SHARED_PATH = Object.freeze({ error: "PermissionDenied", why: "shared-path" });
const WRITABLE_BY_OTHERS = 0o022;
const STICKY = 0o1000;

/** "/", "/a", "/a/b" … for an absolute "/a/b". */
export function ancestry(dir) {
  const parts = dir.split("/").filter(Boolean);
  return ["/", ...parts.map((_, at) => `/${parts.slice(0, at + 1).join("/")}`)];
}

export const isTrusted = (node, uid) => node.kind === "dir" && node.mode !== null && (node.uid === uid || node.uid === 0);

// A delete plan keeps only the uid. Bind the proof to this operation's LSTATs so
// a resumed walk uses the current link and no server attribute can supply a proof.
const linkGroup = Symbol("private group");

export function trustedClient(client, group) {
  if (!group) return client;
  return {
    ...client,
    [linkGroup]: group,
    async inspect(path) {
      return { ...await client.inspect(path), [linkGroup]: group };
    },
  };
}

export function othersCannotWrite(node, { group = null }) {
  return (node.mode & WRITABLE_BY_OTHERS) === 0 ||
    ((node.mode & 0o002) === 0 && group !== null && Number.isInteger(node.gid) && node.gid === group.gid);
}

export function isPrivateDir(node, trust) {
  if (typeof trust === "number") trust = { uid: trust, group: node[linkGroup] };
  return isTrusted(node, trust.uid) && othersCannotWrite(node, trust);
}

// A folder others may write into is safe only when it is sticky and the next one down is ours, so
// they cannot rename it away (/tmp/<ours>). The folder we write in is never let through that way:
// there the next component is the entry we are about to create, which no LSTAT can vouch for.
export function passes(node, next, trust) {
  const { uid } = trust;
  if (othersCannotWrite(node, trust)) return true;
  return (node.mode & STICKY) !== 0 && next !== undefined && next.uid === uid;
}

// Caveat: one LSTAT per folder, then the write's own requests; a swap between this check and the
// write's OPEN is still possible but only by us or root, the two owners the chain lets through.
/** null when every folder from "/" to `dir` is ours or root's and no one else can change it. */
export async function chainRefusal(client, trust) {
  const { uid, dir } = trust;
  trust = { group: client[linkGroup], ...trust };
  let nodes;
  try {
    nodes = await Promise.all(ancestry(dir).map((at) => client.inspect(at)));
  } catch {
    return SHARED_PATH;
  }
  for (let at = 0; at < nodes.length; at += 1) {
    if (!isTrusted(nodes[at], uid) || !passes(nodes[at], nodes[at + 1], trust)) return SHARED_PATH;
  }
  return null;
}

async function settled(work) {
  try {
    return { value: await work() };
  } catch {
    return null;
  }
}

// One EXCL temp in `dir`, closed; null when the server would not create it.
async function ownTemp(client, dir) {
  const at = `${dir}/${tempName()}`;
  const handle = await settled(() => client.createExclusive(at));
  if (!handle) return null;
  const owner = await settled(() => client.inspectHandle(handle.value));
  const closed = await settled(() => client.closeHandle(handle.value));
  return { at, uid: owner?.value?.uid, gid: owner?.value?.gid, closed: Boolean(closed) };
}

const removed = async (client, at) => Boolean(await settled(() => client.remove(at)));

/** Our uid on the server, from the owner of our own temp in `dir`; null when it cannot be learned and cleared again. */
export async function learnUid(client, dir, identity = {}) {
  const temp = await ownTemp(client, dir);
  if (!temp) return null;
  const gone = await removed(client, temp.at);
  if (!gone || !temp.closed || !Number.isInteger(temp.uid)) return null;
  identity.gid = temp.gid;
  return temp.uid;
}

/** MW13: a plain RENAME of one temp onto another fails with both still there; both are removed again. */
export async function renameRefusesTaken(client, dir) {
  const first = await ownTemp(client, dir);
  const second = first && (await ownTemp(client, dir));
  let refused = false;
  if (first && second && first.closed && second.closed) {
    refused = !(await settled(() => client.rename(first.at, second.at)));
    refused &&= Boolean(await settled(() => client.inspect(first.at))) && Boolean(await settled(() => client.inspect(second.at)));
  }
  const gone = await Promise.all([first, second].filter(Boolean).map((temp) => removed(client, temp.at)));
  return refused && gone.every(Boolean);
}

async function optional(work) {
  try {
    return await work();
  } catch (error) {
    if (error?.wireCode === "NotFound") return null;
    throw error;
  }
}

async function database(client, path) {
  const node = path === pam ? await optional(() => client.inspect(path)) : await client.inspect(path);
  if (path === pam && node === null) return null;
  if (!protectedNode(node, "file")) throw new Error();
  let length;
  const bytes = await client.readFile(path, {
    admit({ kind, size }) {
      length = size;
      return kind === "file" && Number.isSafeInteger(size) && size >= 0 && size <= fileLimit;
    },
  });
  // A short read could hide a second member near EOF.
  if (!bytes || bytes.length !== length) throw new Error();
  return { node, bytes };
}

async function evidenceFrom(client, identity, progress) {
  const nodes = {}, files = {}, listings = {};
  progress.step = 2;
  try {
    if (!Number.isInteger(identity.uid) || identity.uid <= 0) return { group: null, step: 1 };
    for (const path of ["/", "/etc"]) {
      nodes[path] = await client.inspect(path);
      if (!protectedNode(nodes[path], "dir")) return { group: null, step: progress.step };
    }
    await Promise.all(databases.map(async (path) => { files[path] = await database(client, path); }));
    progress.step = 5;
    if (sources(files["/etc/nsswitch.conf"].bytes.toString("utf8"))?.systemd) {
      progress.step = 6;
      await Promise.all(userDirs.map(async (path) => { listings[path] = await optional(() => client.list(path)); }));
      listings[sockets] = await client.list(sockets);
    }
    progress.step = 7;
    files[pam] = await database(client, pam);
    return evaluate({ ...identity, nodes, files, listings });
  } catch {
    return { group: null, step: progress.step };
  }
}

export async function readPrivateGroup(client, identity, log = console.warn) {
  // Caveat: leave room in the 10 s operation budget for MW6 and MW13. A slow
  // server may lose the private-group pass even when all its records are valid.
  const progress = {};
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ group: null, step: progress.step }), 3000);
  });
  const { group, step } = await Promise.race([evidenceFrom(client, identity, progress), deadline]);
  clearTimeout(timer);
  if (!group) await settled(() => log(`Private group proof failed at step ${step}`));
  return group;
}
