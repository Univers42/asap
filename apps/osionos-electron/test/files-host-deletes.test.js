"use strict";
// startFilesHost serves a delete through main's own box and the Trash it is given (LF56, LF57): Cancel
// is the first button and the default, and Cancel or Escape leaves the entry where it is. The Trash
// here is a folder under TMPDIR, never the system one.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { defer } = require("./support/defer.js");
const { post } = require("./support/machine-fs-world.js");
const { startFilesHost, deleteBox, FRAME_HEADER } = require("../desktop-files-host");

async function host(t, { trashAnswer }) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "files-host-deletes-")));
  defer(t, () => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, "home");
  const folder = path.join(home, "notes");
  fs.mkdirSync(path.join(folder, "drafts"), { recursive: true });
  fs.writeFileSync(path.join(folder, "a.md"), "a");
  fs.writeFileSync(path.join(folder, "drafts", "b.md"), "b");
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  const mainFrame = { name: "top" };
  const win = { isDestroyed: () => false, isFocused: () => true, webContents: { mainFrame } };
  const frame = { origin: "app://files", url: "app://files/index.html", parent: mainFrame };
  const boxes = [];
  const trashed = [];
  const dialog = {
    showOpenDialog: async () => ({ canceled: false, filePaths: [folder] }),
    showMessageBox: async (_win, box) => {
      boxes.push(box);
      return { response: box.buttons.includes("Move to Trash") ? trashAnswer : 1 };
    },
  };
  const trash = async (abs) => { trashed.push(abs); fs.renameSync(abs, path.join(bin, path.basename(abs))); };
  const started = await startFilesHost({
    nativeDir: path.join(__dirname, "..", "native"), userDataDir: path.join(dir, "data"), home, appPaths: [], asapDir: path.join(home, "ASAP"),
    workspaceDirs: () => [], session: { webRequest: { onBeforeSendHeaders: () => {} } }, webFrameMain: { fromId: () => frame },
    dialog, window: () => win, trash, log: () => {},
  });
  defer(t, () => started.stop());
  const call = async (body) => (await started.handle(post(body, { [FRAME_HEADER]: "7:3" }))).json();
  const { session } = await call({ op: "hello" });
  const { root } = await call({ op: "chooseRoot", session });
  assert.deepEqual(await call({ op: "allowEdits", session, root: root.id }), { ok: true, allowEdits: true });
  const remove = (rel, recursive = false) => call({ op: "delete", session, root: root.id, rel, recursive });
  return { remove, boxes, trashed, folder, bin, label: root.label };
}

const trashBoxes = (boxes) => boxes.filter((box) => box.buttons.includes("Move to Trash"));

// Host folders are read-only on Windows (ADR 0099, LF23, LF49): a delete never reaches the box there.
const WRITES = { skip: process.platform === "win32" ? "host folders are read-only on win32 (LF23, LF49)" : false };

describe("the files host's delete box is main's own (LF56, LF57)", () => {
  it("names a file and a folder with its exact count, Cancel first and the default", () => {
    const file = deleteBox({ label: "~/notes", name: "a.md" });
    assert.deepEqual(file.buttons, ["Cancel", "Move to Trash"]);
    assert.match(file.message, /Move “a\.md” in “~\/notes” to the Trash\?/);
    const folder = deleteBox({ label: "~/notes", name: "drafts", folder: true, count: 1 });
    assert.match(folder.message, /Move the folder “drafts” in “~\/notes” to the Trash\?/);
    assert.match(folder.detail, /It holds 1 item\./);
    assert.match(deleteBox({ label: "~/notes", name: "drafts", folder: true, count: 0 }).detail, /It holds 0 items\./);
    assert.match(deleteBox({ label: "~/notes", name: "drafts", folder: true, count: 12 }).detail, /It holds 12 items\./);
  });

  it("moves the entry to the given Trash on the second button only", WRITES, async (t) => {
    const { remove, boxes, trashed, folder, bin, label } = await host(t, { trashAnswer: 1 });
    assert.deepEqual(await remove("drafts", true), { ok: true, deleted: true });
    assert.deepEqual(trashed, [path.join(folder, "drafts")]);
    assert.ok(fs.existsSync(path.join(bin, "drafts", "b.md")));
    const [box] = trashBoxes(boxes);
    assert.deepEqual([box.defaultId, box.cancelId], [0, 0]);
    assert.equal(box.message, `Move the folder “drafts” in “${label}” to the Trash?`);
    assert.match(box.detail, /It holds 1 item\./);
  });

  for (const [why, response] of [["Cancel", 0], ["Escape", -1]]) {
    it(`leaves the entry where it is on ${why}`, WRITES, async (t) => {
      const { remove, boxes, trashed, folder } = await host(t, { trashAnswer: response });
      assert.deepEqual(await remove("a.md"), { ok: true, deleted: false });
      assert.equal(trashBoxes(boxes).length, 1);
      assert.deepEqual(trashed, []);
      assert.equal(fs.readFileSync(path.join(folder, "a.md"), "utf8"), "a");
    });
  }
});

// Caveat: reads main.js as text without running Electron; a Trash built dynamically would pass unseen.
const handsHostTheTrash = (main) => /startFilesHost\(\{[^\n]*trash: \(p\) => shell\.trashItem\(p\)/.test(main);

it("main.js hands the files host the system Trash, as it does the files edition (LF56)", () => {
  assert.ok(handsHostTheTrash(fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8")));
});
