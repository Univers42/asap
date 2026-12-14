// What a machine folder must prove before it takes a write (groot ruling machines-writes MW5, MW6,
// MW13). SFTP v3 has no O_NOFOLLOW and no openat, so the only defence against another user on the
// server swapping a folder for a link between our REALPATH and our OPEN (F1) is that no folder on
// the way can be changed by anyone but us or root. Each check answers, never throws: a server that
// cannot be asked is a folder that stays read-only.
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { tempName } from "./remoteNames.mjs";

const SHARED_PATH = Object.freeze({ error: "PermissionDenied", why: "shared-path" });

/** A wire error that carries the contract's `why` (WRITES-CONTRACT), so the answer can name the reason. */
export const refused = (error, why) => Object.assign(fsFail(error), { why });
const WRITABLE_BY_OTHERS = 0o022;
const STICKY = 0o1000;

/** "/", "/a", "/a/b" … for an absolute "/a/b". */
function ancestry(dir) {
  const parts = dir.split("/").filter(Boolean);
  return ["/", ...parts.map((_, at) => `/${parts.slice(0, at + 1).join("/")}`)];
}

const isTrusted = (node, uid) => node.kind === "dir" && node.mode !== null && (node.uid === uid || node.uid === 0);

// A folder others may write into is safe only when it is sticky and the next one down is ours, so
// they cannot rename it away (/tmp/<ours>). The folder we write in is never let through that way:
// there the next component is the entry we are about to create, which no LSTAT can vouch for.
function passes(node, next, uid) {
  if ((node.mode & WRITABLE_BY_OTHERS) === 0) return true;
  return (node.mode & STICKY) !== 0 && next !== undefined && next.uid === uid;
}

// Caveat: one LSTAT per folder, then the write's own requests; a swap between this check and the
// write's OPEN is still possible but only by us or root, the two owners the chain lets through.
/** null when every folder from "/" to `dir` is ours or root's and no one else can change it. */
export async function chainRefusal(client, { uid, dir }) {
  let nodes;
  try {
    nodes = await Promise.all(ancestry(dir).map((at) => client.inspect(at)));
  } catch {
    return SHARED_PATH;
  }
  for (let at = 0; at < nodes.length; at += 1) {
    if (!isTrusted(nodes[at], uid) || !passes(nodes[at], nodes[at + 1], uid)) return SHARED_PATH;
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
  return { at, uid: owner?.value.uid, closed: Boolean(closed) };
}

const removed = async (client, at) => Boolean(await settled(() => client.remove(at)));

/** Our uid on the server, from the owner of our own temp in `dir`; null when it cannot be learned and cleared again. */
export async function learnUid(client, dir) {
  const temp = await ownTemp(client, dir);
  if (!temp) return null;
  const gone = await removed(client, temp.at);
  return gone && temp.closed && Number.isInteger(temp.uid) ? temp.uid : null;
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
