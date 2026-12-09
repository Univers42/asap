"use strict";
// groot ADR 0092 F13: an .omd file from a synced folder is untrusted input. A huge file is
// skipped, not read; a block tree kept in asap_content is served only when well formed and only
// after the same link-field cleaning the Markdown path applies; deep nesting cannot blow the stack.
// Needs the bundled codec: CODEC_DEPS=<dir> node native/build-codec.mjs
const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const NATIVE = path.join(__dirname, "..", "native");
const load = (file) => import(pathToFileURL(path.join(NATIVE, file)).href);
let codec, openWorkspace, MAX_PAGE_BYTES, MAX_DEPTH;

before(async () => {
  codec = await load(path.join(".generated", "omdCodec.mjs"));
  ({ openWorkspace } = await load("pageFiles.mjs"));
  ({ MAX_PAGE_BYTES, MAX_DEPTH } = await load("workspaceFs.mjs"));
});

function rig() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "asap-untrusted-"));
  const open = () => openWorkspace({ root, workspaceId: "w1", ownerId: "u1", codec, trash: async (p) => fs.rmSync(p, { recursive: true }) });
  return { root, open };
}

// A page whose blocks Markdown cannot hold (a colour), so its file carries asap_content; then
// asap_content is swapped for `blocks` while the body, and so asap_body_hash, stay valid.
function plantContent(blocks) {
  const { root, open } = rig();
  const { page } = open().create({ workspaceId: "w1", title: "Planted", content: [{ id: "b1", type: "paragraph", content: "body text", color: "red" }] });
  const file = path.join(root, "Planted.omd");
  const text = fs.readFileSync(file, "utf8");
  assert.match(text, /^asap_content: /m, "the round trip keeps asap_content");
  fs.writeFileSync(file, text.replace(/^asap_content: .*$/m, `asap_content: ${JSON.stringify(blocks)}`));
  return open().get(page._id).content;
}

function nested(depth) {
  let block = { id: "leaf", type: "to_do", content: "deep", checked: false };
  for (let i = 0; i < depth; i += 1) block = { id: `n${i}`, type: "toggle", content: "", children: [block] };
  return [block];
}

// The same shape as text: JSON.stringify recurses, and Node 24's stack ends before 10 000 levels.
function nestedJson(depth) {
  let open = "";
  for (let i = depth - 1; i >= 0; i -= 1) open += `{"id":"n${i}","type":"toggle","content":"","children":[`;
  return `[${open}{"id":"leaf","type":"to_do","content":"deep","checked":false}${"]}".repeat(depth)}]`;
}

describe("synced .omd files are untrusted (F13)", () => {
  it("skips a page over MAX_PAGE_BYTES and serves the rest", () => {
    const { root, open } = rig();
    open().create({ workspaceId: "w1", title: "Small", content: [] });
    const fd = fs.openSync(path.join(root, "Huge.omd"), "w");
    fs.ftruncateSync(fd, MAX_PAGE_BYTES + 1);
    fs.closeSync(fd);
    assert.deepEqual(open().list().map((p) => p.title), ["Small"]);
  });

  it("serves a well-formed asap_content as written", () => {
    const blocks = [{ id: "b1", type: "paragraph", content: "kept", color: "blue" }];
    assert.deepEqual(plantContent(blocks), blocks);
  });

  it("falls back to the Markdown body when asap_content is malformed", () => {
    for (const bad of [[{ id: "b1", type: "paragraph", children: "x" }], [{ id: 7, type: "paragraph" }], [null], { id: "b1" }, nested(MAX_DEPTH + 1)]) {
      const content = plantContent(bad);
      assert.equal(content.length, 1);
      assert.equal(content[0].content, "body text");
    }
  });

  it("drops a bogus embed snapshot from asap_content", () => {
    const [block] = plantContent([{ id: "e1", type: "embed", content: "", embed: { kind: "evil", html: "<script>x</script>" }, embedHeight: "Infinity" }]);
    assert.equal(block.id, "e1");
    assert.equal(block.embed, undefined);
    assert.equal(block.embedHeight, undefined);
  });

  it("a 10 000-deep asap_content is refused, and tasks still list", () => {
    const { root, open } = rig();
    const store = open();
    store.create({ workspaceId: "w1", title: "Shallow", content: nested(3) });
    const file = path.join(root, "Deep.omd");
    fs.writeFileSync(file, fs.readFileSync(path.join(root, "Shallow.omd"), "utf8")
      .replace(/^id: .*$/m, 'id: "deep-page"')
      .replace(/^title: .*$/m, 'title: "Deep"')
      .replace(/^asap_content: .*$/m, `asap_content: ${nestedJson(10_000)}`));
    const reopened = open();
    assert.equal(reopened.get("deep-page").content[0].id, "n2", "served from the Markdown body");
    assert.deepEqual(reopened.tasks().map((t) => t.page_id).sort(), ["deep-page", reopened.list().find((p) => p.title === "Shallow")._id].sort());
  });
});
