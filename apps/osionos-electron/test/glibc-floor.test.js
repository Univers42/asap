"use strict";
// The glibc gate's reading of a binary: which version it names, and which of two is newer.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = () => import(pathToFileURL(path.join(__dirname, "smoke", "glibc-floor.mjs")));
const elf = (text) => Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.from(text, "latin1")]);

test("the newest version wins by number: 2.42 is newer than 2.9 and 2.35", async () => {
  const { newestGlibc, isNewer, parseVersion } = await load();
  assert.equal(newestGlibc(elf("\0GLIBC_2.9\0GLIBC_2.42\0GLIBC_2.35\0GLIBC_2.2.5\0")), "2.42");
  assert.equal(newestGlibc(elf("no version here")), null);
  assert.equal(isNewer(parseVersion("2.42"), parseVersion("2.39")), true);
  assert.equal(isNewer(parseVersion("2.39"), parseVersion("2.39")), false);
  assert.equal(isNewer(parseVersion("2.9"), parseVersion("2.35")), false);
});

test("only ELF files are read, at any depth; a text file naming a version is not a binary", async () => {
  const { glibcNeeds } = await load();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asap-glibc-"));
  try {
    fs.mkdirSync(path.join(dir, "deep", "er"), { recursive: true });
    fs.writeFileSync(path.join(dir, "deep", "er", "pty.node"), elf("\0GLIBC_2.42\0GLIBC_2.34\0"));
    fs.writeFileSync(path.join(dir, "static-binary"), elf("nothing named"));
    fs.writeFileSync(path.join(dir, "notes.txt"), "needs GLIBC_2.99");
    fs.writeFileSync(path.join(dir, "empty"), "");
    assert.deepEqual(glibcNeeds(dir), [{ file: path.join("deep", "er", "pty.node"), needs: "2.42" }]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
