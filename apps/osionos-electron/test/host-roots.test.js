// The folders ASAP Local's Explorer may read (ADR 0098): the Connector's root store, plus the
// refusals only the desktop knows about (LF14), roots that went missing kept in view (LF18), and
// labels that never carry an absolute path to the page (LF25).
const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const modulePath = path.join(__dirname, "..", "native", "hostRoots.mjs");

describe("hostRoots (ADR 0098 LF14 LF18 LF25)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let base, home, userData, bundle, workspaces, roots, openHostRoots;
  const make = (...parts) => { const dir = path.join(base, ...parts); fs.mkdirSync(dir, { recursive: true }); return fs.realpathSync(dir); };
  const open = (extra = {}) => openHostRoots({
    userData, home, appPaths: [bundle], workspaceDirs: () => [workspaces], ...extra,
  });

  beforeEach(async () => {
    ({ openHostRoots } = await import(pathToFileURL(modulePath).href));
    base = fs.mkdtempSync(path.join(os.tmpdir(), "host-roots-"));
    home = make("home");
    userData = make("home", ".config", "ASAP");
    bundle = make("opt", "ASAP", "resources");
    workspaces = make("home", "Documents", "ASAP", "Work");
    roots = open();
  });

  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

  it("adds a folder under home with a ~/ label, then lists it without its path", async () => {
    const dir = make("home", "code", "site");
    const added = await roots.add(dir);
    assert.match(added.id, /^[a-f0-9]{16}$/);
    assert.equal(added.label, "~/code/site");
    const listed = await roots.list();
    assert.deepEqual(listed, [{ id: added.id, label: "~/code/site", missing: false, allowEdits: true }]);
    assert.ok(!JSON.stringify(listed).includes(base), "no absolute path reaches the page");
    assert.equal(await roots.resolve(added.id), dir);
  });

  it("serves a folder editable until it is made read-only, and says so fresh on every read (MW35, MW38, LF34)", async () => {
    const dir = make("home", "notes");
    const other = await roots.add(make("home", "other"));
    const { id } = await roots.add(dir);
    assert.deepEqual(await roots.access(id), { real: dir, allowEdits: true });
    assert.deepEqual(await roots.describe(id), { label: "~/notes", path: dir, allowEdits: true });
    await roots.makeReadOnly(id);
    assert.deepEqual(await roots.access(id), { real: dir, allowEdits: false });
    assert.deepEqual((await roots.list()).map((root) => root.allowEdits), [true, false]);
    assert.deepEqual(await open().access(other.id), { real: path.join(home, "other"), allowEdits: true });
    await roots.allowEdits(id);
    assert.deepEqual(await roots.access(id), { real: dir, allowEdits: true });
    const file = path.join(userData, "files-edition", "folders.json");
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ["folders.json"]);
  });

  it("starts editable again when a read-only folder is removed and added back (MW41)", async () => {
    const dir = make("home", "notes");
    const first = await roots.add(dir);
    await roots.makeReadOnly(first.id);
    await roots.remove(first.id);
    assert.equal(await roots.access(first.id), null);
    const second = await roots.add(dir);
    assert.deepEqual(await roots.access(second.id), { real: dir, allowEdits: true });
  });

  it("changes edits only on a folder it holds (LF33)", async () => {
    await assert.rejects(roots.allowEdits("f".repeat(16)), { wireCode: "PermissionDenied" });
    await assert.rejects(roots.makeReadOnly("f".repeat(16)), { wireCode: "PermissionDenied" });
  });

  it("reads a folder as read-only only when readOnly is exactly true; the old allowEdits is ignored and never written (MW35)", async () => {
    const { id } = await roots.add(make("home", "e"));
    const file = path.join(userData, "files-edition", "folders.json");
    const rewrite = (fields) => {
      const stored = JSON.parse(fs.readFileSync(file, "utf8"));
      const { allowEdits: _old, readOnly: _now, ...rest } = stored.roots[0];
      stored.roots[0] = { ...rest, ...fields };
      fs.writeFileSync(file, JSON.stringify(stored));
    };
    const read = async () => [(await roots.access(id)).allowEdits, (await roots.list())[0].allowEdits];
    assert.deepEqual(await read(), [true, true], "absent: on");
    rewrite({ allowEdits: false });
    assert.deepEqual(await read(), [true, true], "legacy allowEdits:false: on");
    rewrite({ readOnly: "yes" });
    assert.deepEqual(await read(), [true, true]);
    rewrite({ readOnly: true, allowEdits: true });
    assert.deepEqual(await read(), [false, false], "readOnly:true: off");
    await roots.allowEdits(id);
    const record = JSON.parse(fs.readFileSync(file, "utf8")).roots[0];
    assert.deepEqual([Object.hasOwn(record, "allowEdits"), Object.hasOwn(record, "readOnly")], [false, false]);
    await roots.makeReadOnly(id);
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).roots[0].readOnly, true);
  });

  it("keeps both changes when a folder is added while another is made read-only", async () => {
    const { id } = await roots.add(make("home", "notes"));
    const [, added] = await Promise.all([roots.makeReadOnly(id), roots.add(make("home", "more"))]);
    assert.equal((await roots.access(id)).allowEdits, false);
    assert.equal((await roots.access(added.id)).allowEdits, true);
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
    assert.deepEqual(await roots.list(), [{ id, label: "~/gone", missing: true, allowEdits: true }]);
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

  it("refuses a 33rd root with NoSpace", async () => {
    for (let index = 0; index < 32; index += 1) await roots.add(make("home", "many", String(index)));
    await assert.rejects(roots.add(make("home", "many", "32")), (error) => error.wireCode === "NoSpace");
  });

  it("LF51 names every root's realpath and every workspace folder, a missing root's included, read fresh", async () => {
    const kept = make("home", "kept");
    const gone = make("home", "gone");
    await roots.add(kept);
    await roots.add(gone);
    fs.rmSync(gone, { recursive: true });
    const linked = path.join(base, "home", "space-link");
    fs.symlinkSync(workspaces, linked);
    const claimed = await open({ workspaceDirs: () => [{ dir: linked, rootId: null }] }).claimedDirs();
    assert.deepEqual(claimed.sort(), [gone, kept, workspaces].sort());
  });

  it("answers an unknown or malformed id with null", async () => {
    assert.equal(await roots.resolve("0123456789abcdef"), null);
    assert.equal(await roots.resolve("../../etc"), null);
  });

  // One writer per file (ADR 0100 LF39): a root and a workspace never overlap, except the workspace
  // attached from that very root, at exactly its realpath.
  describe("a root opened as a workspace (ADR 0100 LF39)", () => {
    const withSpaces = (spaces) => open({ workspaceDirs: () => spaces });

    it("serves the root its workspace was attached from, realpaths exactly equal (LF39)", async () => {
      const dir = make("home", "repo");
      const { id } = await roots.add(dir);
      const opened = withSpaces([workspaces, { dir, rootId: id }]);
      assert.equal(await opened.resolve(id), dir);
      assert.equal((await opened.list())[0].refused, undefined);
    });

    // Each case: the root to attach, and the workspace records that make it overlap.
    const cases = [
      ["a nested folder", async () => {
        const outer = make("home", "n");
        const { id } = await roots.add(make("home", "n", "sub"));
        return { id, spaces: [{ dir: outer, rootId: id }] };
      }],
      ["an ancestor folder", async () => {
        const { id } = await roots.add(make("home", "a"));
        return { id, spaces: [{ dir: make("home", "a", "sub"), rootId: id }] };
      }],
      ["a root holding ~/Documents/ASAP", async () => {
        const dir = make("home", "Documents");
        const { id } = await open({ asapDir: path.join(base, "nowhere"), workspaceDirs: () => [] }).add(dir);
        return { id, spaces: [{ dir, rootId: id }] };
      }],
      ["the same folder attached twice through a symlink", async () => {
        const dir = make("home", "twice");
        const link = path.join(home, "twice-link");
        fs.symlinkSync(dir, link);
        const { id } = await roots.add(link);
        return { id, spaces: [{ dir, rootId: id }, { dir: link, rootId: id }] };
      }],
      ["another root's workspace at the same folder", async () => {
        const dir = make("home", "other");
        const { id } = await roots.add(dir);
        return { id, spaces: [{ dir, rootId: "b".repeat(16) }] };
      }],
    ];

    for (const [why, setUp] of cases) {
      it(`refuses ${why} at open (LF39)`, async () => {
        const { id, spaces } = await setUp();
        const opened = withSpaces(spaces);
        assert.equal(await opened.resolve(id), null);
        assert.equal((await opened.list()).find((root) => root.id === id).refused, true);
      });

      it(`refuses ${why} at attach (LF39)`, async () => {
        const { id, spaces } = await setUp();
        // The first record stands for the workspace already there; attaching starts with no exemption.
        assert.match(await withSpaces(spaces.slice(0, 1)).workspaceRefusal(id), /\w/);
      });
    }

    it("refuses to attach a root while another root overlaps it (LF39)", async () => {
      const { id } = await roots.add(make("home", "pair"));
      await roots.add(make("home", "pair", "inner"));
      assert.equal(await roots.workspaceRefusal(id), "another root");
    });

    it("attaches a root nothing overlaps, and refuses an unknown one (LF39)", async () => {
      const { id } = await roots.add(make("home", "free"));
      assert.equal(await roots.workspaceRefusal(id), null);
      assert.match(await roots.workspaceRefusal("0123456789abcdef"), /\w/);
    });
  });
});
