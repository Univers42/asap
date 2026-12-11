// The folders ASAP Local's Explorer may read (ADR 0098): the Connector's root store, plus the
// refusals only the desktop knows about (LF14), roots that went missing kept in view (LF18), and
// labels that never carry an absolute path to the page (LF25).
const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const modulePath = path.join(__dirname, "..", "native", "hostRoots.mjs");

describe("hostRoots (ADR 0098 LF14 LF18 LF25)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let base, home, userData, bundle, workspaces, roots, openHostRoots;
  const make = (...parts) => { const dir = path.join(base, ...parts); fs.mkdirSync(dir, { recursive: true }); return fs.realpathSync(dir); };
  const open = (extra = {}) => openHostRoots({
    userData, home, appPaths: [bundle], workspaceDirs: () => [workspaces], ...extra,
  });

  beforeEach(async () => {
    ({ openHostRoots } = await import(modulePath));
    base = fs.mkdtempSync(path.join(os.tmpdir(), "host-roots-"));
    home = make("home");
    userData = make("home", ".config", "ASAP");
    bundle = make("opt", "ASAP", "resources");
    workspaces = make("home", "Documents", "ASAP", "Work");
    roots = open();
  });

  it("adds a folder under home with a ~/ label, then lists it without its path", async () => {
    const dir = make("home", "code", "site");
    const added = await roots.add(dir);
    assert.match(added.id, /^[a-f0-9]{16}$/);
    assert.equal(added.label, "~/code/site");
    const listed = await roots.list();
    assert.deepEqual(listed, [{ id: added.id, label: "~/code/site", missing: false, allowEdits: false }]);
    assert.ok(!JSON.stringify(listed).includes(base), "no absolute path reaches the page");
    assert.equal(await roots.resolve(added.id), dir);
  });

  it("labels a folder outside home by its base name only", async () => {
    const dir = make("srv", "data");
    assert.equal((await roots.add(dir)).label, "data");
  });

  it("stores the list in files-edition/folders.json, mode 0600, under a 0700 folder", async () => {
    await roots.add(make("home", "a"));
    const file = path.join(userData, "files-edition", "folders.json");
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
    const stored = JSON.parse(fs.readFileSync(file, "utf8")).roots[0];
    assert.equal(stored.appOrigin, "app://files");
  });

  for (const [why, pick] of [
    ["the home folder", () => home],
    ["a folder above home", () => path.dirname(home)],
    ["the filesystem root", () => path.parse(base).root],
    ["the app's data folder", () => userData],
    ["a folder inside the app's data folder", () => make("home", ".config", "ASAP", "x")],
    ["the app bundle", () => bundle],
    ["a folder above the app bundle", () => path.dirname(bundle)],
    ["the ASAP workspaces folder", () => make("home", "Documents", "ASAP")],
    ["a workspace", () => workspaces],
    ["a folder inside a workspace", () => make("home", "Documents", "ASAP", "Work", "pages")],
    ["an OS folder", () => "/etc"],
  ]) {
    it(`refuses ${why} (LF14)`, async () => {
      await assert.rejects(roots.add(pick()), (error) => error.wireCode === "PermissionDenied");
      assert.deepEqual(await roots.list(), []);
    });
  }

  it("refuses a file that is not a folder", async () => {
    const file = path.join(make("home", "f"), "note.txt");
    fs.writeFileSync(file, "x");
    await assert.rejects(roots.add(file), (error) => error.wireCode === "PermissionDenied");
  });

  it("re-checks every root: one that became refused is no longer served (LF14 at hello)", async () => {
    const dir = make("home", "later");
    const { id } = await roots.add(dir);
    const moved = open({ workspaceDirs: () => [path.join(dir, "ws")] });
    make("home", "later", "ws");
    assert.equal(await moved.resolve(id), null);
    assert.deepEqual((await moved.list()).map((root) => root.refused), [true]);
  });

  it("keeps a missing root listed as missing, and serves nothing for it (LF18)", async () => {
    const dir = make("home", "gone");
    const { id } = await roots.add(dir);
    fs.rmSync(dir, { recursive: true });
    assert.deepEqual(await roots.list(), [{ id, label: "~/gone", missing: true, allowEdits: false }]);
    assert.equal(await roots.resolve(id), null);
    make("home", "gone");
    assert.equal(await roots.resolve(id), dir, "the same path back is the same root");
  });

  it("reports a root replaced by a symlink as missing, never following it (LF18)", async () => {
    const dir = make("home", "swap");
    const { id } = await roots.add(dir);
    fs.rmSync(dir, { recursive: true });
    fs.symlinkSync(make("home", "elsewhere"), dir);
    assert.equal((await roots.list())[0].missing, true);
    assert.equal(await roots.resolve(id), null);
  });

  it("removes a root by id", async () => {
    const { id } = await roots.add(make("home", "r"));
    await roots.remove(id);
    assert.deepEqual(await roots.list(), []);
  });

  it("reads allowEdits only when it is exactly true", async () => {
    const { id } = await roots.add(make("home", "e"));
    const file = path.join(userData, "files-edition", "folders.json");
    const stored = JSON.parse(fs.readFileSync(file, "utf8"));
    stored.roots[0].allowEdits = "yes";
    fs.writeFileSync(file, JSON.stringify(stored));
    assert.equal((await roots.list())[0].allowEdits, false);
    stored.roots[0].allowEdits = true;
    fs.writeFileSync(file, JSON.stringify(stored));
    assert.deepEqual(await roots.list(), [{ id, label: "~/e", missing: false, allowEdits: true }]);
  });

  it("refuses a 33rd root with NoSpace", async () => {
    for (let index = 0; index < 32; index += 1) await roots.add(make("home", "many", String(index)));
    await assert.rejects(roots.add(make("home", "many", "32")), (error) => error.wireCode === "NoSpace");
  });

  it("answers an unknown or malformed id with null", async () => {
    assert.equal(await roots.resolve("0123456789abcdef"), null);
    assert.equal(await roots.resolve("../../etc"), null);
  });
});
