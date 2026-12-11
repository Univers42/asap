// The folders ASAP Local's Explorer may read (groot ADR 0098). The Connector's root store keeps the
// list; this adds the refusals only the desktop knows (LF14: its bundle, its data, the workspaces,
// the OS), re-checked on every use, keeps a root that went missing in view instead of dropping it
// (LF18), and labels roots without their absolute path, which never reaches the page (LF25).
import { mkdir, readFile, realpath } from "node:fs/promises";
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

  async function resolve(id) {
    if (typeof id !== "string" || !ROOT_ID.test(id)) return null;
    const record = (await records()).find((candidate) => candidate.id === id);
    if (!record) return null;
    const { missing, refused } = await state(record);
    return missing || refused ? null : record.realpath;
  }

  async function add(absolute) {
    const real = await realpath(absolute).catch((error) => { throw fsFail(error); });
    if (await refusal(real)) throw fsFail("PermissionDenied");
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const record = await store.add(real, FILES_ORIGIN);
    return { id: record.id, label: await label(record.realpath) };
  }

  const remove = (id) => store.remove(id, FILES_ORIGIN);

  return { list, resolve, add, remove };
}
