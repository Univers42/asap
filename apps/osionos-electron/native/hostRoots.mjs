// The folders ASAP Local's Explorer may read (groot ADR 0098). The Connector's root store keeps the
// list; this adds the refusals only the desktop knows (LF14: its bundle, its data, the workspaces,
// the OS), re-checked on every use, keeps a root that went missing in view instead of dropping it
// (LF18), and labels roots without their absolute path, which never reaches the page (LF25). A root
// takes edits unless its record says `readOnly: true` (ADR 0099 amendment, MW35): Make read-only sets
// it without a box, and only the owner's yes in main's own box clears it (MW38, MW39). The old
// `allowEdits` field is ignored and dropped on the next rewrite; removing a root deletes the record,
// so adding it again starts editable.
import { randomBytes } from "node:crypto";
import { mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRootStore } from "./.generated/hostfs/fs-roots.mjs";
import { isInside, rootRefusal } from "./.generated/hostfs/fs-confine.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";

export const FILES_ORIGIN = "app://files";
const ROOT_ID = /^[a-f0-9]{16}$/;

// Caveat: a folder inside one of these is refused, except under the user's temp folder (macOS keeps
// it in /private/var) or the home folder (Silverblue keeps it in /var/home). A system folder at a
// path not listed here, e.g. /opt or /srv, is accepted.
const SYSTEM_DIRS = ["/etc", "/usr", "/bin", "/sbin", "/lib", "/var", "/boot", "/proc", "/sys", "/dev", "/System", "/Library", "/Applications"];

const realOr = (dir) => realpath(dir).catch(() => path.resolve(dir));
const touches = (a, b) => isInside(a, b) || isInside(b, a);
// A workspace folder is a bare path (ASAP's own workspaces) or the record of one attached from a root.
const spaceOf = (entry) => (typeof entry === "string" ? { dir: entry, rootId: null } : entry);
const editable = (record) => record.readOnly !== true;

// isTaken: a root id another store already holds (a machine's folders), so one id names one kind.
export function openHostRoots({ userData, home, appPaths = [], workspaceDirs = () => [], asapDir = path.join(home, "Documents", "ASAP"), isTaken = () => false, newId = () => randomBytes(8).toString("hex") }) {
  const file = path.join(userData, "files-edition", "folders.json");
  const freeId = () => { for (;;) { const id = newId(); if (!isTaken(id)) return id; } };
  const store = createRootStore({ file, home, nodeHome: userData, newId: freeId });

  // LF39: the one overlap allowed is the single workspace attached from this root, at exactly its
  // realpath. A second workspace on the same folder (through a link, say) refuses it again.
  async function workspaceOverlap(real, rootId) {
    const spaces = (await workspaceDirs()).map(spaceOf);
    const reals = await Promise.all(spaces.map((space) => realOr(space.dir)));
    const hits = spaces.filter((space, index) => touches(reals[index], real));
    if (hits.length === 0) return false;
    const own = hits.length === 1 && rootId !== null && hits[0].rootId === rootId;
    return !(own && (await realOr(hits[0].dir)) === real);
  }

  async function refusal(real, rootId = null) {
    const nodeRefusal = await rootRefusal(real, { home, nodeHome: userData });
    if (nodeRefusal) return nodeRefusal;
    const [realHome, realTemp] = await Promise.all([realOr(home), realOr(os.tmpdir())]);
    const owned = await Promise.all([...appPaths, asapDir].map(realOr));
    if (owned.some((dir) => touches(dir, real))) return "ASAP's own folder";
    if (await workspaceOverlap(real, rootId)) return "a workspace";
    if (isInside(realHome, real) || isInside(realTemp, real)) return null;
    const system = await Promise.all(SYSTEM_DIRS.map(realOr));
    return system.some((dir) => isInside(dir, real)) ? "a system folder" : null;
  }

  // The raw records, not store.list(): that one drops a root whose path went missing (LF18).
  async function records() {
    const text = await readFile(file, "utf8").catch(() => null);
    let parsed = null;
    try { parsed = text === null ? null : JSON.parse(text); } catch { parsed = null; }
    const all = Array.isArray(parsed?.roots) ? parsed.roots : [];
    return all.filter((record) => record && record.appOrigin === FILES_ORIGIN && ROOT_ID.test(record.id) && typeof record.realpath === "string");
  }

  async function label(real) {
    const rel = path.relative(await realOr(home), real);
    return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? `~/${rel.split(path.sep).join("/")}` : path.basename(real);
  }

  // A root is served only while its path still resolves to itself and nothing refuses it now.
  async function state(record) {
    const now = await realpath(record.realpath).catch(() => null);
    if (now !== record.realpath) return { missing: true, refused: false };
    return { missing: false, refused: Boolean(await refusal(now, record.id)) };
  }

  async function list() {
    return Promise.all((await records()).map(async (record) => {
      const { missing, refused } = await state(record);
      const entry = { id: record.id, label: await label(record.realpath), missing, allowEdits: editable(record) };
      return refused ? { ...entry, refused: true } : entry;
    }));
  }

  // The served root as it is on disk now, read fresh on every call (LF34), or null.
  async function access(id) {
    if (typeof id !== "string" || !ROOT_ID.test(id)) return null;
    const record = (await records()).find((candidate) => candidate.id === id);
    if (!record) return null;
    const { missing, refused } = await state(record);
    return missing || refused ? null : { real: record.realpath, allowEdits: editable(record) };
  }

  const resolve = async (id) => (await access(id))?.real ?? null;

  // R240: the first folder of the Explorer's order that is present and not refused, as on disk now.
  async function first() {
    for (const record of await records()) {
      const { missing, refused } = await state(record);
      if (!missing && !refused) return record.realpath;
    }
    return null;
  }

  /** What main's own box names: the label the page knows and the path only main may show (LF32). */
  async function describe(id) {
    const served = await access(id);
    return served ? { label: await label(served.real), path: served.real, allowEdits: served.allowEdits } : null;
  }

  // One change to the file at a time, the store's own included: a rewrite from a stale read would
  // bring a removed folder back or drop a new one.
  let chain = Promise.resolve();
  const serial = (task) => { const next = chain.then(task, task); chain = next.catch(() => {}); return next; };

  const add = (absolute) => serial(async () => {
    const real = await realpath(absolute).catch((error) => { throw fsFail(error); });
    if (await refusal(real)) throw fsFail("PermissionDenied");
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const record = await store.add(real, FILES_ORIGIN);
    return { id: record.id, label: await label(record.realpath) };
  });

  /** Why this root may not become a workspace now, or null (LF39): no exemption while attaching. */
  async function workspaceRefusal(id) {
    const all = await records();
    const record = all.find((candidate) => candidate.id === id);
    if (!record || (await state(record)).missing) return "not a served folder";
    const reason = await refusal(record.realpath);
    if (reason) return reason;
    const others = all.filter((other) => other.id !== id);
    return others.some((other) => touches(other.realpath, record.realpath)) ? "another root" : null;
  }

  /** Every root's realpath and every workspace folder, read fresh (LF51): what a move may not take or land on. */
  async function claimedDirs() {
    const spaces = (await workspaceDirs()).map(spaceOf);
    const dirs = await Promise.all(spaces.map((space) => realOr(space.dir)));
    return [...(await records()).map((record) => record.realpath), ...dirs];
  }

  const remove = (id) => serial(() => store.remove(id, FILES_ORIGIN));

  const setReadOnly = (id, readOnly) => serial(async () => {
    const parsed = await readFile(file, "utf8").then(JSON.parse).catch(() => null);
    const record = Array.isArray(parsed?.roots) && parsed.roots.find((candidate) => candidate?.id === id && candidate.appOrigin === FILES_ORIGIN);
    if (!record) throw fsFail("PermissionDenied");
    delete record.allowEdits;
    if (readOnly) record.readOnly = true;
    else delete record.readOnly;
    const temp = path.join(path.dirname(file), `.roots.${randomBytes(6).toString("hex")}.tmp`);
    await writeFile(temp, `${JSON.stringify(parsed, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    await rename(temp, file);
  });

  const allowEdits = (id) => setReadOnly(id, false);
  const makeReadOnly = (id) => setReadOnly(id, true);
  const ids = async () => (await records()).map((record) => record.id);

  return { list, resolve, first, access, describe, add, remove, allowEdits, makeReadOnly, workspaceRefusal, claimedDirs, ids };
}
