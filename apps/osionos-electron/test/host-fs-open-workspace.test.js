// ADR 0113 BF12: the ASAP workspace folder may be previewed only if it resolves through roots.resolve
// as a granted root. It does not: the real registry refuses ASAP's own folder at add time and again on
// every resolve, so a record forged into folders.json still serves nothing and `open` mints nothing.
// The workspace folder therefore stays out of the web tab until a ruling grants it as a root.
const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { localWorld } = require("./support/local-fs-world.js");

const ID = "c".repeat(16);

describe("the ASAP workspace folder and open (ADR 0113 BF12)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let base, home, userData, asapDir, roots;
  beforeEach(async () => {
    const { openHostRoots } = await import(pathToFileURL(path.join(__dirname, "..", "native", "hostRoots.mjs")).href);
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "host-fs-open-ws-")));
    home = path.join(base, "home");
    userData = path.join(home, ".config", "ASAP");
    asapDir = path.join(home, "Documents", "ASAP");
    fs.mkdirSync(path.join(asapDir, "Work"), { recursive: true });
    fs.mkdirSync(userData, { recursive: true });
    fs.writeFileSync(path.join(asapDir, "Work", "doc.pdf"), "%PDF-1.7\n");
    roots = openHostRoots({ userData, home, workspaceDirs: () => [path.join(asapDir, "Work")] });
  });
  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

  it("refuses to grant the workspace folder or the ASAP folder as a root", async () => {
    for (const dir of [asapDir, path.join(asapDir, "Work")]) await assert.rejects(roots.add(dir), (error) => error.wireCode === "PermissionDenied");
  });

  it("resolves nothing for a forged record, so open answers PermissionDenied and mints nothing", async () => {
    const file = path.join(userData, "files-edition", "folders.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const code = path.join(home, "code");
    fs.mkdirSync(code);
    const record = { id: ID, realpath: path.join(asapDir, "Work"), appOrigin: "app://files" };
    const control = { id: "d".repeat(16), realpath: code, appOrigin: "app://files" };
    fs.writeFileSync(file, JSON.stringify({ roots: [record, control] }));
    assert.equal(await roots.resolve(control.id), code, "the forged shape is one the registry serves");
    assert.equal(await roots.resolve(ID), null);
    const minted = [];
    const { ask, session } = await localWorld(null, (...args) => { minted.push(args); return "asap-preview://x/doc.pdf"; }, { roots });
    assert.deepEqual((await ask({ op: "open", session, root: ID, rel: "doc.pdf" })).body, { error: "PermissionDenied" });
    assert.deepEqual(minted, []);
  });
});
