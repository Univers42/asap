// A workspace's page search (localApi `GET /api/pages/search`): titles and Markdown bodies, read
// from the files themselves, so a hit is never older than the file on disk.
// Caveat: a linear scan of every page's title and Markdown body: fine for thousands of
// pages, not for 100 000 (the `.asap/` index is the upgrade, ADR 0092 Open).
export function searchPages({ entries, readFull, pageOf }, q, limit = 12) {
  const needle = String(q ?? "").trim().toLowerCase();
  if (!needle) return [];
  const hits = [];
  for (const entry of entries) {
    const full = readFull(entry);
    const page = pageOf(entry, full);
    const body = full.body ?? "";
    const at = body.toLowerCase().indexOf(needle);
    if (!String(page.title).toLowerCase().includes(needle) && at === -1) continue;
    hits.push(at === -1 ? page : { ...page, snippet: body.slice(Math.max(0, at - 40), at + needle.length + 40).replace(/\s+/g, " ").trim() });
    if (hits.length >= limit) break;
  }
  return hits;
}
