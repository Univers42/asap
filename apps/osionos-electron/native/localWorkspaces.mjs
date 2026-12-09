// Which folders are the owner's workspaces (groot ADR 0092). The list lives in the app's own
// data folder, never in a workspace: a synced folder carries pages, not machine-local paths.
// A new workspace is a new folder under `base` (default ~/Documents/ASAP).
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { openWorkspace } from "./pageFiles.mjs";
import { portableName, uniqueName, writePage } from "./workspaceFs.mjs";

export function openRegistry({ configPath, base, ownerId, codec, trash }) {
  let config;
  try { config = JSON.parse(readFileSync(configPath, "utf8")); } catch (e) {
    if (e.code !== "ENOENT") throw e;
    config = { ownerId: ownerId ?? randomUUID(), ownerName: "Owner", workspaces: [] };
  }
  const save = () => { mkdirSync(join(configPath, ".."), { recursive: true }); writePage(configPath, `${JSON.stringify(config, null, 2)}\n`); };
  const stores = new Map();

  function asWorkspace(w) {
    return { _id: w.id, id: w.id, name: w.name, slug: w.slug, ownerId: config.ownerId, plan: "local",
      settings: { localFolder: w.dir }, role: "owner", permissions: ["*"], createdAt: w.createdAt, updatedAt: w.createdAt };
  }

  const registry = {
    ownerId: config.ownerId,
    ownerName: config.ownerName,
    list: () => config.workspaces.map(asWorkspace),

    create({ name, slug } = {}) {
      const label = String(name ?? "").trim() || "My workspace";
      mkdirSync(base, { recursive: true });
      const dir = join(base, uniqueName(portableName(label), "", readdirSync(base)));
      mkdirSync(dir, { recursive: true });
      const w = { id: randomUUID(), name: label, slug: slug || portableName(label).toLowerCase().replace(/\s+/g, "-"), dir, createdAt: new Date().toISOString() };
      config.workspaces.push(w);
      save();
      return asWorkspace(w);
    },

    store(workspaceId) {
      const w = config.workspaces.find((x) => x.id === workspaceId);
      if (!w) return null;
      if (!stores.has(w.id)) stores.set(w.id, openWorkspace({ root: w.dir, workspaceId: w.id, ownerId: config.ownerId, codec, trash }));
      return stores.get(w.id);
    },

    stores: () => config.workspaces.map((w) => registry.store(w.id)),
  };
  if (config.workspaces.length === 0) registry.create({ name: "My workspace" });
  return registry;
}
