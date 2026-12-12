"use strict";
// The files edition's watcher (groot ADR 0092 F16): outside edits reach the app, the app's own
// writes do not come back, and a 10 000-file folder still answers within the 2 s target.
// Needs the bundled codec: CODEC_DEPS=<dir> node native/build-codec.mjs
const { after, describe, it, before } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const NATIVE = path.join(__dirname, "..", "native");
let codec, openRegistry;

before(async () => {
  codec = await import(pathToFileURL(path.join(NATIVE, ".generated", "omdCodec.mjs")).href);
  ({ openRegistry } = await import(pathToFileURL(path.join(NATIVE, "localWorkspaces.mjs")).href));
});

// Each rig holds up to 10 000 files; 60 runs left behind filled every inode of / (2026-12-12).
const homes = [];
after(() => { for (const home of homes) fs.rmSync(home, { recursive: true, force: true }); });

function rig() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asap-watch-"));
  homes.push(home);
  const registry = openRegistry({ configPath: path.join(home, "userData", "workspaces.json"), base: path.join(home, "ASAP"), codec, trash: async (p) => fs.rmSync(p, { recursive: true }) });
  const workspace = registry.list()[0];
  const events = [];
  const stop = registry.watch((e) => events.push(e));
  return { registry, events, stop, dir: workspace.settings.localFolder, store: registry.store(workspace._id), workspaceId: workspace._id };
}

async function until(check, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return true; await new Promise((r) => setTimeout(r, 20)); }
  return check();
}

const para = (content) => [{ id: "b1", type: "paragraph", content }];

describe("workspace watcher", () => {
  it("does not report the app's own writes", async () => {
    const { store, events, stop } = rig();
    try {
      store.list();
      const { page } = store.create({ title: "Mine", content: para("one") });
      store.patch(page._id, { content: para("two"), baseVersion: 0 });
      store.patch(page._id, { title: "Renamed" });
      await store.remove(page._id);
      await new Promise((r) => setTimeout(r, 600));
      assert.deepEqual(events, []);
    } finally { stop(); }
  });

  it("reports an outside edit, a new file and a deletion within 2 s", async () => {
    const { store, events, stop, dir, workspaceId } = rig();
    try {
      const { page } = store.create({ title: "Shared", content: para("before") });
      const file = path.join(dir, "Shared.omd");
      fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("before", "after"));
      assert.ok(await until(() => events.some((e) => e.changed.includes(page._id)), 2000), JSON.stringify(events));
      assert.equal(events[0].workspaceId, workspaceId);

      fs.writeFileSync(path.join(dir, "From vim.omd"), "# From vim\n\nhello\n");
      assert.ok(await until(() => events.some((e) => e.changed.some((id) => id !== page._id)), 2000), JSON.stringify(events));

      fs.rmSync(file);
      assert.ok(await until(() => events.some((e) => e.removed.includes(page._id)), 2000), JSON.stringify(events));
    } finally { stop(); }
  });

  it("finds one edit among 10 000 files within 2 s", async () => {
    const { store, events, stop, dir } = rig();
    try {
      for (let i = 0; i < 10_000; i += 1) fs.writeFileSync(path.join(dir, `p${i}.omd`), `---\nid: "id-${i}"\ntitle: "p${i}"\n---\nbody ${i}\n`);
      const started = Date.now();
      store.reconcile();
      store.takeChanges();
      const scanMs = Date.now() - started;
      await new Promise((r) => setTimeout(r, 400));
      events.length = 0;
      store.takeChanges();
      fs.writeFileSync(path.join(dir, "p4242.omd"), `---\nid: "id-4242"\ntitle: "p4242"\n---\nedited\n`);
      const edited = Date.now();
      assert.ok(await until(() => events.some((e) => e.changed.includes("id-4242")), 2000), `scan ${scanMs} ms, events ${JSON.stringify(events).slice(0, 200)}`);
      console.log(`# 10k files: full scan ${scanMs} ms, outside edit reported in ${Date.now() - edited} ms`);
    } finally { stop(); }
  });
});
