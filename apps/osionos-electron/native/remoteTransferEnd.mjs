// A machine folder as one end of a copy or cut (groot ruling machines-writes MW21-MW32, MW15): the
// source is walked over the link before the box, the destination's temp is created EXCL, written at
// explicit offsets, set to 0644 and read back, then lands by a plain RENAME under a free name. A cut
// source on a machine is deleted for good (MW30): no Trash reaches over SFTP.
// Caveat: every request is its own link run, so a file's open handle spans runs; a reconnect between
// two chunks fails that copy (the temp is then removed when the link answers, else left as ours).
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { refusedFor } from "./hostFsWhy.mjs";
import { isPage } from "./hostFsEntryChecks.mjs";
import { target } from "./remoteFsOps.mjs";
import { checkChain, checkLanding, checkNames, inspectOrNull, quietly } from "./remoteLanding.mjs";
import { planDelete, walkOfDelete } from "./remoteDelete.mjs";
import { renamed } from "./remoteMoves.mjs";
import { tempName } from "./remoteNames.mjs";
import { freeOrNull } from "./remoteSave.mjs";
import { createWalk } from "./remoteWalk.mjs";
import { copyName } from "./transferPlace.mjs";

const CHUNK = 1 << 20;
// MW24: the same byte cap as a local walk; the entry cap is the machine walk's own (5000).
// Caveat: a machine tree over 5000 entries is refused as too-large even under the byte cap; a
// local walk has no such entry cap. Copy the tree in parts, or raise WALK_LIMITS in remoteWalk.
// Caveat: a machine source holding .git is refused whole (remoteWalk `git`) for a copy too, where a
// local copy skips .git and carries the rest. Copy it without .git from the machine's own shell.
const MAX_BYTES = 2 * 1024 ** 3;

// Caveat: a machine entry has no inode or birth time over SFTP v3, so its identity is its kind with
// size and mtime (a file) or mode (a folder): a file rewritten to the same size within the same
// second, or a folder replaced by one with the same mode, reads as unchanged.
const identityOf = (node) => (node.kind === "dir" ? `dir:${node.mode}` : `${node.kind}:${node.size}:${node.mtimeMs}`);

const at = (top, rel) => (rel === "" ? top : `${top}/${rel}`);

function itemsOf(walk) {
  const top = walk.entries[0];
  const skipped = { links: 0, specials: 0, git: 0, names: walk.counts.skipped };
  if (top.node.kind === "file") return { folder: false, items: [{ rel: "", kind: "file", size: top.node.size }], bytes: top.node.size, skipped };
  const items = [];
  let bytes = 0;
  for (const { path, node, depth } of walk.entries) {
    if (depth === 0) continue;
    if (node.kind === "symlink") skipped.links += 1;
    else if (node.kind !== "dir" && node.kind !== "file") skipped.specials += 1;
    else {
      items.push({ rel: path.slice(top.path.length + 1), kind: node.kind, size: node.kind === "file" ? node.size : 0 });
      bytes += node.kind === "file" ? node.size : 0;
    }
  }
  return { folder: true, items, bytes, skipped };
}

/** deps: store (machine roots), edits (remoteEdits: linked, reading, granted, machineOf, sensitiveRefusal). */
export function createMachineEnds({ store, edits }) {
  const recordOf = (rootId) => {
    const record = store.find(rootId);
    if (!record) throw fsFail("NotFound");
    return record;
  };

  // The entry at rel, found the way a read finds it: its parent's REALPATH inside the root, then LSTAT.
  async function found(client, record, rel) {
    checkNames(rel);
    const parentRel = posix.dirname(rel) === "." ? "" : posix.dirname(rel);
    const parent = await target(client, record.path, parentRel);
    const path = `${parent === "/" ? "" : parent}/${posix.basename(rel)}`;
    checkLanding(record.path, path);
    const node = await inspectOrNull(client, path);
    if (!node) throw fsFail("NotFound");
    if (node.kind === "symlink") throw refusedFor("link");
    if (node.kind !== "file" && node.kind !== "dir") throw fsFail("Unsupported");
    return { path, node };
  }

  async function walked(record, rel, cut) {
    if (cut) {
      const plan = await edits.linked(record, (client, uid) => planDelete({ client, root: record.path, uid }, { rel, recursive: true }));
      if (plan.node.kind === "symlink") throw refusedFor("link");
      const walk = walkOfDelete(plan);
      while (!(await edits.linked(record, (client) => walk.step(client))));
      return { path: plan.path, node: plan.node, walk };
    }
    const { path, node } = await edits.reading(record, (client) => found(client, record, rel));
    const walk = createWalk(path);
    while (!(await edits.reading(record, (client) => walk.step(client))));
    return { path, node, walk };
  }

  async function hashAt(record, path) {
    const hash = createHash("sha256");
    for (let offset = 0; ;) {
      const bytes = await edits.reading(record, (client) => client.read(path, offset, CHUNK));
      hash.update(bytes);
      offset += bytes.length;
      if (bytes.length < CHUNK) return hash.digest("hex");
    }
  }

  async function* chunksAt(record, path) {
    for (let offset = 0; ;) {
      const bytes = await edits.reading(record, (client) => client.read(path, offset, CHUNK));
      if (bytes.length > 0) yield bytes;
      offset += bytes.length;
      if (bytes.length < CHUNK) return;
    }
  }

  // MW30: each file still as copied is REMOVEd; one changed since is kept and named. Folders go
  // deepest first and only when empty, so a kept file keeps its folders.
  async function removed(record, { top, walk }, { digests, sourceRel }) {
    const kept = [];
    for (const [rel, digest] of digests) {
      const path = at(top, rel);
      if ((await hashAt(record, path).catch(() => null)) !== digest) kept.push(rel);
      else await edits.linked(record, (client) => client.remove(path));
    }
    const dirs = walk.entries.filter((entry) => entry.node.kind === "dir").reverse();
    for (const dir of dirs) await quietly(() => edits.linked(record, (client) => client.rmdir(dir.path)));
    return kept.map((rel) => (rel === "" ? sourceRel : posix.join(sourceRel, rel)));
  }

  async function source(rootId, rel, { cut }) {
    const record = recordOf(rootId);
    const { path, node, walk } = await walked(record, rel, cut);
    const listed = itemsOf(walk);
    if (listed.bytes > MAX_BYTES) throw refusedFor("too-large");
    const name = posix.basename(rel);
    return {
      ...listed, identity: identityOf(node), label: record.label, machineLabel: edits.machineOf(record),
      pages: isPage(name) || listed.items.some((item) => isPage(item.rel)),
      inTurn: (_rel, work) => work(),
      chunks: (itemRel) => chunksAt(record, at(path, itemRel)),
      beforeBox: () => undefined,
      remove: (done) => removed(record, { top: path, walk }, done),
    };
  }

  function writerOf(record, made) {
    return async (path) => {
      const handle = await edits.linked(record, (client) => client.createExclusive(path)).catch((error) => {
        const failure = fsFail(error);
        throw failure.wireCode === "AlreadyExists" ? refusedFor("name-clash") : failure;
      });
      made.push({ path, kind: "file" });
      let offset = 0;
      const run = (work) => edits.linked(record, work);
      return {
        async write(bytes) {
          await run((client) => client.writeAt(handle, offset, bytes));
          offset += bytes.length;
        },
        close: () => run(async (client) => {
          await client.setMode(handle, 0o644);
          await client.fsync(handle);
          await client.closeHandle(handle);
        }),
        abort: () => quietly(() => run((client) => client.closeHandle(handle))),
      };
    };
  }

  async function place(record, dir, { temp, name }) {
    for (let nth = 0; ; nth += 1) {
      const taken = copyName(name, nth);
      if (taken === null) throw fsFail("AlreadyExists");
      try {
        await edits.linked(record, (client) => renamed(client, { from: temp, to: `${dir}/${taken}` }));
        return taken;
      } catch (error) {
        if (error?.wireCode !== "AlreadyExists") throw error;
      }
    }
  }

  async function dest(rootId, toDir) {
    const record = recordOf(rootId);
    if (toDir !== "") checkNames(toDir);
    const dir = await edits.linked(record, async (client, uid) => {
      const resolved = await target(client, record.path, toDir);
      const node = await inspectOrNull(client, resolved);
      if (!node) throw fsFail("NotFound");
      if (node.kind !== "dir") throw fsFail("NotADirectory");
      checkLanding(record.path, resolved);
      await checkChain({ client, uid }, resolved);
      return resolved;
    });
    const made = [];
    const relOf = (name) => (toDir === "" ? name : `${toDir}/${name}`);
    // Caveat: a machine is taken to be Linux, so names are checked against POSIX limits; on a macOS
    // or Windows OpenSSH server a name its own filesystem refuses fails at createExclusive instead.
    return {
      label: record.label, machine: record.machine, platform: "linux",
      pathBytes: (name) => Buffer.byteLength(`${dir}/${name}`),
      sensitive: (session, name, folder) => edits.sensitiveRefusal(session, record, { name: relOf(name), folder }),
      room: () => edits.linked(record, (client) => freeOrNull(client, dir)),
      temp: () => `${dir}/${tempName("part")}`,
      at,
      open: writerOf(record, made),
      async mkdir(path) {
        await edits.linked(record, (client) => client.mkdir(path, 0o755));
        made.push({ path, kind: "dir" });
      },
      hash: (path) => hashAt(record, path),
      place: (temp, name) => place(record, dir, { temp, name }),
      async discard() {
        for (const entry of made.reverse()) {
          await quietly(() => edits.linked(record, (client) => (entry.kind === "dir" ? client.rmdir(entry.path) : client.remove(entry.path))));
        }
      },
      rel: relOf,
    };
  }

  // The clip's identity of an entry on a machine; read-only folders can be clipped for a copy.
  async function identity(rootId, rel) {
    const record = recordOf(rootId);
    const { node } = await edits.reading(record, (client) => found(client, record, rel));
    return identityOf(node);
  }

  return {
    owns: (rootId) => store.find(rootId) != null,
    refusesEdits: (rootId) => !edits.granted(recordOf(rootId)),
    source, dest, identity,
  };
}
