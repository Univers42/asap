"use strict";
// MS47: the machine boxes and the files frames' boxes take turns in one app-wide limiter, so a box
// open on one side refuses the other side's box instead of stacking a second one over the window.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { defer } = require("./support/defer.js");
const { post } = require("./support/machine-fs-world.js");
const { bootMachines } = require("./support/machines-edition.js");
const { startFilesHost, FRAME_HEADER } = require("../desktop-files-host");

// A wrong limiter leaves a box waiting on a click that never comes; the bound turns that into a failure.
const BOUNDED = { timeout: 10_000 };
const office = { kind: "ssh", label: "Studio", user: "alice", routes: [{ name: "Office", host: "10.0.0.5" }] };

function gate() {
  let open;
  let release;
  const opened = new Promise((resolve) => { open = resolve; });
  const released = new Promise((resolve) => { release = resolve; });
  return { opened, release, wait: (value) => { open(); return released.then(() => value); } };
}

async function world(t, machine) {
  const { edition, call } = await bootMachines(t, { isFocused: () => true, scanKeys: async () => [], ...machine });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "one-box-limiter-"));
  defer(t, () => fs.rmSync(dir, { recursive: true, force: true }));
  const mainFrame = { name: "top" };
  const win = { isDestroyed: () => false, isFocused: () => true, webContents: { mainFrame } };
  const frame = { origin: "app://files", url: "app://files/index.html", parent: mainFrame };
  const picker = { picks: 0, gate: gate() };
  const dialog = { showOpenDialog: () => { picker.picks += 1; return picker.gate.wait({ canceled: true, filePaths: [] }); } };
  const host = await startFilesHost({
    nativeDir: path.join(__dirname, "..", "native"), userDataDir: dir, home: dir, appPaths: [], asapDir: path.join(dir, "ASAP"),
    workspaceDirs: () => [], session: { webRequest: { onBeforeSendHeaders: () => {} } }, webFrameMain: { fromId: () => frame },
    dialog, window: () => win, inOneBox: edition.inOneBox, log: () => {},
  });
  defer(t, () => host.stop());
  defer(t, () => picker.gate.release());
  const frameCall = async (body) => (await host.handle(post(body, { [FRAME_HEADER]: "7:3" }))).json();
  const { session } = await frameCall({ op: "hello" });
  return { call, picker, choose: () => frameCall({ op: "chooseRoot", session }) };
}

test("MS47: a machine box open → the folder picker is refused and never drawn", BOUNDED, async (t) => {
  const routes = gate();
  const { call, picker, choose } = await world(t, { confirmRoutes: () => routes.wait(false), confirmKey: async () => false });
  const adding = call("POST", "/api/systems", office);
  await routes.opened;
  assert.deepEqual(await choose(), { error: "Interrupted" });
  assert.equal(picker.picks, 0);
  routes.release();
  assert.equal((await adding).status, 403);
});

test("MS47: the folder picker open → a machine add is refused busy (429) before its first box", BOUNDED, async (t) => {
  const asked = [];
  const { call, picker, choose } = await world(t, { confirmRoutes: async () => { asked.push("routes"); return true; } });
  const choosing = choose();
  await picker.gate.opened;
  const answer = await call("POST", "/api/systems", office);
  assert.deepEqual([answer.status, answer.body.error, asked], [429, "busy", []]);
  picker.gate.release();
  assert.deepEqual(await choosing, { ok: true, root: null });
});
