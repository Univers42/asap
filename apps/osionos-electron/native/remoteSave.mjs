// A machine folder's save, create and new folder (groot ruling machines-writes MW7–MW12, MW14), the
// SFTP twin of fs-save: a replace writes an EXCL temp beside the file's REALPATH and swaps it in with
// posix-rename; a create links or plainly RENAMEs its temp onto a name that must stay free, so it never
// replaces anything. `machine` is { client, root, uid }: a link's client, the stored root realpath and
// the uid learned for that link (MW5). Every refusal is thrown as a wire error, `why` set where the
// contract names one.
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { FS_LIMITS } from "./.generated/hostfs/fs-wire.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { touchesGit } from "./hostFsWrites.mjs";
import { target } from "./remoteFsOps.mjs";
import { isWritableName, tempName } from "./remoteNames.mjs";
import { chainRefusal, refused } from "./remoteTrust.mjs";

const NEW_FILE_MODE = 0o644;
const NEW_FOLDER_MODE = 0o755;
const PERMISSION_BITS = 0o777;

// Cleanup after a failure: the first failure is the one the user is told, so a second one here
// (the link already gone) must not replace it.
async function quietly(work) {
  try {
    await work();
  } catch {
    /* the original failure is reported */
  }
}

async function inspectOrNull(client, path) {
  try {
    return await client.inspect(path);
  } catch (error) {
    if (error?.wireCode === "NotFound") return null;
    throw fsFail(error);
  }
}

// MW12: every name is checked before a single request, so a bad one costs the server nothing.
function checkNames(rel) {
  if (typeof rel !== "string" || rel === "" || !rel.split("/").every(isWritableName)) throw refused("Unsupported", "name");
  if (touchesGit(rel)) throw refused("PermissionDenied", "git");
}

function checkLanding(root, path) {
  if (touchesGit(path === root ? "" : path.slice(root.length + 1))) throw refused("PermissionDenied", "git");
}

async function checkChain(machine, dir) {
  const chain = await chainRefusal(machine.client, { uid: machine.uid, dir });
  if (chain) throw refused(chain.error, chain.why);
}

// Caveat: statvfs is a hint (F12): quota and reserved blocks make it over-report, and a server
// without the extension or failing it is not asked again; the per-WRITE status stays the real test.
async function freeOrNull(client, dir) {
  try {
    return await client.freeBytes(dir);
  } catch {
    return null;
  }
}

async function checkRoom(client, dir, size) {
  const free = await freeOrNull(client, dir);
  if (free !== null && free < size) throw fsFail("NoSpace");
}

// MW11: a STATUS 4 says nothing the user can act on, so it is read again against the folder:
// gone → NotFound, too full → NoSpace, anything else → Interrupted. A named status passes through.
async function explained(client, { dir, size }, error) {
  const failure = fsFail(error);
  if (failure.wireCode !== "Io") return failure;
  if (!(await inspectOrNull(client, dir).catch(() => null))) return fsFail("NotFound");
  const free = await freeOrNull(client, dir);
  return fsFail(free !== null && free < size ? "NoSpace" : "Interrupted");
}

// The temp is opened EXCL at 0o600 (MW8, MW9) and only takes its final mode once every byte is in.
// Caveat: a server without fsync@openssh.com is not asked to flush; a crash right after the swap can
// leave the new name over bytes still in its page cache (named residual, MW11).
async function writeTemp(machine, { dir, bytes, mode }) {
  const { client } = machine;
  const at = `${dir}/${tempName()}`;
  const handle = await client.createExclusive(at);
  const failed = async (error) => {
    await quietly(() => client.remove(at));
    return explained(client, { dir, size: bytes.length }, error);
  };
  try {
    await client.writeAll(handle, bytes);
    await client.setMode(handle, mode);
    await client.fsync(handle);
  } catch (error) {
    await quietly(() => client.closeHandle(handle));
    throw await failed(error);
  }
  try {
    await client.closeHandle(handle);
  } catch (error) {
    throw await failed(error);
  }
  return at;
}

// Caveat: the hash is checked, then the temp is swapped in: two steps, so a write by another
// program between them is replaced (named residual, as fs-save locally). The realpath-then-OPEN gap
// is bounded by MW6: only we or root can change a folder on the way.
async function matches(client, { real, node, expect }) {
  if (expect === "any") return true;
  if (node.size > FS_LIMITS.maxFileBytes) return false;
  const loaded = await client.read(real, 0, node.size);
  return createHash("sha256").update(loaded).digest("hex") === expect;
}

async function replaceFile(machine, { real, node, bytes, expect }) {
  const { client } = machine;
  if (node.kind === "dir") throw fsFail("IsADirectory");
  if (node.kind !== "file") throw fsFail("Unsupported");
  if (typeof expect !== "string") throw fsFail("Conflict");
  if (node.uid !== machine.uid) throw refused("ReadOnly", "not-yours");
  if (!(await client.advertised("posix-rename"))) throw refused("Unsupported", "no-atomic-replace");
  const dir = posix.dirname(real);
  await checkChain(machine, dir);
  if (!(await matches(client, { real, node, expect }))) throw fsFail("Conflict");
  await checkRoom(client, dir, bytes.length);
  // Caveat: a server that sends no permissions makes the file 0o644, the mode a new one gets.
  const temp = await writeTemp(machine, { dir, bytes, mode: (node.mode ?? NEW_FILE_MODE) & PERMISSION_BITS });
  try {
    // MW10: posix-rename replaces whatever is at the name, so it is only sent over a regular file.
    if ((await inspectOrNull(client, real))?.kind !== "file") throw fsFail("Conflict");
    await client.posixRename(temp, real);
  } catch (error) {
    await quietly(() => client.remove(temp));
    throw await explained(client, { dir, size: bytes.length }, error);
  }
}

// The landing of a new entry is its parent's REALPATH plus its own name, never the REALPATH of the
// name: a dangling link there must read as taken, not be written through. OpenSSH's REALPATH answers
// a missing last component with the joined path (measured, OpenSSH 9.6), so the parent is LSTATed.
async function landingOf(machine, rel) {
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

// A link (or a plain RENAME, which OpenSSH also does by link()) fails on a taken name, so a file that
// appears after the free-name check is never replaced: the failure reads as AlreadyExists.
async function createFile(machine, { rel, bytes }) {
  const { client } = machine;
  const { parent, landing } = await landingOf(machine, rel);
  if (await inspectOrNull(client, landing)) throw fsFail("AlreadyExists");
  await checkRoom(client, parent, bytes.length);
  const temp = await writeTemp(machine, { dir: parent, bytes, mode: NEW_FILE_MODE });
  const linked = await client.advertised("hardlink");
  try {
    await (linked ? client.hardlink(temp, landing) : client.rename(temp, landing));
  } catch (error) {
    await quietly(() => client.remove(temp));
    if (await inspectOrNull(client, landing).catch(() => null)) throw fsFail("AlreadyExists");
    throw await explained(client, { dir: parent, size: bytes.length }, error);
  }
  // Caveat: a temp the server will not remove after the link stays, hidden by its name (MW20).
  if (linked) await quietly(() => client.remove(temp));
}

/** Save `bytes` at root/rel as `options` ({ expect, create, overwrite }) asks; resolves the byte count. */
export async function saveFile(machine, { rel, bytes, options }) {
  checkNames(rel);
  const real = await target(machine.client, machine.root, rel);
  checkLanding(machine.root, real);
  const node = await inspectOrNull(machine.client, real);
  if (node) {
    if (options.overwrite !== true) throw fsFail("AlreadyExists");
    await replaceFile(machine, { real, node, bytes, expect: options.expect });
    return bytes.length;
  }
  if (options.create !== true) throw fsFail("NotFound");
  if (options.expect !== null && options.expect !== "any") throw fsFail("Conflict");
  await createFile(machine, { rel, bytes });
  return bytes.length;
}

/** A new folder at root/rel, 0o755 (MW9); a taken name is AlreadyExists. */
export async function makeFolder(machine, { rel }) {
  checkNames(rel);
  const { landing } = await landingOf(machine, rel);
  try {
    await machine.client.mkdir(landing, NEW_FOLDER_MODE);
  } catch (error) {
    if (await inspectOrNull(machine.client, landing).catch(() => null)) throw fsFail("AlreadyExists");
    throw fsFail(error);
  }
}
