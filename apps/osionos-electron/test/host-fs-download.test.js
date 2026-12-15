"use strict";
// "Download a copy" (ADR 0113 BF45): the owner picks where in main's save dialog; the bytes go in
// chunks to a temp file next to that target, which is renamed over it only once complete. A cancel,
// an abort or a failed read leaves the target as it was and no temp behind.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { ID_A, localWorld } = require("./support/local-fs-world.js");
const { MACHINE, setup, addNotes } = require("./support/machine-fs-world.js");

const native = path.join(__dirname, "..", "native");
const SKIP = { skip: process.platform === "win32" && "Windows is off this round (LF23)" };
const MIB = 1 << 20;
const load = () => import(pathToFileURL(path.join(native, "hostFsDownload.mjs")).href);

function tempDir(t, prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const temps = (dir) => fs.readdirSync(dir).filter((name) => name.endsWith(".asap-tmp"));

test("saveChunks writes beside the target and renames over it only when complete", SKIP, async (t) => {
  const { saveChunks } = await load();
  const dir = tempDir(t, "download-");
  const dest = path.join(dir, "copy.bin");
  fs.writeFileSync(dest, "old");
  const seen = [];
  async function* chunks() {
    yield Buffer.alloc(MIB, 1);
    seen.push({ temps: temps(dir), dest: fs.readFileSync(dest, "utf8") });
    yield Buffer.alloc(5, 2);
  }
  assert.equal(await saveChunks(dest, chunks()), MIB + 5);
  assert.equal(seen[0].temps.length, 1, "the temp file sits next to the target");
  assert.match(seen[0].temps[0], /^\.copy\.bin\.[0-9a-f]{12}\.asap-tmp$/u);
  assert.equal(seen[0].dest, "old", "the target is untouched until the copy is whole");
  assert.deepEqual(fs.readFileSync(dest), Buffer.concat([Buffer.alloc(MIB, 1), Buffer.alloc(5, 2)]));
  assert.deepEqual(temps(dir), []);
});

test("an abort between chunks or a failed read leaves the target and no temp", SKIP, async (t) => {
  const { saveChunks } = await load();
  const dir = tempDir(t, "download-");
  const dest = path.join(dir, "copy.bin");
  fs.writeFileSync(dest, "old");
  const stop = new AbortController();
  async function* aborted() {
    yield Buffer.from("a");
    stop.abort();
    yield Buffer.from("b");
  }
  await assert.rejects(saveChunks(dest, aborted(), { signal: stop.signal }), { wireCode: "Interrupted" });
  async function* failing() {
    yield Buffer.from("a");
    throw Object.assign(new Error("gone"), { code: "ENOENT" });
  }
  await assert.rejects(saveChunks(dest, failing()), { code: "ENOENT" });
  assert.equal(fs.readFileSync(dest, "utf8"), "old");
  assert.deepEqual(temps(dir), []);
});

test("chunksOf asks for 1 MiB at a time and stops at the first short chunk", SKIP, async () => {
  const { chunksOf, CHUNK } = await load();
  const data = Buffer.alloc(2 * MIB + 3, 7);
  const asked = [];
  const readAt = async (offset, length) => { asked.push([offset, length]); return data.subarray(offset, offset + length); };
  const got = [];
  for await (const chunk of chunksOf(readAt)) got.push(chunk.length);
  assert.equal(CHUNK, MIB);
  assert.deepEqual(got, [MIB, MIB, 3]);
  assert.deepEqual(asked, [[0, MIB], [MIB, MIB], [2 * MIB, MIB]]);
  const none = [];
  for await (const chunk of chunksOf(async () => Buffer.alloc(0))) none.push(chunk);
  assert.deepEqual(none, []);
});

test("one download per session: a second is busy, a cancel aborts the running one", SKIP, async (t) => {
  const { createDownloads } = await load();
  const dir = tempDir(t, "download-");
  const dest = path.join(dir, "copy.bin");
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const downloads = createDownloads({ inOneBox: async (work) => ({ answer: await work() }), chooseSave: async () => dest });
  async function* slow(signal) {
    yield Buffer.from("a");
    await gate;
    if (!signal.aborted) yield Buffer.from("b");
  }
  const session = {};
  const first = downloads.copy(session, { name: "x.bin", chunks: slow });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await downloads.copy(session, { name: "x.bin", chunks: slow }), { error: "Interrupted", why: "busy" });
  downloads.cancel(session);
  release();
  assert.deepEqual(await first, { error: "Interrupted" });
  assert.equal(fs.existsSync(dest), false);
  assert.deepEqual(temps(dir), []);
});

test("the downloadCopy op on a local root: saved, cancelled, refused, unsupported", SKIP, async (t) => {
  const dir = tempDir(t, "download-root-");
  const out = tempDir(t, "download-out-");
  const big = Buffer.alloc(3 * MIB + 5, 9);
  fs.writeFileSync(path.join(dir, "clip.mp4"), big);
  fs.mkdirSync(path.join(dir, ".asap"));
  fs.writeFileSync(path.join(dir, ".asap", "state.json"), "{}");
  fs.mkdirSync(path.join(dir, "folder"));
  const asked = [];
  let answer = path.join(out, "clip.mp4");
  const chooseSave = async (name) => { asked.push(name); return answer; };
  const { ask, session } = await localWorld(dir, null, { deps: { chooseSave } });
  const download = (rel) => ask({ op: "downloadCopy", session, root: ID_A, rel }).then((reply) => reply.body);
  assert.deepEqual(await download("clip.mp4"), { ok: true, saved: true });
  assert.deepEqual(asked, ["clip.mp4"]);
  assert.ok(fs.readFileSync(path.join(out, "clip.mp4")).equals(big));
  answer = null;
  assert.deepEqual(await download("clip.mp4"), { ok: true, saved: false });
  assert.deepEqual(await download(".asap/state.json"), { error: "PermissionDenied", why: "private" });
  assert.deepEqual(await download("folder"), { error: "IsADirectory" });
  assert.equal(asked.length, 2, "no dialog for a refused entry");
  assert.equal((await ask({ op: "downloadCopy", session, root: ID_A, rel: "clip.mp4", to: "/tmp" })).status, 400);
  const bare = await localWorld(dir, null);
  assert.deepEqual((await bare.ask({ op: "downloadCopy", session: bare.session, root: ID_A, rel: "clip.mp4" })).body, { error: "Unsupported" });
});

test("the downloadCopy op on a machine root reads 1 MiB per READ and refuses private names and folders", SKIP, async (t) => {
  const out = tempDir(t, "download-out-");
  const dest = path.join(out, "a.md");
  const asked = [];
  const w = await setup(t, { chooseSave: async (name) => { asked.push(name); return dest; } });
  const session = await w.hello(MACHINE);
  const root = await addNotes(w, session);
  const download = (rel) => w.answer({ op: "downloadCopy", session, root, rel }).then((reply) => reply.body);
  assert.deepEqual(await download("a.md"), { ok: true, saved: true });
  assert.deepEqual(asked, ["a.md"]);
  assert.equal(fs.readFileSync(dest, "utf8"), "hello world");
  const reads = w.link.client.calls.filter((call) => call[0] === "read");
  assert.deepEqual(reads.map((call) => call[3]), [MIB]);
  assert.deepEqual(await download("x.asap-tmp"), { error: "PermissionDenied", why: "private" });
  assert.deepEqual(await download("sub"), { error: "IsADirectory" });
  assert.equal(asked.length, 1);
});

test("BF46: media opens as a file with why media, locally and on a machine, before any read", SKIP, async (t) => {
  const dir = tempDir(t, "download-media-");
  fs.writeFileSync(path.join(dir, "clip.mp4"), Buffer.alloc(64));
  const { ask, session } = await localWorld(dir, () => "asap-preview://x/clip.mp4");
  assert.deepEqual((await ask({ op: "open", session, root: ID_A, rel: "clip.mp4" })).body, { ok: true, viewer: "file", why: "media" });
  const w = await setup(t, { host: { previewBuffer: () => null } });
  const machineSession = await w.hello(MACHINE);
  const root = await addNotes(w, machineSession);
  const reads = w.link.client.calls.length;
  assert.deepEqual((await w.answer({ op: "open", session: machineSession, root, rel: "song.mp3" })).body, { ok: true, viewer: "file", why: "media" });
  assert.equal(w.link.client.calls.length, reads, "no request for a media file");
});
