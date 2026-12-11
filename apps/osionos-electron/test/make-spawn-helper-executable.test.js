const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const makeSpawnHelperExecutable = require("../make-spawn-helper-executable");

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "spawn-helper-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  async function addHelper(arch) {
    const prebuild = path.join(dir, "prebuilds", `darwin-${arch}`);
    await fs.mkdir(prebuild, { recursive: true });
    const helper = path.join(prebuild, "spawn-helper");
    await fs.writeFile(helper, "");
    await fs.chmod(helper, 0o644);
    return helper;
  }
  return { dir, addHelper };
}

test("makes the packaged architecture's helper executable", { skip: process.platform === "win32" }, async (t) => {
  const { dir, addHelper } = await fixture(t);
  const arm = await addHelper("arm64");
  const intel = await addHelper("x64");
  await makeSpawnHelperExecutable(dir, "arm64");
  assert.equal((await fs.stat(arm)).mode & 0o777, 0o755);
  assert.equal((await fs.stat(intel)).mode & 0o777, 0o644);
  await makeSpawnHelperExecutable(dir, "universal");
  assert.equal((await fs.stat(intel)).mode & 0o777, 0o755);
});

test("refuses to package when the required architecture's helper is missing", async (t) => {
  const { dir, addHelper } = await fixture(t);
  await addHelper("arm64");
  await assert.rejects(makeSpawnHelperExecutable(dir, "x64"), /packaged node-pty spawn-helper executable for x64.*ENOENT/);
  await assert.rejects(makeSpawnHelperExecutable(dir, "universal"), /packaged node-pty spawn-helper executable for x64.*ENOENT/);
});
