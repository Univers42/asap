"use strict";
// Each install kind, with the system's tools replaced; the macOS swap is the real script, run by
// sh against folders, with `open` and (for the kill) `mv` stubbed on PATH (rulings UP4, UP6, UP7).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const { spawnSync, spawn } = require("node:child_process");
const { MAC_SWAP, installNsis, installMacZip, installAppImage, installDeb } = require("../desktop-update-install");

// The swap script and file modes are the macOS and Linux paths; Windows takes the setup's route.
const POSIX_ONLY = { skip: process.platform === "win32" && "a POSIX shell script and file modes" };
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "update-install-test-"));
const sha = (data) => crypto.createHash("sha256").update(data).digest("hex");

function bundleAt(dir, name, mark) {
  fs.mkdirSync(path.join(dir, name, "Contents"), { recursive: true });
  fs.writeFileSync(path.join(dir, name, "Contents", "mark"), mark);
}

// Runs MAC_SWAP in a folder holding osionos.app ("old") and a staged one ("new"); `open` is logged.
function swap({ pid = 2 ** 22 + 7, tries = 600, stubs = {}, stage = true } = {}) {
  const dir = tempDir();
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "open"), `#!/bin/sh\necho "$1" >> "${dir}/opened"\n`, { mode: 0o755 });
  for (const [name, body] of Object.entries(stubs)) fs.writeFileSync(path.join(bin, name), body, { mode: 0o755 });
  bundleAt(dir, "osionos.app", "old");
  const staged = path.join(dir, ".osionos-update-x");
  if (stage) bundleAt(staged, "osionos.app", "new");
  const app = path.join(dir, "osionos.app");
  const run = spawnSync("/bin/sh", ["-c", MAC_SWAP, "asap-update", String(pid), app, path.join(staged, "osionos.app"), path.join(dir, ".osionos.app.previous"), String(tries)],
    { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: "utf8" });
  const read = (p) => { try { return fs.readFileSync(path.join(dir, p, "Contents", "mark"), "utf8"); } catch { return null; } };
  const opened = fs.existsSync(path.join(dir, "opened")) ? fs.readFileSync(path.join(dir, "opened"), "utf8").trim() : "";
  return { status: run.status, app: read("osionos.app"), previous: read(".osionos.app.previous"), staged: fs.existsSync(staged), opened, appPath: app };
}

test("macOS: once the app has quit, the new bundle takes its place and opens", POSIX_ONLY, () => {
  const r = swap();
  assert.deepEqual([r.status, r.app, r.previous, r.staged, r.opened], [0, "new", "old", false, r.appPath]);
});

test("macOS: an app still running when the wait ends changes nothing (UP7)", POSIX_ONLY, () => {
  const alive = spawn("sleep", ["30"]);
  try {
    const r = swap({ pid: alive.pid, tries: 3 });
    assert.deepEqual([r.status, r.app, r.previous, r.staged, r.opened], [3, "old", null, false, ""], "the staged copy is removed");
  } finally {
    alive.kill();
  }
});

test("macOS: a second move that fails puts the old bundle back and opens it (UP7)", POSIX_ONLY, () => {
  const r = swap({ stage: false });
  assert.deepEqual([r.status, r.app, r.previous, r.opened], [5, "old", null, r.appPath]);
});

test("macOS: killed between the two moves, the old bundle is still there as .osionos.app.previous (UP7)", POSIX_ONLY, () => {
  const mv = `#!/bin/sh\nif [ -e "$(dirname "$0")/moved" ]; then kill -9 $PPID; exit 1; fi\ntouch "$(dirname "$0")/moved"\nexec /bin/mv "$@"\n`;
  const r = swap({ stubs: { mv } });
  assert.equal(r.app, null);
  assert.equal(r.previous, "old", "renaming .osionos.app.previous back restores the app");
});

test("macOS: the staged app must be this app at the version asked for (UP7)", async () => {
  const dir = tempDir();
  bundleAt(dir, "osionos.app", "old");
  const plist = { [path.join(dir, "osionos.app", "Contents", "Info.plist")]: { CFBundleIdentifier: "fr.trackbinocle.osionos" } };
  let shown = { CFBundleIdentifier: "fr.trackbinocle.osionos", CFBundleShortVersionString: "0.6.106" };
  const execFile = async (cmd, args) => {
    if (cmd === "ditto") { bundleAt(args[3], "osionos.app", "new"); return { stdout: "" }; }
    const values = plist[args[5]] || shown;
    return { stdout: `${values[args[1]]}\n` };
  };
  const spawned = [];
  const spawnStub = (cmd, args) => { spawned.push([cmd, args]); const c = new EventEmitter(); c.unref = () => {}; setImmediate(() => c.emit("spawn")); return c; };
  const base = { file: "/x.zip", version: "0.6.106", bundle: path.join(dir, "osionos.app"), fs, path, execFile, spawn: spawnStub, pid: 42 };
  assert.deepEqual(await installMacZip(base), { restart: "swap" });
  assert.equal(spawned[0][0], "/bin/sh");
  assert.deepEqual(spawned[0][1].slice(3, 5), ["42", path.join(dir, "osionos.app")]);
  assert.ok(spawned[0][1][5].startsWith(path.join(dir, ".osionos-update-")), "staged beside the bundle, so both moves are renames");
  shown = { CFBundleIdentifier: "com.other", CFBundleShortVersionString: "0.6.106" };
  await assert.rejects(installMacZip(base), /com.other 0.6.106, not fr.trackbinocle.osionos 0.6.106/);
  shown = { CFBundleIdentifier: "fr.trackbinocle.osionos", CFBundleShortVersionString: "0.6.105" };
  await assert.rejects(installMacZip(base), /0.6.105, not/);
  assert.equal(fs.readdirSync(dir).filter((n) => n.startsWith(".osionos-update-")).length, 1, "a refused stage is removed; only the first one is left for its swap");
});

test("AppImage: the new image replaces the old one through a temp file beside it (UP6)", POSIX_ONLY, async () => {
  const dir = tempDir();
  const target = path.join(dir, "osionos");
  fs.writeFileSync(target, "old image", { mode: 0o755 });
  const file = path.join(tempDir(), "osionos-0.6.106.AppImage");
  fs.writeFileSync(file, "new image", { mode: 0o600 });
  assert.deepEqual(await installAppImage({ file, target, fs, path, crypto }), { restart: "relaunch", execPath: target });
  assert.equal(fs.readFileSync(target, "utf8"), "new image");
  assert.equal(fs.statSync(target).mode & 0o777, 0o755);
  assert.deepEqual(fs.readdirSync(dir), ["osionos"]);
  await assert.rejects(installAppImage({ file: path.join(dir, "missing"), target, fs, path, crypto }));
  assert.equal(fs.readFileSync(target, "utf8"), "new image");
  assert.deepEqual(fs.readdirSync(dir), ["osionos"], "a failed copy leaves no temp file");
});

test(".deb: PackageKit installs only osionos-desktop at the version asked for, with the signed bytes (UP4)", async () => {
  const file = path.join(tempDir(), "osionos-desktop_0.6.106_amd64.deb");
  fs.writeFileSync(file, "deb bytes");
  let fields = "Package: osionos-desktop\nVersion: 0.6.106\n";
  const ran = [];
  const execFile = async (cmd, args) => {
    ran.push([cmd, ...args]);
    if (cmd === "dpkg-deb") return { stdout: fields };
    return { stdout: "Finished" };
  };
  const base = { file, version: "0.6.106", digest: sha("deb bytes"), launcher: "/opt/osionos/osionos", pkcon: "/usr/bin/pkcon", execFile, fs, crypto };
  assert.deepEqual(await installDeb(base), { restart: "relaunch", execPath: "/opt/osionos/osionos" });
  assert.deepEqual(ran.at(-1), ["/usr/bin/pkcon", "install-local", "--allow-untrusted", "--noninteractive", file]);
  ran.length = 0;
  fields = "Package: evil\nVersion: 0.6.106\n";
  await assert.rejects(installDeb(base), /evil 0.6.106, not osionos-desktop 0.6.106/);
  fields = "Package: osionos-desktop\nVersion: 0.6.105\n";
  await assert.rejects(installDeb(base), /0.6.105, not/);
  fields = "Package: osionos-desktop\nVersion: 0.6.106\n";
  await assert.rejects(installDeb({ ...base, digest: sha("other") }), /changed after it was checked/);
  assert.equal(ran.some((r) => r[0] === "/usr/bin/pkcon"), false, "nothing reached PackageKit");
  const refused = async (cmd) => { if (cmd === "dpkg-deb") return { stdout: fields }; throw Object.assign(new Error("exit 4"), { stdout: "Fatal error: Not authorized\n" }); };
  await assert.rejects(installDeb({ ...base, execFile: refused }), /not installed: Fatal error: Not authorized/);
});

test("Windows: the setup starts detached and silent, keeping the install it finds", async () => {
  const spawned = [];
  const ok = (cmd, args, opts) => { spawned.push([cmd, args, opts]); const c = new EventEmitter(); c.unref = () => {}; setImmediate(() => c.emit("spawn")); return c; };
  assert.deepEqual(await installNsis({ file: "C:\\t\\osionos-Setup-0.6.106.exe", spawn: ok }), { restart: "installer" });
  assert.deepEqual(spawned[0].slice(0, 2), ["C:\\t\\osionos-Setup-0.6.106.exe", ["/S", "--updated", "--force-run"]]);
  assert.equal(spawned[0][2].detached, true);
  const refused = () => { const c = new EventEmitter(); setImmediate(() => c.emit("error", new Error("EACCES"))); return c; };
  await assert.rejects(installNsis({ file: "x.exe", spawn: refused }), /EACCES/);
});
