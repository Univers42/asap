// Which folders are the owner's workspaces (groot ADR 0092). The list lives in the app's own
// data folder, never in a workspace: a synced folder carries pages, not machine-local paths.
// A new workspace is a new folder under `base` (default ~/Documents/ASAP). A folder the owner
// opened from "This computer" is attached instead (ADR 0100): served by externalPages.mjs rules,
// and detaching it only forgets it.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename, isAbsolute, join, relative } from "node:path";
import { openWorkspace } from "./pageFiles.mjs";
import { watchWorkspace } from "./workspaceWatch.mjs";
import { portableName, uniqueName, writePage } from "./workspaceFs.mjs";
import { countTree, externalRules } from "./externalPages.mjs";

// One realpath form everywhere, the OS's own: on Windows the JS form keeps an 8.3 short name
// (RUNNER~1) that the promise form expands, and two spellings of one folder never compare equal.
const realOr = (dir) => { try { return realpathSync.native(dir); } catch { return dir; } };
const within = (inner, outer) => { const rel = relative(outer, inner); return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)); };
const overlaps = (a, b) => within(a, b) || within(b, a);
// LF46 / LF18: an attached folder is served only while its path still resolves to itself.
const isGone = (w) => w.external === true && (() => { try { return realpathSync.native(w.dir) !== w.dir; } catch { return true; } })();

// confirmTrashFolder({name, count}) => Promise<boolean>: the owner's yes before a page's folder of
// pages goes to the Trash with it in an attached folder (ADR 0100 LF44). `firstBase` is where the
// workspace made on a first start goes: on macOS the app passes ~/ASAP, because reading or writing
// ~/Documents raises the system's privacy prompt before the owner did anything, and main blocked
// on it ("router is not answering", asap #254). A workspace the owner creates still goes to `base`.
export function openRegistry({ configPath, base, firstBase = base, ownerId, codec, trash, confirmTrashFolder = async () => false }) {
  let config;
  try { config = JSON.parse(readFileSync(configPath, "utf8")); } catch (e) {
    if (e.code !== "ENOENT") throw e;
    config = { ownerId: ownerId ?? randomUUID(), ownerName: "Owner", workspaces: [] };
  }
  const save = () => { mkdirSync(join(configPath, ".."), { recursive: true }); writePage(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 }); };
  const stores = new Map();
  const watchers = new Map();
  let onPagesChanged = null;
  function startWatch(w) {
    if (!onPagesChanged || watchers.has(w.id) || isGone(w)) return;
    watchers.set(w.id, watchWorkspace({ root: w.dir, store: registry.store(w.id), onChange: (c) => onPagesChanged({ workspaceId: w.id, ...c }) }));
  }
  // The renderer reloads its workspace list on this (LF40, LF46). A detach names no page ids: the
  // pages leave with the workspace, and their ids would only invite a lookup in a store now gone.
  const membershipChanged = (workspaceId, membership) => onPagesChanged?.({ workspaceId, changed: [], removed: [], membership });

  function asWorkspace(w) {
    return { _id: w.id, id: w.id, name: w.name, slug: w.slug, ownerId: config.ownerId, plan: "local",
      settings: { localFolder: w.dir, plan: "local", ...(w.external ? { external: true, rootId: w.rootId, missing: isGone(w) } : {}) }, role: "owner", permissions: ["*"], createdAt: w.createdAt, updatedAt: w.createdAt };
  }

  const attachedFrom = (rootId) => config.workspaces.filter((w) => w.external === true && w.rootId === rootId);

  function openStore(w) {
    const external = w.external ? externalRules({ root: w.dir, workspaceId: w.id, codec, confirmTrashFolder }) : null;
    return openWorkspace({ root: w.dir, workspaceId: w.id, ownerId: config.ownerId, codec, trash, external });
  }

  // An attached folder may not overlap any workspace: two stores would serve the same file.
  function overlapRefusal(real) {
    const hit = config.workspaces.find((w) => overlaps(w.external ? w.dir : realOr(w.dir), real));
    return hit ? Object.assign(new Error(`overlaps the workspace "${hit.name}"`), { code: "EOVERLAP" }) : null;
  }

  const registry = {
    ownerId: config.ownerId,
    ownerName: config.ownerName,
    list: () => config.workspaces.map(asWorkspace),

    create({ name, slug } = {}, under = base) {
      const label = String(name ?? "").trim() || "My workspace";
      mkdirSync(under, { recursive: true });
      const dir = join(under, uniqueName(portableName(label), "", readdirSync(under)));
      mkdirSync(dir, { recursive: true });
      const w = { id: randomUUID(), name: label, slug: slug || portableName(label).toLowerCase().replace(/\s+/g, "-"), dir, createdAt: new Date().toISOString() };
      config.workspaces.push(w);
      save();
      startWatch(w);
      return asWorkspace(w);
    },

    // LF40/LF41: dir is a folder the owner said yes to; counted without blocking main (async
    // reads), refused past the cap or on any overlap, and nothing in it is written.
    async attach({ dir, name, rootId }) {
      const real = await realpath(dir);
      const early = overlapRefusal(real);
      if (early) throw early;
      await countTree(real);
      const late = overlapRefusal(real);
      if (late) throw late;
      const label = String(name ?? "").trim() || basename(real);
      const w = { id: randomUUID(), name: label, slug: portableName(label).toLowerCase().replace(/\s+/g, "-"), dir: real, createdAt: new Date().toISOString(), external: true, rootId };
      config.workspaces.push(w);
      save();
      startWatch(w);
      membershipChanged(w.id, "attached");
      return asWorkspace(w);
    },

    // LF46: forgets an attached folder (record, store, watcher); its files are never touched.
    // The app's own workspaces are not detached: false.
    detach(workspaceId) {
      const w = config.workspaces.find((x) => x.id === workspaceId && x.external === true);
      if (!w) return false;
      watchers.get(w.id)?.close();
      watchers.delete(w.id);
      stores.delete(w.id);
      config.workspaces = config.workspaces.filter((x) => x !== w);
      save();
      membershipChanged(w.id, "detached");
      return true;
    },

    forRoot: (rootId) => { const w = attachedFrom(rootId)[0]; return w ? asWorkspace(w) : null; },
    detachRoot: (rootId) => attachedFrom(rootId).map((w) => w.id).filter((id) => registry.detach(id)),
    pageIdOf: (workspaceId, rel) => registry.store(workspaceId)?.idOf(rel) ?? null,

    store(workspaceId) {
      const w = config.workspaces.find((x) => x.id === workspaceId);
      if (!w || isGone(w)) return null;
      if (!stores.has(w.id)) stores.set(w.id, openStore(w));
      return stores.get(w.id);
    },

    stores: () => config.workspaces.map((w) => registry.store(w.id)).filter(Boolean),

    // listener({workspaceId, changed, removed}) for pages changed on disk by anything but the app,
    // and with membership "attached" | "detached" when an attached folder joins or leaves the list.
    watch(listener) {
      onPagesChanged = listener;
      config.workspaces.forEach(startWatch);
      return () => { for (const w of watchers.values()) w.close(); watchers.clear(); onPagesChanged = null; };
    },
  };
  if (config.workspaces.length === 0) registry.create({ name: "My workspace" }, firstBase);
  return registry;
}
