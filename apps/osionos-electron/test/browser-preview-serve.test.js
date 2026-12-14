"use strict";
// The asap-preview handler (ADR 0112 LP1, LP2, LP4, LP5): every refusal in LP4's order, and the
// headers on every answer, over a real temp folder.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createPreviewHandler, MAX_BYTES } = require("../desktop-browser-preview-serve");

const TOKEN = `p${"a".repeat(26)}`;
const DEAD = `p${"b".repeat(26)}`;
const SANDBOX = "sandbox allow-scripts allow-forms";
const posix = process.platform !== "win32";

const ask = (handler, rel, method = "GET") => handler(new Request(`asap-preview://${TOKEN}/${rel}`, { method }));

describe("the preview handler (LP1, LP2, LP4)", () => {
  let top, folder, outside, handler;
  before(() => {
    top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "preview-serve-")));
    folder = path.join(top, "site");
    outside = path.join(top, "secret.txt");
    fs.mkdirSync(path.join(folder, "css"), { recursive: true });
    fs.writeFileSync(path.join(folder, "index.html"), "<h1>hi</h1>");
    fs.writeFileSync(path.join(folder, "css", "a.css"), "h1{}");
    fs.writeFileSync(path.join(folder, "doc.pdf"), "<html><script>alert(1)</script></html>");
    fs.writeFileSync(path.join(folder, "data.bin"), "x");
    fs.writeFileSync(path.join(folder, "a b.txt"), "spaced");
    fs.writeFileSync(outside, "secret");
    if (posix) {
      fs.symlinkSync(outside, path.join(folder, "out.txt"));
      fs.symlinkSync("/dev/zero", path.join(folder, "zero.html"));
      fs.symlinkSync(path.join(folder, "index.html"), path.join(folder, "inner.html"));
      execFileSync("mkfifo", [path.join(folder, "pipe.html")]);
      fs.writeFileSync(path.join(folder, "huge.html"), "");
      fs.truncateSync(path.join(folder, "huge.html"), MAX_BYTES + 1);
    }
    handler = createPreviewHandler({ folderOf: (token) => (token === TOKEN ? folder : null) });
  });
  after(() => fs.rmSync(top, { recursive: true, force: true }));

  it("serves a file with its type, length and the LP1 headers", async () => {
    const response = await ask(handler, "index.html");
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "<h1>hi</h1>");
    assert.equal(response.headers.get("content-type"), "text/html");
    assert.equal(response.headers.get("content-length"), "11");
    assert.equal(response.headers.get("content-security-policy"), SANDBOX);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("cache-control"), "no-store");
    const css = await ask(handler, "css/a.css");
    assert.equal(css.headers.get("content-type"), "text/css");
    assert.equal(await css.text(), "h1{}");
    assert.equal(await (await ask(handler, "a%20b.txt")).text(), "spaced");
  });

  it("answers a .pdf as application/pdf without the sandbox, whatever its bytes (LP2)", async () => {
    const response = await ask(handler, "doc.pdf");
    assert.equal(response.headers.get("content-type"), "application/pdf");
    assert.equal(response.headers.get("content-security-policy"), null);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  });

  it("types an unknown extension application/octet-stream, sandboxed (LP4 step 8)", async () => {
    const response = await ask(handler, "data.bin");
    assert.equal(response.headers.get("content-type"), "application/octet-stream");
    assert.equal(response.headers.get("content-security-policy"), SANDBOX);
  });

  it("answers HEAD with the headers and no body", async () => {
    const response = await ask(handler, "index.html", "HEAD");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-length"), "11");
    assert.equal(await response.text(), "");
  });

  it("refuses any method but GET and HEAD with 405 (step 1)", async () => {
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
      const response = await ask(handler, "index.html", method);
      assert.equal(response.status, 405, method);
      assert.equal(response.headers.get("content-security-policy"), SANDBOX);
    }
  });

  it("answers a dead token 404, the same as a missing file (step 2)", async () => {
    const dead = await handler(new Request(`asap-preview://${DEAD}/index.html`));
    const missing = await ask(handler, "nope.html");
    assert.equal(dead.status, 404);
    assert.equal(missing.status, 404);
    assert.equal(await dead.text(), await missing.text());
  });

  it("refuses an encoded slash or backslash, a backslash, NUL and a dot-dot segment (step 3)", async () => {
    // Request normalises a literal ../ away, so these reach the handler as raw text the way a page's
    // own URL would when Chromium leaves an encoded form in place.
    const raw = (rel) => handler({ method: "GET", url: `asap-preview://${TOKEN}/${rel}` });
    for (const rel of ["css%2fa.css", "css%2Fa.css", "css%5ca.css", "css%5Ca.css", "css\\a.css", "a%00.html", "css/%2e%2e/index.html", "%2e%2e/secret.txt", "css/../index.html", "../secret.txt", "%E0%A4%A.html"]) {
      assert.equal((await raw(rel)).status, 404, rel);
    }
  });

  it("refuses a symlink out of the subtree and /dev/zero through one (step 4)", { skip: !posix && "symlinks need POSIX here" }, async () => {
    assert.equal((await ask(handler, "out.txt")).status, 404);
    assert.equal((await ask(handler, "zero.html")).status, 404);
    assert.equal((await ask(handler, "inner.html")).status, 200, "a symlink inside the subtree is served");
  });

  it("refuses a FIFO without hanging (step 5)", { skip: !posix && "mkfifo is POSIX" }, async () => {
    assert.equal((await ask(handler, "pipe.html")).status, 404);
  });

  it("refuses a file swapped between realpath and open (step 5, TOCTOU)", async () => {
    const swapped = createPreviewHandler({
      folderOf: () => folder,
      fsp: { ...fs.promises, open: (_file, flags) => fs.promises.open(path.join(folder, "data.bin"), flags) },
    });
    assert.equal((await ask(swapped, "index.html")).status, 404);
  });

  it("answers 413 above 512 MiB, never reading it (step 6)", { skip: !posix && "sparse file setup is POSIX here" }, async () => {
    assert.equal(MAX_BYTES, 512 * 1024 * 1024);
    assert.equal((await ask(handler, "huge.html")).status, 413);
  });

  it("answers a directory 404 and lists nothing (step 7)", async () => {
    for (const rel of ["css", "css/", ""]) {
      const response = await ask(handler, rel);
      assert.equal(response.status, 404, rel);
      assert.doesNotMatch(await response.text(), /a\.css/u);
    }
  });

  it("serves only inside the token's folder (LP5): the parent's file is 404", async () => {
    const raw = await handler({ method: "GET", url: `asap-preview://${TOKEN}/..%2fsecret.txt` });
    assert.equal(raw.status, 404);
  });
});
