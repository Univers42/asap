"use strict";
// ADR 0113 BF31-BF43 (ruling browser-first-machine-html BF42 (i)-(vi)): an HTML page on a machine root
// opens in the web tab and its assets are read over the real link, on a fake clock and a fake ssh
// child, into the real preview registry and the real asap-preview handler. Every SFTP request is
// counted, so a refusal is proven to have read nothing.
const test = require("node:test");
const assert = require("node:assert/strict");
const { flush, createFakeClock } = require("./support/fake-clock.js");
const { serveSftp } = require("./support/fake-ssh-child.js");
const { reply, DEFAULT_TREE } = require("./support/fake-sftp-server.js");
const { open } = require("./support/machine-link-harness.js");
const { MACHINE, setup } = require("./support/machine-fs-world.js");
const { createPreviewRegistry, tokenOf } = require("../desktop-browser-preview.js");
const { createPreviewHandler } = require("../desktop-browser-preview-serve.js");

const SKIP = { skip: process.platform === "win32" && "Windows is off this round (LF23)", timeout: 20_000 };
const MIB = 1 << 20;
const PAGE = "<link rel=stylesheet href=css/a.css><script src=js/a.js></script><img src=img/a.png>";
const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(64)]);
const SITE = { "site/index.html": PAGE, "site/css/a.css": "h1{}", "site/js/a.js": "1;", "site/img/a.png": PNG, "top.css": "p{}" };

// /r holds `files`. `links` maps an asked path to what realpath answers (a symlink); `swap(path, n)`
// may answer the n-th realpath of a path differently; a path in neither, nor in the tree, is no-such-file.
// `pace` answers one READ.
function machineServer(files, { links = {}, swap = null, pace = (send, data) => send(data) } = {}) {
  const tree = { ...DEFAULT_TREE };
  for (const [name, data] of Object.entries(files)) tree[`/r/${name}`] = { kind: "file", data: Buffer.from(data) };
  const seen = { reads: 0, opens: 0, opened: [], live: 0, peak: 0, realpaths: new Map() };
  const handlers = {
    realpath: (req, send) => {
      const count = (seen.realpaths.get(req.text) ?? 0) + 1;
      seen.realpaths.set(req.text, count);
      const name = swap?.(req.text, count) ?? links[req.text] ?? (req.text === "." ? "/r" : req.text);
      if (name === req.text && !tree[name]) return send(reply.status(req.id, 2));
      return send(reply.name(req.id, [{ name, kind: "file" }]));
    },
    open: (req, send) => {
      seen.opens += 1;
      seen.opened.push(req.text);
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
  const { link, clock } = await open(t, { script: server.script, ...(options.clock && { clock: options.clock }) });
  await flush();
  assert.equal(link.state().state, "ready");
  const w = await setup(t, { link, clock, host: { previewBuffer: previews.reserve, previewSource: previews.mintSource } });
  const { id } = await w.store.add({ machine: MACHINE, path: "/r", label: "r" });
  const session = await w.hello(MACHINE);
  const ask = (rel) => w.answer({ op: "open", session, root: id, rel }).then((answer) => answer.body);
  const list = (rel) => w.answer({ op: "list", session, root: id, rel }).then((answer) => answer.body);
  const handler = createPreviewHandler({ entryOf: previews.entryOf });
  // Under a page's token: `get` through a URL parser (as Chromium sends it), `raw` exactly as written.
  const pageOf = async (rel) => {
    const opened = await ask(rel);
    assert.equal(opened.viewer, "browser", JSON.stringify(opened));
    const base = opened.url.slice(0, opened.url.lastIndexOf("/"));
    return {
      url: opened.url,
      get: (asset, method = "GET") => handler(new Request(`${base}/${asset}`, { method })),
      raw: (asset) => handler({ method: "GET", url: `${base}/${asset}` }),
    };
  };
  return { ask, list, pageOf, previews, seen: server.seen, clock };
}

test("BF42 (i): a machine page opens in the web tab and its relative CSS, JS and image are served typed", SKIP, async (t) => {
  const w = await world(t, SITE);
  const page = await w.pageOf("site/index.html");
  assert.match(page.url, /^asap-preview:\/\/p[a-z2-7]{26}\/index\.html$/u);
  const expected = [["index.html", "text/html", PAGE], ["css/a.css", "text/css", "h1{}"], ["js/a.js", "text/javascript", "1;"]];
  for (const [asset, type, body] of expected) {
    const response = await page.get(asset);
    assert.equal(response.status, 200, asset);
    assert.equal(response.headers.get("content-type"), type);
    assert.equal(response.headers.get("content-security-policy"), "sandbox allow-scripts allow-forms", "BF41: LP1 on every answer");
    assert.equal(await response.text(), body);
  }
  const image = await page.get("img/a.png");
  assert.ok(Buffer.from(await image.arrayBuffer()).equals(PNG));
  const reads = w.seen.opens;
  assert.equal(await (await page.get("css/a.css")).text(), "h1{}");
  assert.equal(w.seen.opens, reads, "a second ask is answered from the token's cache");
  assert.equal(w.previews.reservedBytes(), 0, "every drained body released its reservation");
});

test("BF43: an SVG opens as one buffered file; HTML and SVG no longer answer machine-html", SKIP, async (t) => {
  const svg = "<svg xmlns='http://www.w3.org/2000/svg'/>";
  const w = await world(t, { "pic.svg": svg, "big.svg": Buffer.alloc(16 * MIB + 1, 0x20) });
  const opened = await w.ask("pic.svg");
  assert.equal(opened.viewer, "browser");
  assert.equal(w.previews.entryOf(tokenOf(opened.url)).buffer.toString(), svg);
  const reads = w.seen.reads;
  assert.deepEqual(await w.ask("big.svg"), { ok: true, viewer: "file", why: "too-large" });
  assert.equal(w.seen.reads, reads);
});

test("BF42 (ii): ../, an encoded slash and a dot-dot climb out of the token root are 404 with no open", SKIP, async (t) => {
  const w = await world(t, SITE);
  const page = await w.pageOf("site/index.html");
  const opens = w.seen.opens;
  for (const asset of ["../top.css", "css/../../top.css", "css%2fa.css", "%2e%2e/top.css", "css%5ca.css"]) {
    assert.equal((await page.raw(asset)).status, 404, asset);
  }
  assert.equal((await page.get("../top.css")).status, 404, "a parser-folded ../ still stays under site/");
  assert.equal(w.seen.opens, opens, "no SFTP open for a refused path");
});

test("BF33: a dotfile, a private name, an unknown type and media are 404 with zero opens", SKIP, async (t) => {
  const w = await world(t, { ...SITE, "site/.env": "K=v", "site/engine-logins.txt": "x", "site/a.bin": "x", "site/a.mp4": "x" });
  const page = await w.pageOf("site/index.html");
  const opens = w.seen.opens;
  for (const asset of [".env", "engine-logins.txt", "a.bin", "a.mp4"]) assert.equal((await page.get(asset)).status, 404, asset);
  assert.equal(w.seen.opens, opens);
});

test("BF42 (iii): k.js -> ../.ssh/id_ed25519 and a link out of the page's folder are 404 with zero opens", SKIP, async (t) => {
  const links = { "/r/site/k.js": "/r/.ssh/id_ed25519", "/r/site/up.css": "/r/top.css", "/r/site/in.js": "/r/site/.git/x.js" };
  const w = await world(t, { ...SITE, ".ssh/id_ed25519": "SECRET", "site/.git/x.js": "1;" }, { links });
  const page = await w.pageOf("site/index.html");
  const opens = w.seen.opens;
  for (const asset of ["k.js", "up.css", "in.js"]) assert.equal((await page.get(asset)).status, 404, asset);
  assert.equal(w.seen.opens, opens);
  assert.ok(!w.seen.opened.some((name) => name.includes(".ssh")), "the key was never opened");
});

test("BF42 (iv): a swap between the two realpaths is 404 and frees its reservation (BF39)", SKIP, async (t) => {
  const swap = (asked, count) => (asked === "/r/site/css/a.css" && count === 2 ? "/r/site/css/b.css" : null);
  const w = await world(t, { ...SITE, "site/css/b.css": "evil{}" }, { swap });
  const page = await w.pageOf("site/index.html");
  const response = await page.get("css/a.css");
  assert.equal(response.status, 404);
  assert.equal(w.seen.realpaths.get("/r/site/css/a.css"), 2, "checked once before and once after the READs");
  assert.equal(w.previews.reservedBytes(), 0);
});

test("BF36: past 16 MiB an asset is 404 after open and fstat, never a READ", SKIP, async (t) => {
  const w = await world(t, { ...SITE, "site/big.js": Buffer.alloc(16 * MIB + 1, 0x20) });
  const page = await w.pageOf("site/index.html");
  const reads = w.seen.reads;
  assert.equal((await page.get("big.js")).status, 404);
  assert.equal(w.seen.reads, reads);
  assert.equal(w.seen.live, 0, "the handle was closed");
});

test("BF36 BF40: closing the tab frees an undrained body and skips every queued read", SKIP, async (t) => {
  const clock = createFakeClock();
  const assets = Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`site/q${i}.js`, Buffer.alloc(2 * MIB, 0x31)]));
  const w = await world(t, { ...SITE, ...assets }, { clock, pace: (send, data) => clock.setTimeout(() => send(data), 100) });
  const opening = w.pageOf("site/index.html");
  await clock.advance(200);
  const page = await opening;
  const first = page.get("q0.js");
  // 2 MiB is 64 READs of 32 KiB at 100 ms each: the asset is buffered whole before it is answered.
  await clock.advance(7_000);
  const body = (await first).body.getReader();
  await body.read();
  assert.equal(w.previews.reservedBytes(), 2 * MIB, "pinned while the page reads it");
  const queued = [1, 2, 3].map((i) => page.get(`q${i}.js`));
  await clock.advance(50);
  w.previews.killAll();
  assert.equal(w.previews.reservedBytes(), 0);
  const reads = w.seen.reads;
  await clock.advance(5_000);
  for (const answer of await Promise.all(queued)) assert.equal(answer.status, 404);
  assert.ok(w.seen.reads - reads <= 1, `at most the in-flight READ finishes, saw ${w.seen.reads - reads}`);
  assert.equal(w.previews.reservedBytes(), 0);
});

test("BF34 (v): 50 assets at once hold one slot, 32 wait, the rest are 503, and a listing is not starved", SKIP, async (t) => {
  const clock = createFakeClock();
  const assets = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`site/a${i}.css`, "p{}"]));
  const w = await world(t, { ...SITE, ...assets }, { clock, pace: (send, data) => clock.setTimeout(() => send(data), 100) });
  const opening = w.pageOf("site/index.html");
  await clock.advance(200);
  const page = await opening;
  const answers = Array.from({ length: 50 }, (_, i) => page.get(`a${i}.css`).then((response) => response.status));
  await flush();
  let listed = null;
  w.list("").then((body) => { listed = body; });
  await clock.advance(100);
  assert.ok(listed?.ok, "the listing answered within one asset's READ");
  await clock.advance(10_000);
  const statuses = await Promise.all(answers);
  assert.equal(statuses.filter((status) => status === 200).length, 33, "one running and 32 waiting");
  assert.equal(statuses.filter((status) => status === 503).length, 17);
  assert.equal(w.seen.peak, 1, "one preview handle open at a time");
});

test("BF42 (vi) BF35: a token reads 256 assets; the 257th is 429 and reads nothing", SKIP, async (t) => {
  const assets = Object.fromEntries(Array.from({ length: 257 }, (_, i) => [`site/m${i}.css`, "p{}"]));
  const w = await world(t, { ...SITE, ...assets });
  const page = await w.pageOf("site/index.html");
  // The page itself (index.html) is the token's first read when the tab asks for it.
  assert.equal((await page.get("index.html")).status, 200);
  for (let i = 0; i < 255; i += 1) assert.equal((await page.get(`m${i}.css`)).status, 200, `m${i}`);
  const opens = w.seen.opens;
  assert.equal((await page.get("m255.css")).status, 429);
  assert.equal(w.seen.opens, opens);
  assert.equal((await page.get("m0.css")).status, 200, "a cached asset still answers");
});
