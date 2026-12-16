// The bridge's page graph (GET /api/graph/pages, osionos scripts/bridge-graph.mjs) over the
// workspace folders: a node per page, its folder as the parent edge, its inline [[page:]]
// mentions as links, and the relation and tag properties the builder reads off each row. The
// rows are the bridge's osionos_pages columns. The records of attached databases are not pages,
// so they are not in it.

export const pageRow = (p) => ({ id: p._id, title: p.title ?? "", icon: p.icon ?? null, cover: p.cover ?? null, surface: p.surface ?? null, visibility: p.visibility, database_id: p.databaseId ?? null, parent_page_id: p.parentPageId ?? null, created_at: p.createdAt ?? null, updated_at: p.updatedAt, archived_at: p.archivedAt ?? null });
const graphRow = (p) => ({ ...pageRow(p), owner_id: p.ownerId, workspace_id: p.workspaceId, properties: p.properties });

// One answer carries this many mentions at most and says `truncated` past that (ruling
// embedded-brain-board EB2): 20 000 pages, the rows ceiling, of 5 mentions each.
export const MAX_GRAPH_LINKS = 100_000;

export function pageGraph(stores, pagesToGraph, maxLinks = MAX_GRAPH_LINKS) {
  let links = [];
  for (const store of stores) links = links.concat(store.links(maxLinks + 1 - links.length));
  const graph = pagesToGraph(stores.flatMap((s) => s.list().map(graphRow)), links.slice(0, maxLinks));
  return links.length > maxLinks ? { ...graph, truncated: true } : graph;
}

// Building one answer costs main 238 ms (p50; 291 ms max) at 20 000 pages of 5 mentions, for
// 20 MB of JSON, over the 100 ms a call on main may take (EB3; test/bench/graph-bench.mjs,
// 2026-12-16; 14 ms and 1.5 MB at 1 500 pages). So the answer's text is kept while the pages it
// was built from are the same: a repeated ask then costs 7 ms p95 at that ceiling.
// Caveat: "the same" is the identity of each store's list() array, which a store replaces on any
// page change (pageFiles.mjs `listed`). The first ask after a change still pays the build, and a
// change the folder watcher has not delivered yet is not in the answer, as it is not in
// /api/pages/all. The text is dropped KEEP_MS after the last ask, so a closed Second Brain holds
// nothing; within that time it is held whole (20 MB at the ceiling).
const KEEP_MS = 30_000;

export function graphAnswers(pagesToGraph, { keepMs = KEEP_MS } = {}) {
  let held = null;
  let timer = null;
  return (stores) => {
    const lists = stores.map((s) => s.list());
    const same = held !== null && held.lists.length === lists.length && lists.every((list, i) => list === held.lists[i]);
    if (!same) held = { lists, text: JSON.stringify(pageGraph(stores, pagesToGraph)) };
    clearTimeout(timer);
    timer = setTimeout(() => { held = null; }, keepMs);
    timer.unref?.();
    return held.text;
  };
}
