"use strict";
// The workspace folder rules (groot ADR 0092 F1–F3, F5, kill criteria 2 and 3).
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");

let W;
before(async () => { W = await import(pathToFileURL(path.join(__dirname, "..", "native", "workspaceFs.mjs")).href); });
const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), "asap-ws-"));
const page = (id, body = "hello") => `---\nid: ${JSON.stringify(id)}\ntitle: "T"\n---\n\n${body}\n`;

describe("portable names", () => {
  it("are accepted by Windows, macOS and Linux", () => {
    assert.equal(W.portableName('Q1: plan? <a|b> "x"*'), "Q1- plan- -a-b- -x--");
    assert.equal(W.portableName("notes. "), "notes");
    assert.equal(W.portableName("CON"), "CON-");
    assert.equal(W.portableName("com1.txt"), "com1.txt-");
    assert.equal(W.portableName(""), "Untitled");
    assert.equal(W.portableName("été"), "été");
    assert.equal([...W.portableName("x".repeat(500))].length, 120);
  });
  it("never collide ignoring case or Unicode form (kill criterion 3)", () => {
    assert.equal(W.uniqueName("Notes", ".omd", ["notes.omd"]), "Notes 2.omd");
    assert.equal(W.uniqueName("été", ".omd", ["été.omd", "ÉTÉ 2.omd"]), "été 3.omd");
    assert.equal(W.uniqueName("A", ".omd", []), "A.omd");
  });
});

describe("paths stay inside the workspace (F5)", () => {
  it("refuses .., absolute paths and links", () => {
    const root = tmpRoot();
    fs.mkdirSync(path.join(root, "sub"));
    assert.equal(W.resolveInside(root, "sub/a.omd"), path.join(root, "sub", "a.omd"));
    for (const bad of ["../x.omd", "sub/../../x.omd", "/etc/passwd", "", "a\0b"]) assert.throws(() => W.resolveInside(root, bad));
    fs.symlinkSync(path.join(os.homedir(), ".ssh"), path.join(root, "ssh"));
    assert.throws(() => W.resolveInside(root, "ssh/authorized_keys"), /link/);
  });
});

describe("writes", () => {
  it("read leniently (BOM, CRLF) and write LF", () => {
    const root = tmpRoot(); const f = path.join(root, "a.omd");
    fs.writeFileSync(f, "﻿---\r\nid: \"p\"\r\n---\r\n\r\nhi\r\n");
    const { text, hash } = W.readPage(f);
    assert.equal(text, page("p", "hi").replace('title: "T"\n', ""));
    W.writePage(f, text, { expectHash: hash });
    assert.ok(!fs.readFileSync(f, "utf8").includes("\r"));
  });
  it("refuse to overwrite an outside edit (F2)", () => {
    const root = tmpRoot(); const f = path.join(root, "a.omd");
    const h = W.writePage(f, page("p"), { expectHash: null });
    assert.throws(() => W.writePage(f, page("p", "x"), { expectHash: null }), { code: "ECONFLICT" });
    fs.writeFileSync(f, page("p", "edited in another editor"));
    assert.throws(() => W.writePage(f, page("p", "mine"), { expectHash: h }), { code: "ECONFLICT" });
    assert.match(fs.readFileSync(f, "utf8"), /another editor/);
  });
  it("leave no truncated file after 20 kills mid-write (F1)", async () => {
    const root = tmpRoot(); const f = path.join(root, "a.omd");
    const writer = path.join(__dirname, "fixtures", "workspace-writer.mjs");
    for (let i = 0; i < 20; i++) {
      const child = spawn(process.execPath, [writer, f], { stdio: "ignore" });
      await new Promise((r) => setTimeout(r, 40 + Math.random() * 60));
      child.kill("SIGKILL");
      await new Promise((r) => child.once("exit", r));
      if (!fs.existsSync(f)) continue;
      const text = fs.readFileSync(f, "utf8");
      const m = text.match(/\n\n(.*)\nEND (\d+)\n$/s);
      assert.ok(m && m[1].length === Number(m[2]), `kill ${i}: truncated (${text.length} bytes)`);
    }
    assert.ok(fs.existsSync(f), "the writer never completed a write");
    assert.deepEqual(fs.readdirSync(root).filter((n) => n !== "a.omd" && !n.endsWith(".asap-tmp")), []);
  });
  it("writePage keeps a 0600 page at 0600", (t) => {
    if (process.platform === "win32") return t.skip("Windows keeps no group or other mode bits");
    const root = tmpRoot();
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const file = path.join(root, "private.omd");
    fs.writeFileSync(file, "old", { mode: 0o600 });
    W.writePage(file, "new");
    assert.equal(fs.statSync(file).mode & 0o7777, 0o600);
  });
  it("refuses a 0o444 page with EACCES and writes after chmod 0o644", (t) => {
    if (process.platform === "win32" || process.getuid?.() === 0) return t.skip("chmod 0o444 does not block writes");
    const root = tmpRoot();
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const f = path.join(root, "locked.omd");
    const initial = page("p", "keep");
    const h = W.writePage(f, initial, { expectHash: null });
    fs.chmodSync(f, 0o444);
    assert.throws(() => W.writePage(f, page("p", "new"), { expectHash: h }), { code: "EACCES" });
    assert.equal(fs.readFileSync(f, "utf8"), initial);
    assert.equal(fs.statSync(f).mode & 0o777, 0o444);
    assert.deepEqual(fs.readdirSync(root), ["locked.omd"]);
    fs.chmodSync(f, 0o644);
    W.writePage(f, page("p", "new"), { expectHash: h });
    assert.match(fs.readFileSync(f, "utf8"), /new/);
  });
});

describe("a rename over a file another handle holds open", () => {
  // Windows answers EPERM until the reader closes it (a board save, release run on 205ad6484);
  // the other systems rename at once, so there this only checks the content.
  it("lands once the reader closes it", async () => {
    const dir = tmpRoot();
    const target = path.join(dir, "board.json");
    const temp = path.join(dir, "board.json.asap-tmp");
    fs.writeFileSync(target, "old");
    fs.writeFileSync(temp, "new");
    const held = fs.openSync(target, "r");
    const closing = new Promise((resolve) => setTimeout(() => { fs.closeSync(held); resolve(); }, 60));
    await W.renameRetrying(temp, target);
    await closing;
    assert.equal(fs.readFileSync(target, "utf8"), "new");
    assert.equal(fs.existsSync(temp), false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("scan", () => {
  it("finds pages by id, survives a rename, keeps duplicates (F3, kill criterion 2)", () => {
    const root = tmpRoot();
    fs.mkdirSync(path.join(root, "Projects"));
    fs.mkdirSync(path.join(root, ".asap"));
    fs.writeFileSync(path.join(root, ".asap", "x.omd"), page("cache"));
    W.writePage(path.join(root, "Projects", "Plan.omd"), page("p1"));
    W.writePage(path.join(root, "Ideas.omd"), page("p2"));
    fs.writeFileSync(path.join(root, "loose.omd"), "no front matter");
    fs.renameSync(path.join(root, "Projects", "Plan.omd"), path.join(root, "Renamed in Finder.omd"));
    fs.copyFileSync(path.join(root, "Ideas.omd"), path.join(root, "Ideas (conflicted copy).omd"));
    const scan = W.scanWorkspace(root);
    assert.deepEqual(scan.byId.get("p1").map((f) => f.rel), ["Renamed in Finder.omd"]);
    assert.deepEqual(scan.byId.get("p2").map((f) => f.rel), ["Ideas (conflicted copy).omd", "Ideas.omd"]);
    assert.deepEqual(scan.duplicates, ["p2"]);
    assert.deepEqual(scan.withoutId, ["loose.omd"]);
    assert.ok(!scan.byId.has("cache"));
  });
  it("reads only the id line of the front matter", () => {
    assert.equal(W.pageIdOf(page("a-b")), "a-b");
    assert.equal(W.pageIdOf("---\ntitle: \"x\"\n---\n"), null);
    assert.equal(W.pageIdOf("---\nid: 42\n---\n"), null);
    assert.equal(W.pageIdOf("---\nid: \"unterminated\n"), null);
    assert.equal(W.pageIdOf("body\nid: \"x\"\n"), null);
  });
});
