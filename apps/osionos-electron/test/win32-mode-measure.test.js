"use strict";

// U4 (ruling os-permissions-change FC18, rows W0a-W0f): what Windows really does to a read-only
// file, measured on the CI runner's NTFS with the shipped modules and no mocks. This file RECORDS,
// it does not decide: every probe's failure is a value in one U4-MEASURE JSON line, never a test
// failure, because a surprise here is the measurement the ruling waits for. It runs only on win32.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const ORIGINAL = "u4 original bytes\n";
const REPLACEMENT = "u4 replacement bytes\n";
const moduleUrl = (rel) => pathToFileURL(path.join(__dirname, "..", "native", rel)).href;
const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

function failOf(error) {
  const out = { ok: false, code: error.code ?? error.wireCode ?? error.name ?? "Unknown" };
  if (error.why !== undefined) out.why = error.why;
  return out;
}

function probe(fn) {
  try {
    return { ok: true, value: fn() };
  } catch (error) {
    return failOf(error);
  }
}

async function probeAsync(fn) {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    return failOf(error);
  }
}

function accessCode(file) {
  try {
    fs.accessSync(file, fs.constants.W_OK);
    return "ok";
  } catch (error) {
    return error.code;
  }
}

function attribLine(file) {
  return execFileSync("attrib", [file], { encoding: "utf8" }).trim();
}

// Caveat: the R is read from the attribute column before the echoed path, because the runner's own
// path can contain an R; if attrib echoes the path in another form (short name, other case), the
// first 12 columns are the fallback and a path letter there could be misread as the attribute.
function attribState(file) {
  const line = attribLine(file);
  const at = line.indexOf(file);
  const head = at >= 0 ? line.slice(0, at) : line.slice(0, 12);
  return { line, r: head.includes("R") };
}

function setReadOnly(file) {
  execFileSync("attrib", ["+R", file]);
}

function fdChmodMeasure(file) {
  setReadOnly(file);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    fs.fchmodSync(fd, 0o666);
    const afterLift = { ...attribState(file), access: accessCode(file) };
    fs.fchmodSync(fd, 0o444);
    return { afterLift, afterLock: attribState(file) };
  } finally {
    fs.closeSync(fd);
  }
}

function lstatMeasure(file) {
  const info = fs.lstatSync(file);
  return { ino: String(info.ino), dev: info.dev, nlink: info.nlink, mode: info.mode.toString(8) };
}

function symlinkMeasure(dir, entry) {
  const link = path.join(dir, "link.txt");
  fs.symlinkSync(entry, link, "file");
  return probe(() => {
    const linkIno = String(fs.lstatSync(link).ino);
    const targetIno = String(fs.lstatSync(entry).ino);
    const fd = fs.openSync(link, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const ino = String(fs.fstatSync(fd).ino);
      const matches = ino === linkIno ? "link" : ino === targetIno ? "target" : "neither";
      return { open: "ok", ino, linkIno, targetIno, matches };
    } finally {
      fs.closeSync(fd);
    }
  });
}

function junctionMeasure(dir) {
  const target = path.join(dir, "jtarget");
  fs.mkdirSync(target);
  const inner = path.join(target, "f.txt");
  fs.writeFileSync(inner, ORIGINAL);
  setReadOnly(inner);
  const junction = path.join(dir, "junction");
  fs.symlinkSync(target, junction, "junction");
  return {
    isSymbolicLink: fs.lstatSync(junction).isSymbolicLink(),
    realpath: fs.realpathSync(path.join(junction, "f.txt")),
    expected: inner,
  };
}

function hardlinkMeasure(dir) {
  // A hard link on the shared entry would raise its nlink to 2, and the module probe would then
  // measure the nlink refusal instead of the fd mode change, so this pair keeps its own target.
  const target = path.join(dir, "hard-target.txt");
  fs.writeFileSync(target, ORIGINAL);
  setReadOnly(target);
  const hard = path.join(dir, "hard.txt");
  fs.linkSync(target, hard);
  return { hardNlink: fs.lstatSync(hard).nlink, targetNlink: fs.lstatSync(target).nlink };
}

async function moduleMeasure(entry) {
  setReadOnly(entry);
  const { liftCause, changeOwnerWrite } = await import(moduleUrl("hostFsMode.mjs"));
  const lift = await probeAsync(() => liftCause({
    platform: "linux", uid: 1, entry, rel: "f.txt", isReadOnly: async () => true,
  }));
  const change = await probeAsync(() => changeOwnerWrite(entry, {
    lift: true, expect: fs.lstatSync(entry), verify: async () => false,
  }));
  return { liftCause: lift, changeOwnerWrite: change, attribAfter: probe(() => attribState(entry)) };
}

async function saveMeasure(root, entry) {
  // The module probe may have cleared the attribute; W0f needs it set again.
  setReadOnly(entry);
  const { save } = await import(moduleUrl(".generated/hostfs/fs-save.mjs"));
  const { stat } = await import(moduleUrl(".generated/hostfs/fs-ops.mjs"));
  const before = await stat(root, "f.txt");
  const answer = await probeAsync(() => save(root, "f.txt", Buffer.from(REPLACEMENT), {
    expect: sha256(ORIGINAL), create: false, overwrite: true,
  }));
  return {
    readOnlyBefore: before.readOnly,
    answer,
    unchanged: fs.readFileSync(entry).equals(Buffer.from(ORIGINAL)),
  };
}

describe("U4 Windows measurements (FC18, W0a-W0f)", { skip: process.platform !== "win32" }, () => {
  let dir, root, entry;

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "u4-"));
    assert.ok(fs.statSync(dir).isDirectory());
    root = fs.realpathSync(dir);
    entry = path.join(dir, "f.txt");
    fs.writeFileSync(entry, ORIGINAL);
  });

  after(() => {
    // rmSync refuses a read-only file on Windows, so every scratch file's attribute is cleared
    // first; links are left for rmSync, which unlinks them without following.
    const clear = (d) => {
      for (const name of fs.readdirSync(d)) {
        const p = path.join(d, name);
        const info = fs.lstatSync(p);
        if (info.isDirectory()) clear(p);
        else if (!info.isSymbolicLink()) {
          try {
            fs.chmodSync(p, 0o666);
          } catch {}
        }
      }
    };
    try {
      clear(dir);
    } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("records what a mode change and a save do on real NTFS, and decides nothing", async () => {
    const record = {
      nofollow: fs.constants.O_NOFOLLOW ?? null,
      nonblock: fs.constants.O_NONBLOCK ?? null,
      accessReadOnly: probe(() => {
        setReadOnly(entry);
        return accessCode(entry);
      }),
      fdChmod: probe(() => fdChmodMeasure(entry)),
      lstatFile: probe(() => lstatMeasure(entry)),
      symlink: probe(() => symlinkMeasure(dir, entry)),
      junction: probe(() => junctionMeasure(dir)),
      hardlink: probe(() => hardlinkMeasure(dir)),
      module: await probeAsync(() => moduleMeasure(entry)),
      save: await probeAsync(() => saveMeasure(root, entry)),
    };
    console.log(`U4-MEASURE ${JSON.stringify(record)}`);
  });
});
