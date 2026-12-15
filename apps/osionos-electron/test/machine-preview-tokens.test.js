"use strict";
// ADR 0113 BF31, BF35, BF36, BF40: a machine page's token in the preview registry. Its assets are read
// on demand into a per-token cache inside the one 48 MiB budget: 256 reads per token, 16 MiB per
// asset reserved before its read, a pinned asset never evicted, an idle one evicted oldest-first.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createPreviewRegistry, tokenOf, BUFFER_BUDGET } = require("../desktop-browser-preview.js");

const MIB = 1 << 20;
const source = { fetch: async () => ({ status: 404 }) };
const machineOf = (registry, url) => registry.entryOf(tokenOf(url)).machine;
const type = { contentType: "text/css" };

test("mintSource answers a URL whose token carries the source and nothing on disk", () => {
  const registry = createPreviewRegistry();
  const url = registry.mintSource(source, "index.html");
  assert.match(url, /^asap-preview:\/\/p[a-z2-7]{26}\/index\.html$/u);
  const entry = registry.entryOf(tokenOf(url));
  assert.equal(entry.source, source);
  assert.equal(entry.folder, null);
  assert.equal(entry.buffer, null);
  registry.killAll();
});

test("BF35: 256 reads per token, then spend() is false; a cached answer spends nothing", () => {
  const registry = createPreviewRegistry();
  const machine = machineOf(registry, registry.mintSource(source, "index.html"));
  const hold = machine.reserve(10);
  const item = hold.fill("a.css", Buffer.alloc(10), type);
  machine.unpin(item);
  for (let i = 0; i < 256; i += 1) assert.equal(machine.spend(), true, `read ${i + 1}`);
  assert.equal(machine.spend(), false);
  assert.equal(machine.cached("a.css").buffer.length, 10);
  registry.killAll();
});

test("BF36: a reservation counts until its stream ends; the token dying frees an undrained one", () => {
  const registry = createPreviewRegistry();
  const url = registry.mintSource(source, "index.html");
  const machine = machineOf(registry, url);
  const hold = machine.reserve(4 * MIB);
  assert.equal(registry.reservedBytes(), 4 * MIB);
  const item = hold.fill("a.js", Buffer.alloc(4 * MIB), type);
  assert.equal(registry.reservedBytes(), 4 * MIB, "pinned while its answer streams");
  machine.unpin(item);
  assert.equal(registry.reservedBytes(), 0, "drained: idle in the cache, evictable");
  machine.cached("a.js");
  assert.equal(registry.reservedBytes(), 4 * MIB, "a cache hit pins it again");
  const pending = machine.reserve(MIB);
  registry.killAll();
  assert.equal(registry.reservedBytes(), 0, "undrained and pending both freed at token death");
  assert.equal(pending.dead(), true);
  assert.equal(pending.fill("b.js", Buffer.alloc(MIB), type), null);
});

test("BF36: past the budget the answer is null and nothing pinned is evicted; idle cache gives way", () => {
  const registry = createPreviewRegistry();
  const machine = machineOf(registry, registry.mintSource(source, "index.html"));
  const pinned = [0, 1, 2].map((i) => machine.reserve(16 * MIB).fill(`p${i}`, Buffer.alloc(1), type));
  assert.equal(registry.reservedBytes(), BUFFER_BUDGET);
  assert.equal(machine.reserve(1), null);
  machine.unpin(pinned[0]);
  const next = machine.reserve(MIB);
  assert.ok(next, "the idle item was evicted to make room");
  assert.equal(machine.cached("p0"), null, "evicted");
  assert.ok(machine.cached("p1"), "pinned ones stay");
  registry.killAll();
});

test("BF40: release() frees a reservation that never filled", () => {
  const registry = createPreviewRegistry();
  const machine = machineOf(registry, registry.mintSource(source, "index.html"));
  const hold = machine.reserve(MIB);
  hold.release();
  assert.equal(registry.reservedBytes(), 0);
  assert.equal(hold.dead(), true);
  assert.equal(machine.dead(), false);
  registry.killAll();
  assert.equal(machine.dead(), true);
});

// The asap-preview handler's machine branch (BF32, BF33, BF35, BF36, BF41): every answer carries the
// LP1 headers from the type of what was read; a refusal reads nothing.
const { createPreviewHandler } = require("../desktop-browser-preview-serve.js");
const { typeOf } = require("../desktop-browser-types.js");

function served(fetch) {
  const registry = createPreviewRegistry();
  const calls = [];
  const url = registry.mintSource({ fetch: async (segments, machine) => { calls.push(segments.join("/")); return fetch(segments, machine); } }, "index.html");
  const handler = createPreviewHandler({ folderOf: registry.folderOf, entryOf: registry.entryOf });
  const base = url.slice(0, url.lastIndexOf("/"));
  const ask = (rel, method = "GET") => handler(new Request(`${base}/${rel}`, { method }));
  // A URL parser folds ../ away before a handler sees it; a raw string reaches segmentsOf as sent.
  const raw = (rel) => handler({ method: "GET", url: `${base}/${rel}` });
  return { registry, calls, ask, raw, machine: machineOf(registry, url) };
}
const reads = (body) => (segments, machine) => {
  const hold = machine.reserve(body.length);
  return { item: hold.fill(segments.join("/"), body, typeOf(segments.at(-1))) };
};

test("serve: an asset is read once, cached, and answered with its own type and the LP1 headers", async () => {
  const w = served(reads(Buffer.from("<h1>x</h1>")));
  for (let i = 0; i < 2; i += 1) {
    const response = await w.ask("index.html");
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "<h1>x</h1>");
    assert.equal(response.headers.get("content-type"), typeOf("index.html").contentType);
    assert.equal(response.headers.get("content-security-policy"), "sandbox allow-scripts allow-forms");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  }
  assert.deepEqual(w.calls, ["index.html"]);
  assert.equal(w.registry.reservedBytes(), 0, "drained: the reservation is released (BF36)");
  w.registry.killAll();
});

test("serve: a dot segment, an encoded slash and ../ are 404 before any read (BF33, LP4)", async () => {
  const w = served(reads(Buffer.from("k")));
  for (const rel of [".ssh/id_ed25519", "a/.git/config", "a%2fb.css", "../x.css", "css/../../x.css", "%2e%2e/x.css"]) {
    assert.equal((await w.raw(rel)).status, 404, rel);
  }
  assert.deepEqual(w.calls, []);
  w.registry.killAll();
});

test("serve: a refused or failed read is the same 404, a full lane is 503, past 256 reads is 429", async () => {
  const statuses = { "gone.css": () => ({ status: 404 }), "busy.css": () => ({ status: 503 }), "boom.css": () => { throw new Error("x"); } };
  const w = served((segments) => statuses[segments.join("/")]?.() ?? { status: 404 });
  assert.equal((await w.ask("gone.css")).status, 404);
  assert.equal((await w.ask("busy.css")).status, 503);
  assert.equal((await w.ask("boom.css")).status, 404);
  for (let i = 3; i < 256; i += 1) await w.ask(`m${i}.css`);
  const calls = w.calls.length;
  assert.equal((await w.ask("late.css")).status, 429);
  assert.equal(w.calls.length, calls, "no read past the budget");
  w.registry.killAll();
});

test("serve: HEAD unpins at once; a token dying mid-stream ends the body and frees it (BF36, BF40)", async () => {
  const w = served(reads(Buffer.alloc(3 * MIB, 0x61)));
  const head = await w.ask("big.js", "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), String(3 * MIB));
  assert.equal(w.registry.reservedBytes(), 0);
  const response = await w.ask("big.js");
  const reader = response.body.getReader();
  await reader.read();
  assert.equal(w.registry.reservedBytes(), 3 * MIB, "pinned while streaming");
  w.registry.killAll();
  assert.equal(w.registry.reservedBytes(), 0);
  await assert.rejects(async () => { for (;;) { const { done } = await reader.read(); if (done) throw new Error("ended clean"); } });
});
