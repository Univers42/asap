// One workspace's whiteboard boards, kept in the workspace folder so they travel with it:
//   <workspace>/.whiteboards/<slug>.board.json   the board (title, rev, dates, scene)
//   <workspace>/.whiteboards/<slug>.png          its picture
// A dot folder: the page walker and the workspace's temp sweep skip it, so a board is owned by
// no page and never read as one (ruling embedded-brain-board EB13). What a board may hold is the
// app's own contract (osionos scripts/bridge-whiteboard-contract.mjs, bundled with the codec),
// so a board drawn here is one the bridge would take.
//
// A sync client or another machine writes these files too, so a file is checked whenever it is
// read, and the slug is the file's name, never anything inside it (EB20).
import { mkdir, open, readFile, readdir, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { renameRetrying, resolveInside } from "./workspaceFs.mjs";

export const BOARDS_DIR = ".whiteboards";
const BOARD_EXT = ".board.json";
// The page writer's own suffix: the folder watcher already ignores it by name.
const TEMP_EXT = ".asap-tmp";
// The board file is its scene plus a title, a rev and three dates.
const ENVELOPE_BYTES = 4096;
const isMissing = (error) => error?.code === "ENOENT";
const isoOr = (value, fallback) => (typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : fallback);
const statOrNull = (abs) => stat(abs).catch((error) => { if (isMissing(error)) return null; throw error; });

// Temp in the same folder, flushed, renamed over the target, then the folder flushed (POSIX):
// a save that is cut short leaves the board that was there, whole (EB24).
// The rename waits out a Windows reader holding the old board open (renameRetrying).
async function writeAtomic(abs, data) {
  const tmp = `${abs}.${process.pid}.${Date.now()}${TEMP_EXT}`;
  try {
    const handle = await open(tmp, "wx");
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally { await handle.close(); }
    await renameRetrying(tmp, abs);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
  if (process.platform === "win32") return;
  const folder = await open(dirname(abs), "r").catch(() => null);
  try { await folder?.sync(); } finally { await folder?.close(); }
}

// contract: the app's board contract. clock: () => Date.
export function openBoards({ root, contract, clock = () => new Date() }) {
  const dirPath = () => resolveInside(root, BOARDS_DIR);
  // The slug is checked before it is part of a path, and the path is then held inside the
  // workspace with no link on the way (EB21): a synced `.whiteboards` that is a link is refused.
  function pathOf(slug, ext = BOARD_EXT) {
    if (typeof slug !== "string" || !contract.SLUG.test(slug)) throw contract.refusal(400, "bad_slug", "That is not a board slug.");
    return resolveInside(root, `${BOARDS_DIR}/${slug}${ext}`);
  }
  const unreadable = (slug) => contract.refusal(422, "board_unreadable", `The file of board ${slug} is not a board this app can read; it was left as it is.`);

  // The row the contract's summaryOf reads, with the scene as an object. The picture's date is
  // the picture file's own, so a board whose picture did not sync says it has none.
  function rowOf(slug, text, info, picture) {
    let file;
    try { file = JSON.parse(text); } catch { throw unreadable(slug); }
    if (file?.type !== "asap-board" || file.version !== 1 || !Number.isSafeInteger(file.rev) || file.rev < 0) throw unreadable(slug);
    let scene; let title;
    try { scene = contract.sceneOf(file.scene); title = contract.titleOf(file.title); } catch { throw unreadable(slug); }
    const written = info.mtime.toISOString();
    return {
      slug, title, scene, ...contract.sceneColumns(scene), rev: file.rev,
      created_at: isoOr(file.createdAt, written), updated_at: isoOr(file.updatedAt, written),
      thumbnail_at: picture ? picture.mtime.toISOString() : null, deleted_at: isoOr(file.deletedAt, null),
    };
  }

  const fileOf = (row) => `${JSON.stringify({
    type: "asap-board", version: 1, title: row.title, rev: row.rev, createdAt: row.created_at, updatedAt: row.updated_at,
    deletedAt: row.deleted_at, scene: row.scene,
  })}\n`;

  // null when there is no such file. A file past the contract's scene cap is not read at all.
  async function read(slug) {
    const abs = pathOf(slug);
    const info = await statOrNull(abs);
    if (!info) return null;
    if (!info.isFile() || info.size > contract.MAX_SCENE_BYTES + ENVELOPE_BYTES) throw unreadable(slug);
    return rowOf(slug, await readFile(abs, "utf8"), info, await statOrNull(pathOf(slug, ".png")));
  }

  // Caveat: a summary is kept per board and read again only when the size or the modification
  // time of its file, or the time of its picture, changes. A file rewritten to the same size
  // within the filesystem's time step (1 s on some network shares) lists its old title and count
  // until its next save. Opening the board always reads the file. A file that is not a board is
  // left out of the list, and so is one that vanished.
  const summaries = new Map();
  async function summaryOf(slug) {
    const [info, picture] = await Promise.all([statOrNull(pathOf(slug)), statOrNull(pathOf(slug, ".png"))]);
    if (!info) { summaries.delete(slug); return null; }
    const stamp = `${info.size}:${info.mtimeMs}:${picture?.mtimeMs ?? ""}`;
    const kept = summaries.get(slug);
    if (kept?.stamp === stamp) return kept.row;
    let row = null;
    try {
      const full = await read(slug);
      if (full) { row = { ...full }; delete row.scene; }
    } catch (error) { if (error?.code !== "board_unreadable") throw error; }
    summaries.set(slug, { stamp, row });
    return row;
  }

  async function names() {
    try { return await readdir(dirPath()); } catch (error) { if (isMissing(error)) return []; throw error; }
  }

  // Newest first, as the bridge lists them.
  async function live() {
    const slugs = (await names()).filter((name) => name.endsWith(BOARD_EXT)).map((name) => name.slice(0, -BOARD_EXT.length)).filter((slug) => contract.SLUG.test(slug));
    const rows = [];
    for (const slug of slugs) {
      const row = await summaryOf(slug);
      if (row && !row.deleted_at) rows.push(row);
    }
    return rows.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  async function save(row) {
    await mkdir(dirPath(), { recursive: true });
    await writeAtomic(pathOf(row.slug), fileOf(row));
    return row;
  }

  return {
    read,
    has: async (slug) => (await statOrNull(pathOf(slug))) !== null,
    live,
    create(slug, title) {
      const now = clock().toISOString();
      const scene = JSON.parse(contract.EMPTY_SCENE);
      return save({ slug, title, scene, ...contract.sceneColumns(scene), rev: 0, created_at: now, updated_at: now, thumbnail_at: null, deleted_at: null });
    },
    // patch: the row's new fields; the save's own time is added here.
    replace: (row, patch) => save({ ...row, ...patch, updated_at: clock().toISOString() }),
    async putThumbnail(slug, png) {
      await mkdir(dirPath(), { recursive: true });
      await writeAtomic(pathOf(slug, ".png"), png);
    },
    async readThumbnail(slug) {
      try { return await readFile(pathOf(slug, ".png")); } catch (error) { if (isMissing(error)) return null; throw error; }
    },
    // Temps a killed save left behind (EB15): the workspace's own sweep does not enter a dot folder.
    async sweep() {
      const temps = (await names()).filter((name) => name.endsWith(TEMP_EXT));
      for (const name of temps) await rm(resolveInside(root, `${BOARDS_DIR}/${name}`), { force: true });
      return temps.length;
    },
  };
}
