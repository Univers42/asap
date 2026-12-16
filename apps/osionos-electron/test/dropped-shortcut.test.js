"use strict";

// Main's reader of a dropped shortcut (native/droppedShortcut.mjs, ruling apps-os AO41): what it
// refuses to open, and that only an address and a name come back.

const { it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const POSIX = process.platform !== "win32";
let dir;
let read;
const seen = [];
// Stands in for the app's parser: says what it was given, and leaks a field main must drop.
const parse = (file, bytes) => {
  seen.push([path.basename(file), bytes.length]);
  const text = Buffer.from(bytes).toString("utf8");
  return text.startsWith("refuse") ? { ok: false, reason: "no_address" } : { ok: true, url: "https://app.example/", name: "App", secret: text };
};
const put = (name, content = "[InternetShortcut]\nURL=https://app.example/\n") => {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
};

before(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "dropped-")));
  const { readDroppedShortcut } = await import("../native/droppedShortcut.mjs");
  read = (file) => readDroppedShortcut(file, { parse });
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

it("reads a shortcut and returns its address and name, nothing else", async () => {
  for (const name of ["a.url", "b.webloc", "c.desktop", "UPPER.URL"]) assert.deepEqual(await read(put(name)), { ok: true, url: "https://app.example/", name: "App" }, name);
  assert.deepEqual(await read(put("empty.url", "refuse")), { ok: false, reason: "no_address" });
});

it("refuses every other kind of file without opening it", async () => {
  seen.length = 0;
  for (const name of ["run.sh", "setup.exe", "shortcut.lnk", "notes.txt", "noextension"]) assert.deepEqual(await read(put(name)), { ok: false, reason: "unsupported" }, name);
  for (const bad of ["relative.url", "", null, 42, `${dir}/a\0.url`, path.join(dir, "missing.url")]) assert.deepEqual(await read(bad), { ok: false, reason: "unsupported" }, String(bad));
  assert.deepEqual(seen, []);
});

it("refuses a file over 64 KiB and takes one of exactly 64 KiB", async () => {
  assert.deepEqual(await read(put("big.url", Buffer.alloc(64 * 1024 + 1, 0x20))), { ok: false, reason: "too_large" });
  seen.length = 0;
  assert.equal((await read(put("edge.url", Buffer.alloc(64 * 1024, 0x20)))).ok, true);
  assert.deepEqual(seen, [["edge.url", 64 * 1024]]);
});

it("does not follow a link", { skip: !POSIX }, async () => {
  const target = put("real.url");
  const link = path.join(dir, "link.url");
  fs.symlinkSync(target, link);
  assert.deepEqual(await read(link), { ok: false, reason: "unsupported" });
  // A directory named like a shortcut is not a file either.
  fs.mkdirSync(path.join(dir, "folder.url"));
  assert.deepEqual(await read(path.join(dir, "folder.url")), { ok: false, reason: "unsupported" });
});

it("does not wait on a pipe", { skip: !POSIX }, async () => {
  const fifo = path.join(dir, "pipe.url");
  execFileSync("mkfifo", [fifo]);
  const start = performance.now();
  assert.deepEqual(await read(fifo), { ok: false, reason: "unsupported" });
  assert.ok(performance.now() - start < 100, "a pipe with no writer must not block the read");
});

it("reads a macOS app bundle's Info.plist only when nothing in the bundle is a link", { skip: !POSIX }, async () => {
  seen.length = 0;
  put("Mail.app/Contents/Info.plist", "<plist/>");
  assert.deepEqual(await read(path.join(dir, "Mail.app")), { ok: true, url: "https://app.example/", name: "App" });
  assert.equal((await read(`${path.join(dir, "Mail.app")}/`)).ok, true);
  assert.deepEqual(seen.map(([name]) => name), ["Info.plist", "Info.plist"]);
  // Contents points outside the bundle: whatever is there is not this app's.
  put("Elsewhere/Info.plist", "<plist/>");
  fs.mkdirSync(path.join(dir, "Trick.app"));
  fs.symlinkSync(path.join(dir, "Elsewhere"), path.join(dir, "Trick.app", "Contents"));
  assert.deepEqual(await read(path.join(dir, "Trick.app")), { ok: false, reason: "unsupported" });
  fs.mkdirSync(path.join(dir, "Linked.app", "Contents"), { recursive: true });
  fs.symlinkSync(path.join(dir, "Elsewhere", "Info.plist"), path.join(dir, "Linked.app", "Contents", "Info.plist"));
  assert.deepEqual(await read(path.join(dir, "Linked.app")), { ok: false, reason: "unsupported" });
  assert.deepEqual(await read(path.join(dir, "Empty.app")), { ok: false, reason: "unsupported" });
});
