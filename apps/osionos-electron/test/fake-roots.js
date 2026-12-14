"use strict";
// The roots side of app://files as hostRoots answers it, shared by the host-fs suites. `refusals`
// stands in for hostRoots' LF39 overlap rules; `label` is how a suite names a root to the page.
const PICKED = "b".repeat(16);

function fakeRoots(dirs, { label = (id) => `~/${id.slice(0, 2)}` } = {}) {
  const map = new Map(Object.entries(dirs));
  // `held` are the roots made read-only (MW35); a root takes edits unless it is held. `edits` keeps
  // the suites' grant words: adding a root turns its edits on, deleting one makes it read-only.
  const held = new Set();
  const edits = { add: (id) => held.delete(id), delete: (id) => held.add(id), has: (id) => !held.has(id) };
  const refusals = new Map();
  // `claimed` stands in for the workspace folders hostRoots.claimedDirs adds to the roots (LF51).
  const claimed = [];
  const named = (id) => label(id, map.get(id));
  return {
    map, held, edits, refusals, claimed,
    list: async () => [...map.keys()].map((id) => ({ id, label: named(id), missing: false, allowEdits: edits.has(id) })),
    resolve: async (id) => map.get(id) ?? null,
    access: async (id) => (map.has(id) ? { real: map.get(id), allowEdits: edits.has(id) } : null),
    describe: async (id) => (map.has(id) ? { label: named(id), path: map.get(id), allowEdits: edits.has(id) } : null),
    allowEdits: async (id) => { held.delete(id); },
    makeReadOnly: async (id) => { held.add(id); },
    add: async (abs) => { map.set(PICKED, abs); return { id: PICKED, label: "~/picked" }; },
    remove: async (id) => map.delete(id),
    claimedDirs: async () => [...map.values(), ...claimed],
    workspaceRefusal: async (id) => (map.has(id) ? refusals.get(id) ?? null : "not a served folder"),
  };
}

module.exports = { fakeRoots };
