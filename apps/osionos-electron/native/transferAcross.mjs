// A copy or cut with a machine folder at either end (groot ruling machines-writes MW21-MW32): both
// ends are the same shape (transferLocalEnd, remoteTransferEnd), so this drives one sequence for
// every pairing. Grants are read before any I/O; the walk, the space check, the journal line before
// the temp, the read-back of every file and the free-name landing follow MW24-MW29.
import { createHash, randomUUID } from "node:crypto";
import { posix } from "node:path";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { notFoundAs, refusedFor } from "./hostFsWhy.mjs";

const HEADROOM = 1.01;

/** deps: machines (remoteTransferEnd), local (transferLocalEnd), journal, push, isWorkspaceRoot. */
export function createAcross({ machines, local, journal, push, isWorkspaceRoot }) {
  const endOf = (rootId) => (machines.owns(rootId) ? machines : local);
  const owns = (rootId) => machines.owns(rootId);

  async function checked({ from, to, cut }) {
    if ((cut && owns(from.root) && machines.refusesEdits(from.root)) || (owns(to.root) && machines.refusesEdits(to.root))) {
      throw fsFail("ReadOnly");
    }
    const name = posix.basename(from.rel);
    const dest = await endOf(to.root).dest(to.root, to.toDir).catch(notFoundAs("target-gone"));
    const source = await endOf(from.root).source(from.root, from.rel, { cut, platform: dest.platform, baseBytes: dest.pathBytes(name) }).catch(notFoundAs("source-gone"));
    if (from.identity && from.identity !== source.identity) throw fsFail("Conflict");
    // Caveat: nesting is checked within one root only. Two machine roots on the same machine whose
    // folders overlap are not compared, so a folder pasted into its own subtree that way is copied
    // once into itself (the walk ends before the first write). Paste inside one root to be refused.
    const within = from.root === to.root && source.folder && (to.toDir === from.rel || to.toDir.startsWith(`${from.rel}/`));
    if (within) throw fsFail("Unsupported");
    const pages = isWorkspaceRoot(to.root) || (cut && isWorkspaceRoot(from.root));
    if (pages && source.pages) throw refusedFor("page");
    return { source, dest, name, identity: source.identity };
  }

  async function boxOf(session, { from, to, cut }, { source, dest, name }) {
    const refused = await dest.sensitive(session, name, source.folder);
    if (refused) throw fsFail(refused);
    return {
      mode: cut ? "cut" : "copy", from: source.label, to: dest.label, name, folder: source.folder,
      fromDir: from.rel.includes("/") ? posix.dirname(from.rel) : "", toDir: to.toDir,
      count: source.items.length, bytes: source.bytes, skipped: source.skipped,
      ...(cut && source.machineLabel ? { machine: source.machineLabel } : {}),
    };
  }

  // One file streamed into the temp, hashed on the way, then read back from where it landed (MW28).
  async function copied({ source, dest }, { temp, item }) {
    const at = dest.at(temp, item.rel);
    const writer = await dest.open(at);
    const hash = createHash("sha256");
    try {
      for await (const bytes of source.chunks(item.rel)) {
        hash.update(bytes);
        await writer.write(bytes);
      }
      await writer.close();
    } catch (error) {
      await writer.abort();
      throw error;
    }
    const digest = hash.digest("hex");
    if ((await dest.hash(at)) !== digest) throw fsFail("Conflict");
    return digest;
  }

  async function filled(session, ends, { id, temp, line }) {
    const { source, dest } = ends;
    const digests = new Map();
    const files = source.items.filter((item) => item.kind === "file");
    const copyOne = async (item) => {
      digests.set(item.rel, await copied(ends, { temp, item }));
      push(session, { op: "transfer", done: digests.size, total: files.length });
    };
    const writing = () => journal.record({ id, temp, phase: "writing", ...line });
    try {
      if (!source.folder) {
        await source.inTurn("", async () => { await writing(); await copyOne(source.items[0]); });
        return digests;
      }
      await writing();
      await dest.mkdir(temp);
      for (const item of source.items) {
        if (item.kind === "dir") await dest.mkdir(dest.at(temp, item.rel));
        else await source.inTurn(item.rel, () => copyOne(item));
      }
      return digests;
    } catch (error) {
      await dest.discard(temp).catch(() => {});
      throw error;
    }
  }

  async function run(session, request, first) {
    const again = await checked({ ...request, from: { ...request.from, identity: first.identity } });
    if (again.source.items.length !== first.source.items.length) throw fsFail("Conflict");
    const { source, dest, name } = again;
    const room = await dest.room();
    if (room !== null && room < source.bytes * HEADROOM) throw fsFail("NoSpace");
    const id = randomUUID();
    const temp = dest.temp();
    const line = dest.machine ? { machine: dest.machine } : {};
    const digests = await filled(session, again, { id, temp, line });
    let taken;
    try {
      taken = await dest.place(temp, name, source.folder);
    } catch (error) {
      await dest.discard(temp).catch(() => {});
      throw fsFail(error);
    }
    await journal.record({ id, temp, phase: "placed", ...line });
    const answer = { ok: true, pasted: true, rel: dest.rel(taken), kept: [] };
    if (!request.cut) return answer;
    await journal.record({ id, temp, phase: "deleting", ...line });
    answer.kept = await source.remove({ digests, sourceRel: request.from.rel });
    await journal.record({ id, temp, phase: "done", ...line });
    return answer;
  }

  return {
    involves: (request) => owns(request.from.root) || owns(request.to.root),
    owns,
    identity: (rootId, rel) => machines.identity(rootId, rel),
    checked, boxOf, run,
    beforeBox: (first) => first.source.beforeBox(),
  };
}
