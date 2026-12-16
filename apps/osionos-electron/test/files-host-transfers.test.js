"use strict";
// startFilesHost serves a paste through main's own box (MW23) and a journal under the app's data, which
// it recovers at start (MW29). The folder lives under TMPDIR; no system Trash is touched.
const { it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { defer } = require("./support/defer.js");
const { post } = require("./support/machine-fs-world.js");
const { startFilesHost, FRAME_HEADER } = require("../desktop-files-host");

async function host(t, { answer, dir }) {
  const home = path.join(dir, "home");
  const folder = path.join(home, "notes");
  fs.mkdirSync(path.join(folder, "drafts"), { recursive: true });
  fs.writeFileSync(path.join(folder, "a.md"), "abc");
  const mainFrame = { name: "top" };
  const win = { isDestroyed: () => false, isFocused: () => true, webContents: { mainFrame } };
  const frame = { origin: "app://files", url: "app://files/index.html", parent: mainFrame };
  const boxes = [];
  const dialog = {
    showOpenDialog: async () => ({ canceled: false, filePaths: [folder] }),
    showMessageBox: async (_win, box) => { boxes.push(box); return { response: box.buttons.includes("Copy") ? answer : 1 }; },
  };
  const started = await startFilesHost({
    nativeDir: path.join(__dirname, "..", "native"), userDataDir: path.join(dir, "data"), home, appPaths: [], asapDir: path.join(home, "ASAP"),
    workspaceDirs: () => [], session: { webRequest: { onBeforeSendHeaders: () => {} } }, webFrameMain: { fromId: () => frame },
    dialog, window: () => win, trash: async () => {}, log: () => {},
  });
  defer(t, () => started.stop());
  const call = async (body) => (await started.handle(post(body, { [FRAME_HEADER]: "7:3" }))).json();
  const { session } = await call({ op: "hello" });
  const { root } = await call({ op: "chooseRoot", session });
  assert.deepEqual(await call({ op: "allowEdits", session, root: root.id }), { ok: true, allowEdits: true });
  return { call, session, root: root.id, label: root.label, folder, boxes };
}

// Host folders are read-only on Windows (ADR 0099, LF23, LF49): a paste never reaches the box there.
const WRITES = { skip: process.platform === "win32" ? "host folders are read-only on win32 (LF23, LF49)" : false };

it("MW23 a duplicate asks in main's own box naming the source, then lands under a copy name beside it", WRITES, async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "files-host-transfers-")));
  defer(t, () => fs.rmSync(dir, { recursive: true, force: true }));
  const { call, session, root, label, folder, boxes } = await host(t, { answer: 1, dir });
  assert.equal((await call({ op: "duplicate", session, root, rel: "a.md" })).ok, true);
  assert.equal(fs.readFileSync(path.join(folder, "a copy.md"), "utf8"), "abc");
  const [box] = boxes.filter((b) => b.buttons.includes("Copy"));
  assert.deepEqual([box.defaultId, box.cancelId], [0, 0]);
  assert.equal(box.message, `Copy “a.md” within “${label}”?`);
  assert.ok(fs.existsSync(path.join(dir, "data", "files-edition", "transfers.journal")));
});

it("MW15 Cancel on the paste box leaves both folders as they were; the box names the target folder", WRITES, async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "files-host-transfers-")));
  defer(t, () => fs.rmSync(dir, { recursive: true, force: true }));
  const { call, session, root, label, folder, boxes } = await host(t, { answer: 0, dir });
  assert.equal((await call({ op: "clip", session, root, rel: "a.md", mode: "copy" })).ok, true);
  assert.deepEqual(await call({ op: "paste", session, root, toDir: "drafts" }), { ok: true, pasted: false });
  assert.deepEqual(fs.readdirSync(path.join(folder, "drafts")), []);
  // asap #238: the box names the folder the paste goes into, not the root alone.
  const [box] = boxes.filter((b) => b.buttons.includes("Copy"));
  assert.equal(box.message, `Copy “a.md” from “${label}” to “${label}/drafts”?`);
});

// No transfer writes a temp on Windows, and recovery owns a temp by POSIX uid, which Windows lacks.
it("MW29 a temp a crash left in the journal is removed at the next start", WRITES, async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "files-host-transfers-")));
  defer(t, () => fs.rmSync(dir, { recursive: true, force: true }));
  const { openJournal } = await import(pathToFileURL(path.join(__dirname, "..", "native", "transferJournal.mjs")).href);
  const journal = await openJournal({ file: path.join(dir, "data", "files-edition", "transfers.journal") });
  const { tempName } = await import(pathToFileURL(path.join(__dirname, "..", "native", "remoteNames.mjs")).href);
  const temp = path.join(dir, tempName("part"));
  fs.writeFileSync(temp, "half");
  await journal.record({ id: "t1", temp, phase: "writing" });
  await host(t, { answer: 0, dir });
  assert.equal(fs.existsSync(temp), false);
});
