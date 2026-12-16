// The `open` op on a local root (ADR 0113 BF4–BF12): main alone says whether a file opens in the web
// tab or as a file, and why not. The browser needs a browser type AND agreeing first bytes; the answer
// carries a URL or a closed why, never a path.
const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ID_A, localWorld } = require("./support/local-fs-world.js");

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
const PDF = Buffer.from("%PDF-1.7\n%\xe2\xe3\n1 0 obj\n", "latin1");
const FILES = {
  "site/index.html": "<!doctype html><p>hi</p>",
  "site/prefixed.html": Buffer.concat([PDF, Buffer.from("<script>1</script>")]),
  "doc.pdf": PDF,
  "UPPER.PDF": PDF,
  "late.pdf": Buffer.concat([Buffer.alloc(1100, 0x20), PDF]),
  "fake.pdf": "<html>not a pdf</html>",
  "pic.png": PNG,
  "html.png": "<!doctype html><script>alert(1)</script>",
  "svg.png": "<svg xmlns='http://www.w3.org/2000/svg'/>",
  "art.svg": "<svg xmlns='http://www.w3.org/2000/svg'/>",
  "notes.md": "# notes",
  "empty.pdf": "",
};

describe("the open op (ADR 0113)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let dir, minted;
  const preview = (folder, name, options) => { minted.push([path.relative(dir, folder), name, options]); return `asap-preview://p${"a".repeat(26)}/${encodeURIComponent(name)}`; };
  const open = async (rel, dep = preview) => {
    const { ask, session } = await localWorld(dir, dep);
    return (await ask({ op: "open", session, root: ID_A, rel })).body;
  };
  const asFile = (why) => ({ ok: true, viewer: "file", why });
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "host-fs-open-")));
    for (const [rel, body] of Object.entries(FILES)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), body);
    }
    minted = [];
  });

  it("opens HTML in the browser with a folder token, and PDF, PNG, SVG with a one-file token (BF5 BF24)", async () => {
    assert.deepEqual(await open("site/index.html"), { ok: true, viewer: "browser", url: `asap-preview://p${"a".repeat(26)}/index.html` });
    for (const rel of ["doc.pdf", "UPPER.PDF", "pic.png", "art.svg"]) assert.equal((await open(rel)).viewer, "browser", rel);
    assert.deepEqual(minted, [["site", "index.html", undefined], ["", "doc.pdf", { single: true }], ["", "UPPER.PDF", { single: true }], ["", "pic.png", { single: true }], ["", "art.svg", { single: true }]]);
    assert.ok(!JSON.stringify(await open("doc.pdf")).includes(dir));
  });

  it("answers a non-browser type as a file with no why, and mints nothing (BF8)", async () => {
    assert.deepEqual(await open("notes.md"), asFile(null));
    assert.deepEqual(minted, []);
  });

  it("refuses the polyglots and a PDF whose magic is missing or past 1024 bytes (BF6 BF7)", async () => {
    for (const rel of ["html.png", "svg.png", "fake.pdf", "late.pdf", "empty.pdf"]) assert.deepEqual(await open(rel), asFile("mismatch"), rel);
    assert.deepEqual(minted, []);
    assert.equal((await open("site/prefixed.html")).viewer, "browser");
    assert.deepEqual(minted, [["site", "prefixed.html", undefined]]);
  });

  it("answers no-web-tab when the build has no web tab or the registry mints nothing (BF9)", async () => {
    assert.deepEqual(await open("doc.pdf", null), asFile("no-web-tab"));
    assert.deepEqual(await open("doc.pdf", () => null), asFile("no-web-tab"));
  });

  it("refuses .git, .asap internals and the engine logins by name before any mint (BF12)", async () => {
    for (const rel of [".git/x.html", ".asap/cache.html", ".asap-open.json.pdf", "page.asap-tmp.pdf", "nested/.ASAP/x.pdf"]) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), PDF);
    }
    assert.deepEqual(await open(".git/x.html"), { error: "PermissionDenied", why: "git" });
    for (const rel of [".asap/cache.html", "nested/.ASAP/x.pdf"]) assert.deepEqual(await open(rel), { error: "PermissionDenied", why: "private" }, rel);
    fs.symlinkSync(path.join(dir, ".asap", "cache.html"), path.join(dir, "innocent.html"));
    assert.deepEqual(await open("innocent.html"), { error: "PermissionDenied", why: "private" });
    assert.deepEqual(minted, []);
  });

  it("names a link whose target is outside the root, and leaves a broken link NotFound (#264)", async () => {
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "host-fs-open-out-")));
    fs.writeFileSync(path.join(outside, "away.pdf"), PDF);
    fs.symlinkSync(path.join(outside, "away.pdf"), path.join(dir, "away.pdf"));
    fs.symlinkSync(path.join(dir, "gone-target.pdf"), path.join(dir, "broken.pdf"));
    assert.deepEqual(await open("away.pdf"), { error: "PermissionDenied", why: "link-outside" });
    assert.equal((await open("broken.pdf")).error, "NotFound");
    assert.deepEqual(minted, []);
    fs.rmSync(outside, { recursive: true });
  });

  it("refuses a folder, a FIFO without blocking, a missing file and an unknown root", async () => {
    fs.mkdirSync(path.join(dir, "folder.html"));
    assert.deepEqual(await open("folder.html"), { error: "Unsupported", why: "not-previewable" });
    if (process.platform !== "win32") {
      require("node:child_process").execFileSync("mkfifo", [path.join(dir, "pipe.pdf")]);
      assert.deepEqual(await open("pipe.pdf"), { error: "Unsupported", why: "not-previewable" });
    }
    assert.equal((await open("gone.pdf")).error, "NotFound");
    const { ask, session } = await localWorld(dir, preview);
    assert.deepEqual((await ask({ op: "open", session, root: "b".repeat(16), rel: "doc.pdf" })).body, { error: "PermissionDenied" });
    assert.equal((await ask({ op: "open", session, root: ID_A, rel: "doc.pdf", extra: 1 })).status, 400);
    assert.deepEqual(minted, []);
  });
});
