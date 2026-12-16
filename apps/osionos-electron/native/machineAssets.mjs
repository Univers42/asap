// The assets of an HTML page on a machine root (ADR 0113 BF31-BF39): each one is read on demand over
// the link, in the machine's preview lane, into the page token's cache. The token is rooted at the
// page's own folder; every refusal is the same 404 and a refusal by name or path reads nothing.
//
// Caveat (BF39): SFTP v3 has no O_NOFOLLOW and no inode, so a link swapped in between the first
// realpath and the open is read; the second realpath after the READs catches a swap that is still in
// place, not one swapped back within that one round trip. What leaks is then a file the page's
// sandbox (LP1) cannot send anywhere but the public internet. A FIFO opened on the server blocks
// there; the 10 s step on the open drops the link rather than holding the lane.
import { posix } from "node:path";
import types from "../desktop-browser-types.js";
import { touchesPrivate } from "./hostFsOpen.mjs";
import { MACHINE_PREVIEW_MAX_BYTES, MACHINE_PREVIEW_CEILING_MS } from "./machineOpen.mjs";

const { typeOf } = types;
const NOT_FOUND = Object.freeze({ status: 404 });
const LANE_FULL = Object.freeze({ status: 503 });
// BF33 BF46: an unknown type is never read; media waits on spike S2.
const REFUSED_KINDS = new Set(["other", "media"]);
const servable = (name) => !REFUSED_KINDS.has(typeOf(name).kind);
const hidden = (rel) => rel.split("/").some((segment) => segment.startsWith("."));
const inside = (root, path) => path === root || path.startsWith(root === "/" ? "/" : `${root}/`);

class Stopped extends Error {}

/** `run(record, task, dead)` runs `task(client, {step, now})` in the record machine's lane. */
export function createMachineAssets({ run, target, isLaneFull }) {
  return function sourceFor({ record, tokenRoot }) {
    const base = posix.relative(record.path, tokenRoot);
    // BF32 BF33: what the asked path resolved to must still sit under the token root, name no hidden
    // or private entry on the way, and be a servable type.
    const holdsTo = (real) => inside(tokenRoot, real) && !hidden(posix.relative(tokenRoot, real))
      && !touchesPrivate(posix.relative(record.path, real)) && servable(posix.basename(real));

    async function readAsset(client, { step, now }, { rel, key, machine }) {
      const started = now();
      const first = await step(target(client, record.path, rel));
      if (!holdsTo(first)) return NOT_FOUND;
      let hold = null;
      const before = () => {
        if (machine.dead() || hold?.dead()) throw new Stopped("cancelled");
        if (now() - started >= MACHINE_PREVIEW_CEILING_MS) throw new Stopped("too-slow");
      };
      // BF36: the bytes are reserved after fstat names the size and before the first READ.
      const admit = ({ kind, size }) => kind === "file" && size <= MACHINE_PREVIEW_MAX_BYTES && Boolean(hold = machine.reserve(size));
      try {
        const buffer = await client.readFile(first, { step, before, admit });
        if (!buffer || (await step(target(client, record.path, rel))) !== first) {
          hold?.release();
          return NOT_FOUND;
        }
        return { item: hold.fill(key, buffer, typeOf(first)) };
      } catch (error) {
        hold?.release();
        throw error;
      }
    }

    async function fetch(segments, machine) {
      const rel = posix.join(base, ...segments);
      if (!servable(segments.at(-1)) || hidden(segments.join("/")) || touchesPrivate(rel)) return NOT_FOUND;
      try {
        return await run(record, (client, pace) => readAsset(client, pace, { rel, key: segments.join("/"), machine }), machine.dead);
      } catch (error) {
        return isLaneFull(error) ? LANE_FULL : NOT_FOUND;
      }
    }

    // asap #242: which saves reload a live preview of this page (desktop-preview-live.js saved).
    return { fetch, scope: { machine: record.machine, folder: tokenRoot } };
  };
}
