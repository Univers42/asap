"use strict";
// ADR 0112 HL4 and HL7: refresh(token, byTab) drops a token's cached bytes and resets its read counter
// for the tab that owns it, and nothing else does; a killed token stays dead.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createPreviewRegistry, tokenOf } = require("../desktop-browser-preview.js");
const { createPreviewHandler } = require("../desktop-browser-preview-serve.js");
const { typeOf } = require("../desktop-browser-types.js");
const { createFakeClock } = require("./support/fake-clock");

const UNBOUND_MS = 60 * 1000;

function machinePage() {
  const clock = createFakeClock(1000);
  const registry = createPreviewRegistry({ timers: clock });
  const calls = [];
  const fetch = async (segments, machine) => {
    calls.push(segments.join("/"));
    const body = Buffer.from(`v${calls.length}`);
    return { item: machine.reserve(body.length).fill(segments.join("/"), body, typeOf(segments.at(-1))) };
  };
  const url = registry.mintSource({ fetch }, "index.html");
  const handler = createPreviewHandler({ entryOf: registry.entryOf });
  const base = url.slice(0, url.lastIndexOf("/"));
  const ask = (rel) => handler(new Request(`${base}/${rel}`));
  return { clock, registry, calls, url, token: tokenOf(url), ask };
}

test("HL4: the owning tab gets ok, the cache is dropped, the next ask reads fresh bytes", async () => {
  const w = machinePage();
  w.registry.claim(w.url, 7);
  assert.equal(await (await w.ask("index.html")).text(), "v1");
  assert.equal(await (await w.ask("index.html")).text(), "v1", "cached before the refresh");
  assert.equal(w.registry.refresh(w.token, 7), "ok");
  assert.equal(await (await w.ask("index.html")).text(), "v2");
  assert.ok(w.registry.isBoundTo(w.url, 7), "the binding stays");
  w.registry.killAll();
});

test("HL4: another tab gets not-owner and the cache stays", async () => {
  const w = machinePage();
  w.registry.claim(w.url, 7);
  await w.ask("index.html");
  assert.equal(w.registry.refresh(w.token, 8), "not-owner");
  assert.equal(await (await w.ask("index.html")).text(), "v1");
  w.registry.killAll();
});

test("HL4: an unbound token is not-owner and still dies 60 s after minting", async () => {
  const w = machinePage();
  await w.clock.advance(UNBOUND_MS - 1);
  assert.equal(w.registry.refresh(w.token, 7), "not-owner");
  assert.equal(w.registry.refresh(w.token, null), "not-owner");
  assert.ok(w.registry.entryOf(w.token), "alive until its timer");
  await w.clock.advance(1);
  assert.equal(w.registry.entryOf(w.token), null, "the refresh did not extend it");
  assert.equal(w.registry.refresh(w.token, 7), "gone");
});

test("HL4: a killed token, an unknown one and a pending reservation are gone, never revived", () => {
  const registry = createPreviewRegistry();
  const url = registry.mint("/tmp", "page.html");
  registry.claim(url, 3);
  registry.releaseTab(3);
  assert.equal(registry.refresh(tokenOf(url), 3), "gone");
  assert.equal(registry.entryOf(tokenOf(url)), null);
  assert.equal(registry.refresh("p" + "a".repeat(26), 3), "gone");
  assert.equal(registry.refresh(undefined, 3), "gone");
  const pending = registry.reserve(4);
  assert.equal(registry.size(), 1);
  registry.killAll();
  assert.equal(pending.dead(), true);
});

test("HL4: a folder token keeps its root and binding through a refresh", () => {
  const registry = createPreviewRegistry();
  const url = registry.mint("/srv/site", "page.html");
  registry.claim(url, 3);
  assert.equal(registry.refresh(tokenOf(url), 3), "ok");
  assert.equal(registry.folderOf(tokenOf(url)), "/srv/site");
  assert.ok(registry.isBoundTo(url, 3));
  registry.killAll();
});

test("HL4: an asset streaming during a refresh stays counted until it drains, then is freed", async () => {
  const w = machinePage();
  w.registry.claim(w.url, 7);
  const machine = w.registry.entryOf(w.token).machine;
  const item = machine.reserve(10).fill("big.js", Buffer.alloc(10), typeOf("big.js"));
  assert.equal(w.registry.reservedBytes(), 10);
  assert.equal(w.registry.refresh(w.token, 7), "ok");
  assert.equal(machine.cached("big.js"), null, "not served after the refresh");
  assert.equal(w.registry.reservedBytes(), 10, "still streaming: still counted");
  machine.unpin(item);
  assert.equal(w.registry.reservedBytes(), 0);
  w.registry.killAll();
});

test("HL7: a page that reloads itself gets 429 after 256 reads; only refresh resets the count", async () => {
  const w = machinePage();
  w.registry.claim(w.url, 7);
  let reload = 0;
  for (; reload < 300; reload += 1) {
    if ((await w.ask(`index.html`)).status === 429) break;
    if ((await w.ask(`busted-${reload}.css`)).status === 429) break;
  }
  assert.equal(w.calls.length, 256, "exactly 256 reads went over the link");
  assert.equal((await w.ask("late.css")).status, 429);
  assert.equal(w.registry.refresh(w.token, 7), "ok");
  assert.equal((await w.ask("late.css")).status, 200);
  w.registry.killAll();
});
