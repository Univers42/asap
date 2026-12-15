// "Download a copy" (ADR 0113 BF45): the owner picks the target in main's save dialog, and the bytes
// go in chunks to a temp file beside it that is renamed over it only once whole. No whole-file Buffer
// is ever held, a cancel or a failed read leaves the target as it was, and the temp's name is private
// (hostFsOpen touchesPrivate), so a copy saved inside a root is never served half-written.
import { randomBytes } from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { refusalOf, refusedFor } from "./hostFsWhy.mjs";

export const CHUNK = 1 << 20;

/** The chunks `readAt(offset, length)` gives, `chunk` bytes asked at a time, up to the first short one. */
export async function* chunksOf(readAt, chunk = CHUNK) {
  for (let offset = 0; ; offset += chunk) {
    const got = await readAt(offset, chunk);
    if (got.length > 0) yield got;
    if (got.length < chunk) return;
  }
}

const stopIf = (signal) => { if (signal?.aborted) throw fsFail("Interrupted"); };

async function writeAll(handle, chunk, position) {
  for (let done = 0; done < chunk.length;) {
    const { bytesWritten } = await handle.write(chunk, done, chunk.length - done, position + done);
    done += bytesWritten;
  }
}

/** Writes `chunks` to `dest` through a temp beside it; the byte count, or throws with no temp left. */
export async function saveChunks(dest, chunks, { signal } = {}) {
  const temp = path.join(path.dirname(dest), `.${path.basename(dest)}.${randomBytes(6).toString("hex")}.asap-tmp`);
  const handle = await fsp.open(temp, "wx", 0o600);
  let bytes = 0;
  let closed = false;
  try {
    for await (const chunk of chunks) {
      stopIf(signal);
      await writeAll(handle, chunk, bytes);
      bytes += chunk.length;
    }
    stopIf(signal);
    await handle.sync();
    closed = true;
    await handle.close();
    await fsp.rename(temp, dest);
    return bytes;
  } catch (error) {
    if (!closed) await handle.close().catch(() => null);
    await fsp.unlink(temp).catch(() => null);
    throw error;
  }
}

/**
 * One download at a time per session. `copy(session, { name, chunks(signal) })` asks `chooseSave(name)`
 * (a path, or null on cancel) in main's one box, then saves; `cancel(session)` aborts it.
 */
export function createDownloads({ inOneBox, chooseSave }) {
  const running = new Map();

  async function copy(session, { name, chunks }) {
    if (typeof chooseSave !== "function") return { error: "Unsupported" };
    if (running.has(session)) return refusalOf(refusedFor("busy"));
    const stop = new AbortController();
    running.set(session, stop);
    try {
      const asked = await inOneBox(() => chooseSave(name));
      if (asked.refused) return { error: "Interrupted" };
      if (!asked.answer) return { ok: true, saved: false };
      stopIf(stop.signal);
      await saveChunks(asked.answer, chunks(stop.signal), { signal: stop.signal });
      return { ok: true, saved: true };
    } catch (error) {
      return refusalOf(stop.signal.aborted ? fsFail("Interrupted") : error);
    } finally {
      running.delete(session);
    }
  }

  return { copy, cancel: (session) => running.get(session)?.abort() };
}
