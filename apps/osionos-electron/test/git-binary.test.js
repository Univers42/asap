// Which git the Source Control panel runs (ruling WB24): absolute candidates only, never the Mac's
// /usr/bin/git stub nor xcrun, one `--version`, refused below 2.32.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "native", "gitBinary.mjs")).href);

function fakes({ files, versions = {}, xcode = { code: 2, stdout: "" } }) {
  const ran = [];
  const exists = (file) => files.includes(file);
  const run = async (file, args) => {
    ran.push([file, ...args]);
    if (file === "/usr/bin/xcode-select") return xcode;
    return { code: 0, stdout: versions[file] ?? "git version 2.43.0\n" };
  };
  return { ran, exists, run };
}

describe("git binary resolution (WB24)", () => {
  it("reads a version line, Apple and Windows suffixes included", async () => {
    const { versionOf, meetsFloor } = await load();
    assert.deepEqual(versionOf("git version 2.54.0 (Apple Git-157)\n"), [2, 54, 0]);
    assert.deepEqual(versionOf("git version 2.47.1.windows.2\n"), [2, 47, 1]);
    assert.equal(versionOf("hello"), null);
    assert.equal(meetsFloor([2, 32, 0]), true);
    assert.equal(meetsFloor([2, 31, 9]), false);
    assert.equal(meetsFloor([3, 0, 0]), true);
    assert.equal(meetsFloor(null), false);
  });

  it("on a Mac without CLT (xcode-select exits 2) refuses git-missing and never runs /usr/bin/git", async () => {
    const { createGitBinary } = await load();
    const spy = fakes({ files: ["/usr/bin/git", "/usr/bin/xcode-select"] });
    const binary = createGitBinary({ platform: "darwin", env: {}, ...spy });
    await assert.rejects(binary.resolve(), (error) => error.why === "git-missing");
    assert.ok(spy.ran.every(([file]) => file !== "/usr/bin/git" && !file.includes("xcrun")));
    assert.deepEqual(spy.ran, [["/usr/bin/xcode-select", "-p"]]);
  });

  it("on a Mac takes Homebrew first, then the CLT git xcode-select names, never a / that maps to /usr/bin/git", async () => {
    const { createGitBinary } = await load();
    const brew = fakes({ files: ["/opt/homebrew/bin/git", "/usr/local/bin/git"] });
    assert.equal((await createGitBinary({ platform: "darwin", env: {}, ...brew }).resolve()).path, "/opt/homebrew/bin/git");
    const clt = "/Library/Developer/CommandLineTools";
    const tools = fakes({ files: [`${clt}/usr/bin/git`], xcode: { code: 0, stdout: `${clt}\n` } });
    assert.equal((await createGitBinary({ platform: "darwin", env: {}, ...tools }).resolve()).path, `${clt}/usr/bin/git`);
    const slash = fakes({ files: ["/usr/bin/git"], xcode: { code: 0, stdout: "/\n" } });
    await assert.rejects(createGitBinary({ platform: "darwin", env: {}, ...slash }).resolve(), (error) => error.why === "git-missing");
    assert.ok(slash.ran.every(([file]) => file !== "/usr/bin/git"));
  });

  it("refuses a git below 2.32 with its version, and caches only a success", async () => {
    const { createGitBinary } = await load();
    const old = fakes({ files: ["/usr/bin/git"], versions: { "/usr/bin/git": "git version 2.30.2\n" } });
    const binary = createGitBinary({ platform: "linux", env: {}, ...old });
    await assert.rejects(binary.resolve(), (error) => error.why === "git-missing" && error.version === "2.30.2");
    await assert.rejects(binary.resolve());
    assert.equal(old.ran.length, 2);
    const good = fakes({ files: ["/usr/local/bin/git"] });
    const fine = createGitBinary({ platform: "linux", env: {}, ...good });
    assert.deepEqual(await fine.resolve(), { path: "/usr/local/bin/git", version: "2.43.0" });
    await fine.resolve();
    assert.equal(good.ran.length, 1);
  });

  it("on Windows takes only Program Files' Git, and none means git-missing", async () => {
    const { createGitBinary } = await load();
    const file = "C:\\Program Files\\Git\\cmd\\git.exe";
    const win = fakes({ files: [file] });
    assert.equal((await createGitBinary({ platform: "win32", env: { ProgramFiles: "C:\\Program Files" }, ...win }).resolve()).path, file);
    const none = fakes({ files: [] });
    await assert.rejects(createGitBinary({ platform: "win32", env: {}, ...none }).resolve(), (error) => error.why === "git-missing");
  });
});
