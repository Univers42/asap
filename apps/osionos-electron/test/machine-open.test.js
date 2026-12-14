"use strict";
// ADR 0113 BF13 cap9 (i)-(vi): the `open` op on a machine root, over the real link on a fake clock
// and a fake ssh child, into the real preview registry. Each READ is counted and paced by the test.
const test = require("node:test");
const assert = require("node:assert/strict");
const { flush } = require("./support/fake-clock.js");
const { serveSftp } = require("./support/fake-ssh-child.js");
const { reply, DEFAULT_TREE } = require("./support/fake-sftp-server.js");
const { open } = require("./support/machine-link-harness.js");
const { MACHINE, setup, addNotes } = require("./support/machine-fs-world.js");
const { createPreviewRegistry, tokenOf } = require("../desktop-browser-preview.js");

// A broken guard leaves an answer pending forever; the timeout turns that into a failure.
const SKIP = { skip: process.platform === "win32" && "Windows is off this round (LF23)", timeout: 20_000 };
const MIB = 1 << 20;
const pdf = (size) => { const data = Buffer.alloc(size, 0x20); data.write("%PDF-1.7\n"); return data; };

// The machine's /r holds `files`; `pace(send, data)` answers one READ (call it later to delay it,
// never to hang it). `live` counts the file handles open at once, `peak` the most ever.
function machineServer(files, { clock, pace = (send, data) => send(data) } = {}) {
  const tree = { ...DEFAULT_TREE };
  for (const [name, data] of Object.entries(files)) tree[`/r/${name}`] = { kind: "file", data };
  const seen = { reads: 0, live: 0, peak: 0, clock };
  const handlers = {
    open: (req, send) => {
      seen.live += 1;
      seen.peak = Math.max(seen.peak, seen.live);
      send(reply.handle(req.id, `F${req.text}`));
    },
    close: (req, send) => { if (req.text.startsWith("F")) seen.live -= 1; send(reply.status(req.id, 0)); },
    read: (req, send) => {
      seen.reads += 1;
      const { data } = tree[req.text.slice(1)];
      const offset = Number(req.rest.readBigUInt64BE(0));
      if (offset >= data.length) return send(reply.status(req.id, 1));
      return pace((bytes) => send(reply.data(req.id, bytes)), data.subarray(offset, offset + req.rest.readUInt32BE(8)));
    },
  };
  return { seen, script: serveSftp(handlers, tree) };
}

async function world(t, files, options = {}) {
  const previews = createPreviewRegistry();
  t.after(() => previews.killAll());
  const server = machineServer(files, options);
  const { link, clock, fake } = await open(t, { script: server.script, ...(options.clock && { clock: options.clock }) });
  await flush();
  assert.equal(link.state().state, "ready");
  const w = await setup(t, { link, clock, host: { previewBuffer: previews.reserve } });
  const { id } = await w.store.add({ machine: MACHINE, path: "/r", label: "r" });
  const session = await w.hello(MACHINE);
  const ask = (rel) => w.answer({ op: "open", session, root: id, rel }).then((answer) => answer.body);
  return { ask, previews, seen: server.seen, link, clock, fake };
}

const bufferOf = (previews, url) => previews.entryOf(tokenOf(url))?.buffer;

test("cap9 (i): 13 309 497 bytes open in the web tab; 16 MiB + 1 is too-large before any READ", SKIP, async (t) => {
  const doc = pdf(13_309_497);
  const w = await world(t, { "doc.pdf": doc, "big.pdf": pdf(16 * MIB + 1) });
  const opened = await w.ask("doc.pdf");
  assert.equal(opened.viewer, "browser");
  assert.match(opened.url, /^asap-preview:\/\/p[a-z2-7]+\/doc\.pdf$/u);
  assert.ok(bufferOf(w.previews, opened.url).equals(doc), "one Buffer, byte for byte");
  const reads = w.seen.reads;
  assert.deepEqual(await w.ask("big.pdf"), { ok: true, viewer: "file", why: "too-large" });
  assert.equal(w.seen.reads, reads, "no READ for the refused file");
  assert.equal(w.previews.reservedBytes(), doc.length);
});

test("cap9 (ii): 200 ms per READ ends too-slow at 60 s; the link stays ready and is never dropped", SKIP, async (t) => {
  const { createFakeClock } = require("./support/fake-clock.js");
  const clock = createFakeClock();
  const w = await world(t, { "slow.pdf": pdf(13_309_497) }, { clock, pace: (send, data) => clock.setTimeout(() => send(data), 200) });
  const answer = w.ask("slow.pdf");
  await clock.advance(59_999);
  assert.equal(w.seen.reads, 300, "one READ per 200 ms, the 300th answered at 60 s");
  await clock.advance(1);
  assert.deepEqual(await answer, { ok: true, viewer: "file", why: "too-slow" });
  assert.equal(w.seen.reads, 300, "no READ after the ceiling");
  assert.equal(w.link.state().state, "ready");
  assert.deepEqual(w.fake.calls[0].child.signals, []);
  assert.equal(w.previews.reservedBytes(), 0);
  await clock.advance(20_000);
  assert.deepEqual(w.fake.calls[0].child.signals, []);
});

test("cap9 (iii): one READ hanging past 10 s drops the link and frees the reservation", SKIP, async (t) => {
  const { createFakeClock } = require("./support/fake-clock.js");
  const clock = createFakeClock();
  let count = 0;
  const w = await world(t, { "doc.pdf": pdf(4 * MIB) }, { clock, pace: (send, data) => { count += 1; if (count < 3) send(data); } });
  const answer = w.ask("doc.pdf");
  await flush();
  assert.equal(w.seen.reads, 3);
  await clock.advance(9_999);
  assert.deepEqual(w.fake.calls[0].child.signals, []);
  await clock.advance(1);
  assert.deepEqual(w.fake.calls[0].child.signals, ["SIGKILL"]);
  assert.deepEqual(await answer, { error: "Interrupted" });
  assert.equal(w.previews.reservedBytes(), 0);
});

test("cap9 (iv): three 16 MiB previews fill the 48 MiB budget; the fourth is busy until one tab closes", SKIP, async (t) => {
  const w = await world(t, { "full.pdf": pdf(16 * MIB) });
  const urls = [];
  for (let i = 0; i < 3; i += 1) {
    const opened = await w.ask("full.pdf");
    assert.equal(opened.viewer, "browser", `preview ${i + 1}`);
    urls.push(opened.url);
  }
  assert.equal(w.previews.reservedBytes(), 48 * MIB);
  const reads = w.seen.reads;
  assert.deepEqual(await w.ask("full.pdf"), { ok: true, viewer: "file", why: "busy" });
  assert.equal(w.seen.reads, reads, "the busy answer reads nothing");
  assert.ok(urls.every((url) => bufferOf(w.previews, url)), "nothing was evicted");
  assert.equal(w.previews.claim(urls[1], 7), true);
  w.previews.releaseTab(7);
  assert.equal((await w.ask("full.pdf")).viewer, "browser");
  assert.equal(w.previews.reservedBytes(), 48 * MIB);
});

test("cap9 (v): the token dying mid-read releases the reservation and issues no further READ", SKIP, async (t) => {
  const { createFakeClock } = require("./support/fake-clock.js");
  const clock = createFakeClock();
  const w = await world(t, { "doc.pdf": pdf(4 * MIB) }, { clock, pace: (send, data) => clock.setTimeout(() => send(data), 200) });
  const answer = w.ask("doc.pdf");
  await clock.advance(1_000);
  assert.equal(w.seen.reads, 6);
  assert.equal(w.previews.reservedBytes(), 4 * MIB);
  w.previews.killAll();
  await clock.advance(200);
  assert.deepEqual(await answer, { error: "Interrupted" });
  assert.equal(w.previews.reservedBytes(), 0);
  await clock.advance(5_000);
  assert.equal(w.seen.reads, 6, "the READ in flight was the last");
  assert.equal(w.link.state().state, "ready");
});

test("cap9 (vi): two previews on one machine never read at once", SKIP, async (t) => {
  const { createFakeClock } = require("./support/fake-clock.js");
  const clock = createFakeClock();
  const w = await world(t, { "a.pdf": pdf(MIB), "b.png": Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(1000)]) },
    { clock, pace: (send, data) => clock.setTimeout(() => send(data), 100) });
  const first = w.ask("a.pdf");
  await clock.advance(250);
  assert.deepEqual(await w.ask("b.png"), { ok: true, viewer: "file", why: "busy" });
  await clock.advance(10_000);
  assert.equal((await first).viewer, "browser");
  const second = w.ask("b.png");
  await clock.advance(1_000);
  assert.equal((await second).viewer, "browser");
  assert.equal(w.seen.peak, 1, "one preview file handle open at a time");
});

test("routing: non-browser types open as files, HTML is machine-html, private refuses, no web tab answers so", SKIP, async (t) => {
  const w = await setup(t);
  const session = await w.hello(MACHINE);
  const root = await addNotes(w, session);
  const ask = (rel) => w.answer({ op: "open", session, root, rel }).then((answer) => answer.body);
  assert.deepEqual(await ask("a.md"), { ok: true, viewer: "file", why: null });
  assert.deepEqual(await ask("page.html"), { ok: true, viewer: "file", why: "machine-html" });
  assert.deepEqual(await ask("pic.svg"), { ok: true, viewer: "file", why: "machine-html" });
  assert.deepEqual(await ask(".asap/x.pdf"), { error: "PermissionDenied", why: "private" });
  assert.deepEqual(await ask("x.pdf"), { ok: true, viewer: "file", why: "no-web-tab" });
});
