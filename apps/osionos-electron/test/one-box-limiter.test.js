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
const { folderDialogs } = require("../desktop-folder-dialogs");
const { offerWhenFocused, FOLDER_NAME } = require("../desktop-own-folder");

// A wrong limiter leaves a box waiting on a click that never comes; the bound turns that into a failure.
// Every test opens a machine box; the files edition makes no machines on win32 (MS27).
const BOUNDED = { timeout: 10_000, skip: process.platform === "win32" ? "no machines on win32 (MS27)" : false };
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

// MS55: the launch offer and the folder confirm are app boxes too; they take the same limiter.
const SQLITE_HEADER = Buffer.concat([Buffer.from("SQLite format 3\0", "latin1"), Buffer.alloc(84)]);

async function launchWorld(t) {
  const routes = gate();
  const { edition, call } = await bootMachines(t, { isFocused: () => true, scanKeys: async () => [], confirmRoutes: () => routes.wait(false), confirmKey: async () => false });
  const docs = fs.mkdtempSync(path.join(os.tmpdir(), "one-box-launch-"));
  defer(t, () => fs.rmSync(docs, { recursive: true, force: true }));
  fs.mkdirSync(path.join(docs, FOLDER_NAME));
  fs.writeFileSync(path.join(docs, FOLDER_NAME, "a.db"), SQLITE_HEADER);
  const boxes = [];
  const dialog = { showMessageBox: async (_win, box) => { boxes.push(box.title); return { response: box.cancelId }; } };
  const win = { isDestroyed: () => false, isFocused: () => true };
  const launch = () => new Promise((afterFolders) => offerWhenFocused({ win, dialog, documentsDir: docs, userDataDir: docs, databases: edition.databases, inOneBox: edition.inOneBox, afterFolders }));
  const machineBox = async () => { const adding = call("POST", "/api/systems", office); await routes.opened; return { close: () => { routes.release(); return adding; } }; };
  return { edition, boxes, dialog, win, launch, machineBox };
}

test("MS55: a machine box open → the launch offer draws no second box; once it closes, one offer at most", BOUNDED, async (t) => {
  const { boxes, launch, machineBox } = await launchWorld(t);
  const box = await machineBox();
  assert.deepEqual((await launch()).map(({ answer }) => answer), ["later"]);
  assert.deepEqual(boxes, []);
  assert.equal((await box.close()).status, 403);
  await launch();
  assert.deepEqual(boxes, ["Databases found"]);
});

test("MS55: a machine box open → the folder confirm draws no second box and attaches nothing", BOUNDED, async (t) => {
  const { edition, boxes, dialog, win, machineBox } = await launchWorld(t);
  const box = await machineBox();
  const { confirmFolder } = folderDialogs({ dialog, window: () => win, inOneBox: edition.inOneBox });
  assert.equal(await confirmFolder({ folder: "/x", names: ["a.db"] }), false);
  assert.deepEqual(boxes, []);
  await box.close();
});
