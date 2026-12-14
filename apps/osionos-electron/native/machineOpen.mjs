// The `open {root, rel}` op on a machine root (ADR 0113 BF13, cap ruling 2026-12-14, BF31-BF43). PDF,
// raster images and SVG open in the web tab from one Buffer read once over the link into a reserved
// token; an HTML page opens on a token rooted at its folder whose assets are read on demand
// (machineAssets.mjs). The read never uses the link's whole-op deadline: each READ keeps its own
// 10 s (a miss is a dead link), and the read as a whole gives up at 60 s with the link left ready.
import path from "node:path";
import types from "../desktop-browser-types.js";
import { touchesPrivate } from "./hostFsOpen.mjs";
import { refusedFor } from "./hostFsWhy.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";

const { browserTypeOf, typeOf, sniffConfirms } = types;

// cap1 BF43: machine PDF/raster/SVG preview only; text, edit and save keep FS_LIMITS.maxFileBytes (8 MiB).
export const MACHINE_PREVIEW_MAX_BYTES = 16 << 20;
export const MACHINE_PREVIEW_CEILING_MS = 60_000;

const asFile = (why) => ({ viewer: "file", why });
// null: a browser type; else how the name opens instead (media waits on spike S2, BF46).
const machineWhy = (name) => {
  if (typeOf(name).kind === "media") return asFile("media");
  return browserTypeOf(name) ? null : asFile(null);
};

class Stopped extends Error {
  constructor(why) { super(why); this.why = why; }
}

/**
 * One opener per files host. `run(record, task)` runs `task(client, { step, now })` in the record
 * machine's preview lane (BF34) after its root check; a full lane answers busy. `sourceFor` is
 * machineAssets' for an HTML page.
 */
export function createMachineOpen({ run, isLaneFull, sourceFor }) {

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

  // BF31: the page's token is rooted at the folder the page really sits in.
  function pageOf(real, mintSource) {
    const url = mintSource(sourceFor({ record: real.record, tokenRoot: path.posix.dirname(real.path) }), path.posix.basename(real.path));
    return url ? { viewer: "browser", url } : asFile("no-web-tab");
  }

  /**
   * The answer for `rel` under `record`; `target` is remoteFsOps.target. `reserve` (one buffered
   * file) and `mintSource` (an HTML page) are the preview registry's and may be null.
   */
  return async function openMachine({ record, rel, target, reserve, mintSource }) {
    const early = machineWhy(path.posix.basename(rel));
    if (early) return early;
    if (touchesPrivate(rel)) throw refusedFor("private");
    const openerOf = (name) => (browserTypeOf(name).kind === "html" ? mintSource : reserve);
    if (typeof openerOf(rel) !== "function") return asFile("no-web-tab");
    try {
      return await run(record, async (client, pace) => {
        const real = await pace.step(target(client, record.path, rel));
        const late = machineWhy(path.posix.basename(real));
        if (late) return late;
        if (touchesPrivate(path.posix.relative(record.path, real))) throw refusedFor("private");
        if (typeof openerOf(real) !== "function") return asFile("no-web-tab");
        if (browserTypeOf(real).kind === "html") return pageOf({ record, path: real }, mintSource);
        return readInto(client, pace, { real, reserve });
      });
    } catch (error) {
      if (isLaneFull(error)) return asFile("busy");
      throw error;
    }
  };
}
