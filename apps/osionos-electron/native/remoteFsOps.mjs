// A machine folder's reads over SFTP (ruling machines-ssh MS21, MS22, MS23), answering in fs-ops'
// shapes so the Explorer cannot tell the two apart. `client` is a link's sftpClient; every call here
// runs inside the link's run(), never on main's own fs limiter (MS9). Read-only: no op here sends a
// write, a create, a rename or a remove, and no SFTP opcode beyond the client's reads is used.
// Confinement mirrors fs-confine: the target is the server's REALPATH of root/rel, served only when
// it is the root or below it on a "/" boundary, and every later request names that resolved path.
import { posix } from "node:path";
import { FS_LIMITS, isFsRel } from "./.generated/hostfs/fs-wire.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { isLabel } from "./machineRoots.mjs";
import { remoteRefusal } from "./remoteWritable.mjs";
import { isOurTemp } from "./remoteNames.mjs";

// Caveat: past 64 symlinks in one listing the rest show as "symlink" (not opened in the Explorer)
// even when they point inside; it bounds one listing to 64 extra round trips. Under-reports only.
export const MAX_LINKS_PER_LIST = 64;
// MS22: a root is never one of these or inside one, whatever the home is. A machine whose home is
// itself under one (/root, /var/home/...) can add nothing; that is the strict side, ruled so.
const SYSTEM_DIRS = ["/etc", "/proc", "/sys", "/dev", "/root", "/var", "/usr"];

const inside = (root, path) => path === root || path.startsWith(root === "/" ? "/" : `${root}/`);
const joined = (root, rel) => (rel === "" ? root : `${root}/${rel}`);

async function real(client, path) {
  try { return await client.realpath(path); } catch (error) { throw fsFail(error); }
}

/** The resolved target of root/rel, or PermissionDenied when it leaves the root. */
export async function target(client, root, rel) {
  if (!isFsRel(rel)) throw fsFail("PermissionDenied");
  const resolved = await real(client, joined(root, rel));
  if (!inside(root, resolved)) throw fsFail("PermissionDenied");
  return resolved;
}

/** Whether the stored root is still a folder at exactly that realpath (MS21: not replaced by a link). */
export async function rootHolds(client, root) {
  try {
    return (await client.realpath(root)) === root && (await client.stat(root)).kind === "dir";
  } catch {
    return false;
  }
}

// fs-ops' linkKind: what a symlink points to when that is inside the root, else "symlink".
async function linkKind(client, root, path) {
  try {
    const resolved = await client.realpath(path);
    return inside(root, resolved) ? (await client.stat(resolved)).kind : "symlink";
  } catch {
    return "symlink";
  }
}

async function entriesOf(client, { root, dir, max, keep }) {
  let listed;
  try { listed = await client.list(dir); } catch (error) { throw fsFail(error); }
  let links = MAX_LINKS_PER_LIST;
  const entries = [];
  let truncated = listed.truncated;
  for (const entry of listed.entries) {
    // A save's or create's own temp is never shown (MW20); the grammar is ours alone.
    if (isOurTemp(entry.name)) continue;
    const isLink = entry.kind === "symlink" && links > 0;
    if (isLink) links -= 1;
    const kind = isLink ? await linkKind(client, root, `${dir}/${entry.name}`) : entry.kind;
    if (!keep(entry.name, kind)) continue;
    if (entries.length === max) { truncated = true; break; }
    entries.push({ name: entry.name, kind });
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { entries, truncated };
}

export async function list(client, root, { rel }) {
  return entriesOf(client, { root, dir: await target(client, root, rel), max: FS_LIMITS.maxListEntries, keep: () => true });
}

// Caveat: SFTP v3 times are whole seconds and some servers omit size or time; a missing one reads
// 0, so an editor's "changed on disk" check sees no change within the same second.
// Caveat: a chmod between stat and rename can go unseen. Root normally passes OS
// access checks, but the same SFTP owner rule applies to every link.
const shape = (info, linkUid) => ({
  kind: info.kind,
  size: info.size ?? 0,
  mtimeMs: Math.floor(info.mtimeMs ?? 0),
  readOnly: info.kind === "file" ? remoteRefusal(info, linkUid) !== null
    : typeof info.mode === "number" && (info.mode & 0o200) === 0,
});

async function statOf(client, path, linkUid) {
  try { return shape(await client.stat(path), linkUid); } catch (error) { throw fsFail(error); }
}

export async function stat(client, root, { rel }, linkUid = null) {
  return statOf(client, await target(client, root, rel), linkUid);
}

/** The folder a watch polls: resolved like list, and a folder (a file is NotADirectory). */
export async function watchDir(client, root, { rel }) {
  const dir = await target(client, root, rel);
  if ((await statOf(client, dir)).kind !== "dir") throw fsFail("NotADirectory");
  return dir;
}

// Caveat: SFTP v3 OPEN has no O_NOFOLLOW, so a file swapped for a link to outside the root between
// the REALPATH and the OPEN is read once. The window is one round trip; the answer is still
// bounded to 8 MiB, and the next op resolves the link and refuses it.
export async function read(client, root, { rel, offset, length }) {
  const path = await target(client, root, rel);
  const { kind, size, mtimeMs } = await statOf(client, path);
  if (kind === "dir") throw fsFail("IsADirectory");
  if (size > FS_LIMITS.maxFileBytes) throw fsFail("TooLarge");
  const want = Math.max(0, Math.min(length, size - offset));
  let data = Buffer.alloc(0);
  try { if (want > 0) data = await client.read(path, offset, want); } catch (error) { throw fsFail(error); }
  return { data: data.toString("base64"), size, mtimeMs };
}

const home = (client) => real(client, ".");

/** Folders only under the remote home (MS22), like fs-ops pick; `hidden` is not served. */
export async function pick(client, { rel, hidden }) {
  if (hidden) throw fsFail("Unsupported");
  const base = await home(client);
  const { entries, truncated } = await entriesOf(client, {
    root: base, dir: await target(client, base, rel), max: FS_LIMITS.maxPickEntries, keep: (name, kind) => kind === "dir" && !name.startsWith("."),
  });
  return { dirs: entries.map((entry) => entry.name), truncated };
}

/** `~/rel` inside the home, else the base name: never an absolute path (MS23). */
export function remoteLabel(base, path) {
  if (path !== base && inside(base, path)) return `~/${path.slice(base.length + 1)}`;
  return posix.basename(path) || "folder";
}

/** {path, label} of the folder `rel` names under the home, or PermissionDenied for a refused one. */
export async function addable(client, rel) {
  if (!isFsRel(rel)) throw fsFail("PermissionDenied");
  const base = await home(client);
  const path = await real(client, joined(base, rel));
  if ((await statOf(client, path)).kind !== "dir") throw fsFail("NotADirectory");
  const refused = inside(path, base) || inside(`${base}/.ssh`, path) || SYSTEM_DIRS.some((dir) => inside(dir, path));
  const label = remoteLabel(base, path);
  if (refused || !isLabel(label)) throw fsFail("PermissionDenied");
  return { path, label };
}
