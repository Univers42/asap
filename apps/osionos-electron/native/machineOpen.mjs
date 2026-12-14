// The `open {root, rel}` op on a machine root (ADR 0113 BF13, cap ruling 2026-12-14). Only PDF and
// raster images open in the web tab, from one Buffer read once over the link into a reserved token;
// HTML and SVG would need a folder of remote assets and answer `machine-html`. The read never uses
// the link's whole-op deadline: each READ keeps its own 10 s (a miss is a dead link), and the read
// as a whole gives up at 60 s with the link left ready (cap5).
import path from "node:path";
import types from "../desktop-browser-types.js";
import { touchesPrivate } from "./hostFsOpen.mjs";
import { refusedFor } from "./hostFsWhy.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";

const { browserTypeOf, typeOf, sniffConfirms } = types;

// cap1: machine PDF/raster preview only; text, edit and save keep FS_LIMITS.maxFileBytes (8 MiB).
export const MACHINE_PREVIEW_MAX_BYTES = 16 << 20;
export const MACHINE_PREVIEW_CEILING_MS = 60_000;

const SERVED_KINDS = new Set(["pdf", "image"]);
const asFile = (why) => ({ viewer: "file", why });
// null: open as a file; a why: a browser type this path cannot serve from a machine.
const machineWhy = (name) => {
  if (typeOf(name).kind === "media") return asFile("media");
  const type = browserTypeOf(name);
  if (!type) return asFile(null);
  return SERVED_KINDS.has(type.kind) ? null : asFile("machine-html");
};

class Stopped extends Error {
  constructor(why) { super(why); this.why = why; }
}

/**
 * One opener per files host. `run(record, task)` runs `task(client, { step, now })` on the record's
 * link after its root check; `reserve(bytes)` is the preview registry's (null: no web tab).
 */
export function createMachineOpen({ run }) {
  // cap6: machines with a preview read in flight; a second open on one is refused, never queued.
  const reading = new Set();

  async function readInto(client, { step, now }, { real, reserve }) {
    const started = now();
    const { kind, size } = await step(client.stat(real));
    if (kind !== "file") throw refusedFor("not-previewable");
    if (size > MACHINE_PREVIEW_MAX_BYTES) return asFile("too-large");
    const held = reserve(size);
    if (!held) return asFile("busy");
    // Caveat: TOCTOU between the stat and the read. A file that grows is cut at its stat size, so the
    // buffer never passes 16 MiB; one replaced under the same name is read as the new file and only
    // the sniff below stands between its bytes and the viewer.
    const before = () => {
      if (held.dead()) throw new Stopped("cancelled");
      if (now() - started >= MACHINE_PREVIEW_CEILING_MS) throw new Stopped("too-slow");
    };
    let buffer;
    try {
      buffer = await client.read(real, 0, size, { step, before });
    } catch (error) {
      held.release();
      if (error instanceof Stopped && error.why === "too-slow") return asFile("too-slow");
      throw error instanceof Stopped ? fsFail("Interrupted") : error;
    }
    const name = path.posix.basename(real);
    if (!sniffConfirms(name, buffer)) {
      held.release();
      return asFile("mismatch");
    }
    const url = held.fill(buffer, name);
    return url ? { viewer: "browser", url } : asFile("no-web-tab");
  }

  /** The answer for `rel` under `record`; `target` is remoteFsOps.target, `reserve` may be null. */
  return async function openMachine({ record, rel, target, reserve }) {
    const early = machineWhy(path.posix.basename(rel));
    if (early) return early;
    if (touchesPrivate(rel)) throw refusedFor("private");
    if (typeof reserve !== "function") return asFile("no-web-tab");
    if (reading.has(record.machine)) return asFile("busy");
    reading.add(record.machine);
    try {
      return await run(record, async (client, pace) => {
        const real = await pace.step(target(client, record.path, rel));
        const late = machineWhy(path.posix.basename(real));
        if (late) return late;
        if (touchesPrivate(path.posix.relative(record.path, real))) throw refusedFor("private");
        return readInto(client, pace, { real, reserve });
      });
    } finally {
      reading.delete(record.machine);
    }
  };
}
