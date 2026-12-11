// System → App → databases, derived on every read (Systems & data P1, DESIGN §2 "Rules"). The
// owner's pick (systemId) wins; otherwise the address decides: a file or a loopback address is
// This computer, a host a stored system names is that system, any other host is a numbered
// server. A group carries id, label and kind, never a host (F10). Apps group only for the kinds
// P1 has a source for (native, manual); a compose or container app waits for Docker (P2).
// Caveat: hosts are compared as written, so one server reached by two spellings (fd12::7 and
// fd12:0::7, or a name and its address) splits into two groups (over-splits, never merges).
import { classifyReach, bareHost } from "./reach.mjs";

export const LOCAL_SYSTEM = Object.freeze({ id: "local", label: "This computer", kind: "local" });
const UNSORTED = Object.freeze({ id: "unsorted", label: "Unsorted", kind: "address" });
const ON_THIS_COMPUTER = new Set(["file", "loopback", "docker-published"]);
const APP_KINDS = new Set(["native", "manual"]);

const face = (system) => ({ id: system.id, label: system.label, kind: system.kind });

function appOf(mount) {
  const { kind, name } = mount.app ?? {};
  const trimmed = typeof name === "string" ? name.trim() : "";
  return APP_KINDS.has(kind) && trimmed && trimmed.length <= 80 ? { kind, name: trimmed } : null;
}

// A systemId that names no stored system (deleted while an attach waited) falls through to the
// address, so a mount is never lost from the list.
function placer(systems) {
  const byId = new Map(systems.map((s) => [s.id, face(s)]));
  const byHost = new Map(systems.filter((s) => s.address?.host).map((s) => [bareHost(s.address.host), face(s)]));
  const servers = new Map();
  return (mount, reach) => {
    if (mount.systemId === LOCAL_SYSTEM.id) return LOCAL_SYSTEM;
    if (byId.has(mount.systemId)) return byId.get(mount.systemId);
    if (ON_THIS_COMPUTER.has(reach)) return LOCAL_SYSTEM;
    if (reach === "unknown") return UNSORTED;
    const host = bareHost(mount.host);
    if (byHost.has(host)) return byHost.get(host);
    if (!servers.has(host)) servers.set(host, { id: `derived:${mount.id}`, label: `Server ${servers.size + 1}`, kind: "address" });
    return servers.get(host);
  };
}

// One {system, app, reach} per mount, in the mounts' order.
export function placeMounts(mounts, systems, publishedPorts) {
  const place = placer(systems);
  return mounts.map((mount) => {
    const reach = classifyReach(mount, publishedPorts);
    return { system: place(mount, reach), app: appOf(mount), reach };
  });
}

const appKey = (app) => (app ? `${app.kind}\0${app.name}` : "");

// This computer first, then every stored system (an empty one still gets its card), then the
// derived groups in the order their first mount appears.
export function groupMounts(mounts, systems, publishedPorts) {
  const groups = new Map([[LOCAL_SYSTEM.id, { system: LOCAL_SYSTEM, apps: [] }]]);
  for (const system of systems) groups.set(system.id, { system: face(system), apps: [] });
  placeMounts(mounts, systems, publishedPorts).forEach(({ system, app }, i) => {
    if (!groups.has(system.id)) groups.set(system.id, { system, apps: [] });
    const { apps } = groups.get(system.id);
    let entry = apps.find((a) => appKey(a.app) === appKey(app));
    if (!entry) apps.push(entry = { app, mounts: [] });
    entry.mounts.push(mounts[i]);
  });
  return [...groups.values()];
}
