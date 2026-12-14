// The folders of a machine the Explorer shows (ruling machines-ssh MS18, MS23). One file,
// files-edition/machine-folders.json, sealed like systems.json and written whole through a temp
// file, so a crash leaves the old list. A record keeps the remote realpath for main and a label for
// the page; the page never sees the path. A record takes edits unless it holds readOnly: true
// (ruling machines-writes MW35): added so when the server refuses writes (MW37, with its why), or set
// by Make read-only. setAllowEdits stores the owner's choice (MW18); a write reads it back at commit.
import { randomBytes } from "node:crypto";
import { MAX_ROOTS } from "./.generated/hostfs/fs-roots.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import mounts from "../desktop-mounts.js";

const VERSION = 1;
const ROOT_ID = /^[a-f0-9]{16}$/;
// MS48: a label comes from the server's REALPATH answer, and the owner reads it in a box.
// MS57: at most 80 characters, validLabel's cap (desktop-mounts.js), so a server cannot fill the
// box with a name as long as an SFTP packet.
// Caveat: a real folder whose ~/path passes 80 characters is refused too (PermissionDenied); the
// owner adds a shallower folder instead.
const LABEL_MAX = 80;
export const isLabel = (label) => typeof label === "string" && label !== "" && label.length <= LABEL_MAX && !label.startsWith("/") && !mounts.hasHiddenCharacter(label);
// MW35: the legacy allowEdits field is dropped on read, so no save writes it again.
const current = ({ id, machine, path, label, readOnly, why }) => (readOnly === true
  ? { id, machine, path, label, readOnly: true, ...(typeof why === "string" ? { why } : {}) }
  : { id, machine, path, label });
const isRecord = (value) => value && ROOT_ID.test(value.id) && typeof value.machine === "string" && typeof value.path === "string" && isLabel(value.label);

export function openMachineRoots({ file, files, isTaken = async () => false, newId = () => randomBytes(8).toString("hex") }) {
  // null when the file cannot be trusted: a damaged or locked file is shown as empty and never
  // overwritten, so the owner's list survives a keychain that said no once.
  function read() {
    let sealed;
    try { sealed = files.read(file); } catch { return null; }
    if (sealed === null) return [];
    try {
      const parsed = JSON.parse(sealed.text);
      return parsed?.version === VERSION && Array.isArray(parsed.roots) ? parsed.roots.filter(isRecord).map(current) : null;
    } catch { return null; }
  }

  // Every file op asks find(); unsealing the file each time cost a keychain read per op (P1).
  // Caveat: only this store's own writes replace the kept list (a failed write drops it, and an
  // untrusted read is never kept). A change made to the file by another process (the owner
  // restoring a backup, a second app run on the same profile) is not seen until relaunch, and this
  // store's next write overwrites it with the kept list plus its own change.
  let kept = null;
  function load() {
    kept ??= read();
    return kept;
  }

  const loaded = () => load() ?? [];
  function save(roots) {
    kept = null;
    files.write(file, JSON.stringify({ version: VERSION, roots }));
    kept = roots;
  }
  const shown = (record) => ({ id: record.id, label: record.label });

  async function freshId(own) {
    for (;;) {
      const id = newId();
      if (ROOT_ID.test(id) && !own.has(id) && !(await isTaken(id))) return id;
    }
  }

  // Adds one at a time: the id check awaits the local store, and a second add between that check
  // and the write could take the same id or the same folder.
  let chain = Promise.resolve();
  const serial = (task) => { const next = chain.then(task, task); chain = next.catch(() => {}); return next; };

  const add = ({ machine, path, label, readOnly, why }) => serial(async () => {
    if (!isLabel(label) || typeof machine !== "string" || typeof path !== "string") throw fsFail("Io");
    const before = load();
    if (before === null) throw fsFail("Io");
    const existing = before.find((record) => record.machine === machine && record.path === path);
    if (existing) return shown(existing);
    const id = await freshId(new Set(before.map((record) => record.id)));
    // Read again: a remove during the await must not come back with this write.
    const roots = load();
    if (roots === null) throw fsFail("Io");
    if (roots.filter((record) => record.machine === machine).length >= MAX_ROOTS) throw fsFail("NoSpace");
    save([...roots, current({ id, machine, path, label, readOnly, why })]);
    return { id, label };
  });

  // Whether the record was found; an untrusted file is never rewritten (Io).
  const setAllowEdits = (id, allowed) => serial(async () => {
    const roots = load();
    if (roots === null) throw fsFail("Io");
    if (!roots.some((record) => record.id === id)) return false;
    save(roots.map((record) => (record.id === id ? current({ ...record, readOnly: allowed !== true, why: undefined }) : record)));
    return true;
  });

  // Returns the records it dropped.
  function drop(match) {
    const roots = load();
    if (roots === null) return [];
    const gone = roots.filter(match);
    if (gone.length > 0) save(roots.filter((record) => !match(record)));
    return gone;
  }

  return {
    has: (id) => loaded().some((record) => record.id === id),
    find: (id) => { const record = loaded().find((held) => held.id === id); return record ? { ...record } : null; },
    list: (machine) => loaded().filter((record) => record.machine === machine).map(shown),
    add,
    setAllowEdits,
    remove: (id) => drop((record) => record.id === id).length > 0,
    removeAllOf: (machine) => drop((record) => record.machine === machine),
  };
}
