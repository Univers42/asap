// The folders ASAP Local's Explorer may read (groot ADR 0098). The Connector's root store keeps the
// list; this adds the refusals only the desktop knows (LF14: its bundle, its data, the workspaces,
// the OS), re-checked on every use, keeps a root that went missing in view instead of dropping it
// (LF18), and labels roots without their absolute path, which never reaches the page (LF25). A root
// is read-only until its record says `allowEdits`, which only the owner's yes in main's own box
// sets (ADR 0099, LF32-LF34); removing a root deletes the record, so adding it again starts read-only.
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

export function openHostRoots({ userData, home, appPaths = [], workspaceDirs = () => [], asapDir = path.join(home, "Documents", "ASAP") }) {
  const file = path.join(userData, "files-edition", "folders.json");
  const store = createRootStore({ file, home, nodeHome: userData });

  async function refusal(real) {
    const nodeRefusal = await rootRefusal(real, { home, nodeHome: userData });
    if (nodeRefusal) return nodeRefusal;
    const [realHome, realTemp] = await Promise.all([realOr(home), realOr(os.tmpdir())]);
    const owned = await Promise.all([...appPaths, asapDir, ...(await workspaceDirs())].map(realOr));
    if (owned.some((dir) => touches(dir, real))) return "ASAP's own folder";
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
    return { missing: false, refused: Boolean(await refusal(now)) };
  }

  async function list() {
    return Promise.all((await records()).map(async (record) => {
      const { missing, refused } = await state(record);
      const entry = { id: record.id, label: await label(record.realpath), missing, allowEdits: record.allowEdits === true };
      return refused ? { ...entry, refused: true } : entry;
    }));
  }

  // The served root as it is on disk now, read fresh on every call (LF34), or null.
  async function access(id) {
    if (typeof id !== "string" || !ROOT_ID.test(id)) return null;
    const record = (await records()).find((candidate) => candidate.id === id);
    if (!record) return null;
    const { missing, refused } = await state(record);
    return missing || refused ? null : { real: record.realpath, allowEdits: record.allowEdits === true };
  }

  const resolve = async (id) => (await access(id))?.real ?? null;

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

  const remove = (id) => serial(() => store.remove(id, FILES_ORIGIN));

  const allowEdits = (id) => serial(async () => {
    const parsed = await readFile(file, "utf8").then(JSON.parse).catch(() => null);
    const record = Array.isArray(parsed?.roots) && parsed.roots.find((candidate) => candidate?.id === id && candidate.appOrigin === FILES_ORIGIN);
    if (!record) throw fsFail("PermissionDenied");
    record.allowEdits = true;
    const temp = path.join(path.dirname(file), `.roots.${randomBytes(6).toString("hex")}.tmp`);
    await writeFile(temp, `${JSON.stringify(parsed, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    await rename(temp, file);
  });

  return { list, resolve, access, describe, add, remove, allowEdits };
}
