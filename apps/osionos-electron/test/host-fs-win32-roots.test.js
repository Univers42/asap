// Windows folders are read-only (LF49): main refuses every structural write there, so the roots it
// lists say so, and the tree's menu offers none of them (ruling workbench WB3).
const { it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { fakeRoots } = require("./fake-roots");

const modulePath = path.join(__dirname, "..", "native", "hostFsSessions.mjs");
const ID_A = "a".repeat(16);
let createFsSessions, dir;

beforeEach(async () => {
  ({ createFsSessions } = await import(pathToFileURL(modulePath).href));
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "host-fs-win32-")));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

async function listedOn(platform) {
  const sessions = createFsSessions({ roots: fakeRoots({ [ID_A]: dir }), chooseFolder: async () => null, isFocused: () => true, isLive: () => true, platform });
  const id = sessions.hello("1:1");
  return (await sessions.call(id, "1:1", { op: "roots" })).roots;
}

it("a root listed on Windows is read-only, and nowhere else carries the flag", async () => {
  assert.equal((await listedOn("win32"))[0].readOnly, true);
  for (const platform of ["linux", "darwin"]) assert.equal("readOnly" in (await listedOn(platform))[0], false);
});
