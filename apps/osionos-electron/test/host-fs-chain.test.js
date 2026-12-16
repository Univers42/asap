"use strict";
// Ruling R265 (asap #265) on real folders: a folder on the way that other accounts can change is
// announced, Make private… narrows only our own folders behind main's box, and saves never change.

const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const uid = process.getuid?.();
const gid = process.getgid?.();
const mode = (at) => fs.statSync(at).mode & 0o7777;
const made = [];

// A base whose folders from "/" are clean without any private-group excuse, or null: os.tmpdir() can
// sit under a group-writable folder of our own (775 on this computer's storage disk).
async function cleanBase(createChainOps) {
  for (const parent of [os.tmpdir(), "/tmp"]) {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(parent, "chain-")));
    made.push(base);
    fs.writeFileSync(path.join(base, "probe.txt"), "");
    const answer = await ops(createChainOps, base, { platform: "darwin" }).chainCheck({ scope: null }, { root: "r", rel: "probe.txt" });
    if (answer.shared === false) return base;
  }
  return null;
}

function ops(createChainOps, base, extra = {}) {
  const boxes = [];
  const chain = createChainOps({
    roots: { describe: async () => ({ label: "Notes" }) },
    served: async () => base, editable: async () => base,
    inOneBox: async (ask) => ({ answer: await ask() }),
    confirmPrivate: async (box) => { boxes.push(box); return extra.answer ?? true; },
    tellCannotRepair: async (box) => { boxes.push(box); return true; },
    platform: process.platform, uid, gid, log: () => {}, ...extra,
  });
  return Object.assign(chain, { boxes });
}

describe("R265 local folder chain", { skip: process.platform === "win32" || uid === 0 }, () => {
  let createChainOps;
  const session = { scope: null };
  const load = async () => ({ createChainOps } = await import("../native/hostFsChain.mjs"));

  afterEach(() => { for (const at of made.splice(0)) fs.rmSync(at, { recursive: true, force: true }); });

  async function shared(folderMode, extra = {}) {
    await load();
    const base = await cleanBase(createChainOps);
    if (!base) return null;
    const folder = path.join(base, "shared");
    fs.mkdirSync(folder);
    fs.chmodSync(folder, folderMode);
    fs.writeFileSync(path.join(folder, "f.txt"), "keep");
    return { base, folder, chain: ops(createChainOps, base, extra) };
  }

  it("announces a 777 folder and Make private… narrows it to 755 behind main's box", async (t) => {
    const found = await shared(0o777);
    if (!found) return t.skip("no folder here is clean from /");
    const { folder, chain } = found;
    const request = { root: "r", rel: "shared/f.txt" };
    assert.deepEqual(await chain.chainCheck(session, request), { ok: true, shared: true });
    assert.deepEqual(await chain.makePrivate(session, request), { ok: true, private: true, changed: 1, of: 1 });
    // The group is named only when it is our proven private one; the rest of the box is fixed.
    assert.deepEqual(chain.boxes.map(({ group, ...box }) => box), [{ label: "Notes", machine: null, folders: [{ path: folder, before: "rwxrwxrwx", after: "rwxr-xr-x" }] }]);
    assert.equal(mode(folder), 0o755);
    assert.equal(fs.readFileSync(path.join(folder, "f.txt"), "utf8"), "keep");
    assert.deepEqual(await chain.chainCheck(session, request), { ok: true, shared: false });
  });

  it("keeps the setgid bit of a team folder: 2775 becomes 2755", async (t) => {
    const found = await shared(0o2775, { platform: "darwin" });
    if (!found) return t.skip("no folder here is clean from /");
    const { folder, chain } = found;
    if (mode(folder) !== 0o2775) return t.skip("this filesystem drops setgid on chmod");
    assert.deepEqual(await chain.makePrivate(session, { root: "r", rel: "shared/f.txt" }), { ok: true, private: true, changed: 1, of: 1 });
    assert.equal(mode(folder), 0o2755);
  });

  it("a box declined changes nothing", async (t) => {
    const found = await shared(0o777, { answer: false });
    if (!found) return t.skip("no folder here is clean from /");
    assert.deepEqual(await found.chain.makePrivate(session, { root: "r", rel: "shared/f.txt" }), { ok: true, private: false });
    assert.equal(mode(found.folder), 0o777);
  });

  it("a 775 folder of our private group is excused on Linux only", async (t) => {
    await load();
    const { readPrivateGroup } = await import("../native/remoteTrust.mjs");
    const { localNodes } = await import("../native/hostFsChain.mjs");
    const found = await shared(0o775);
    if (!found) return t.skip("no folder here is clean from /");
    const request = { root: "r", rel: "shared/f.txt" };
    const proven = process.platform === "linux" && await readPrivateGroup(localNodes, { uid, gid }, () => {});
    if (process.platform === "linux" && !proven) return t.skip("this computer's accounts do not prove a private group");
    assert.deepEqual(await found.chain.chainCheck(session, request), { ok: true, shared: process.platform !== "linux" });
    const asMac = ops(createChainOps, found.base, { platform: "darwin" });
    assert.deepEqual(await asMac.chainCheck(session, request), { ok: true, shared: true });
  });

  it("a root-owned sticky folder passes when the next folder is ours", async (t) => {
    await load();
    const tmp = fs.statSync("/tmp");
    if (tmp.uid !== 0 || (tmp.mode & 0o7777) !== 0o1777) return t.skip("/tmp is not root's 1777 here");
    const base = fs.realpathSync(fs.mkdtempSync("/tmp/chain-"));
    made.push(base);
    fs.writeFileSync(path.join(base, "f.txt"), "");
    if (path.dirname(base) !== "/tmp") return t.skip("/tmp is a link here");
    const chain = ops(createChainOps, base, { platform: "darwin" });
    assert.deepEqual(await chain.chainCheck(session, { root: "r", rel: "f.txt" }), { ok: true, shared: false });
  });

  it("a file right in a root-owned shared folder gets the sentence and no change", async (t) => {
    await load();
    // A root is stored as its real path; on macOS /tmp is a link to /private/tmp.
    const shared = fs.realpathSync("/tmp");
    const tmp = fs.statSync(shared);
    if (tmp.uid !== 0 || (tmp.mode & 0o022) === 0) return t.skip("/tmp is not root's and shared here");
    const name = path.basename(fs.mkdtempSync(path.join(shared, "chain-")));
    made.push(path.join(shared, name));
    const chain = ops(createChainOps, shared, { platform: "darwin" });
    const request = { root: "r", rel: name };
    assert.deepEqual(await chain.chainCheck(session, request), { ok: true, shared: true, repair: "root" });
    const refused = await chain.makePrivate(session, request);
    assert.deepEqual({ ...refused }, { error: "PermissionDenied", why: "cannot-repair", repair: "root" });
    assert.deepEqual(chain.boxes, [{ machine: null, path: shared, repair: "root" }]);
    assert.equal(fs.statSync(shared).mode & 0o7777, tmp.mode & 0o7777);
  });

  it("a dismissed folder stays quiet for this run only", async (t) => {
    const found = await shared(0o777);
    if (!found) return t.skip("no folder here is clean from /");
    const request = { root: "r", rel: "shared/f.txt" };
    assert.deepEqual(await found.chain.dismissChain(session, request), { ok: true });
    assert.deepEqual(await found.chain.chainCheck(session, request), { ok: true, shared: false });
    const nextRun = ops(createChainOps, found.base);
    assert.deepEqual(await nextRun.chainCheck(session, request), { ok: true, shared: true });
  });

  it("a machine session, Windows and root answer Unsupported without reading a folder", async () => {
    await load();
    const served = () => { throw new Error("read"); };
    const request = { root: "r", rel: "f.txt" };
    for (const [scope, extra] of [["m", {}], [null, { platform: "win32" }], [null, { uid: 0 }]]) {
      const chain = ops(createChainOps, "/", { served, editable: served, ...extra });
      for (const op of ["chainCheck", "dismissChain", "makePrivate"]) {
        assert.deepEqual(await chain[op]({ scope }, request), { error: "Unsupported" });
      }
    }
  });
});
