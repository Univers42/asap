// startFilesHost with a machine registry: the machines' folders are served beside this computer's,
// their list lives in files-edition/machine-folders.json, and the Show box is main's own text.
// Without a registry nothing of the machines exists (MS18, MS22, MS26).
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { defer } = require("./support/defer.js");
const { TREE } = require("./support/fake-remote-client.js");
const { MACHINE, post, fakeLink, fakeRegistry } = require("./support/machine-fs-world.js");
const { startFilesHost, FRAME_HEADER } = require("../desktop-files-host");

const FRAME = "7:3";

function fakeWindow() {
  const mainFrame = { name: "top" };
  const win = { isDestroyed: () => false, isFocused: () => true, webContents: { mainFrame } };
  const frame = { origin: "app://files", url: `app://files/index.html?machine=${MACHINE}`, parent: mainFrame };
  return { win, webFrameMain: { fromId: () => frame } };
}

async function host(t, { registry }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "files-host-machines-"));
  defer(t, () => fs.rmSync(dir, { recursive: true, force: true }));
  const { win, webFrameMain } = fakeWindow();
  const boxes = [];
  const dialog = { showMessageBox: async (_win, box) => { boxes.push(box); return { response: 1 }; } };
  const systems = { find: (id) => (id === MACHINE ? { id, kind: "ssh", label: "build box" } : null) };
  const started = await startFilesHost({
    nativeDir: path.join(__dirname, "..", "native"), userDataDir: dir, home: dir, appPaths: [], asapDir: path.join(dir, "ASAP"),
    workspaceDirs: () => [], session: { webRequest: { onBeforeSendHeaders: () => {} } }, webFrameMain, dialog, window: () => win,
    registry, systems, safeStorage: null, log: () => {},
  });
  defer(t, () => started.stop());
  const answer = async (body) => {
    const response = await started.handle(post(body, { [FRAME_HEADER]: FRAME }));
    return { status: response.status, body: await response.json() };
  };
  return { answer, boxes, file: path.join(dir, "files-edition", "machine-folders.json") };
}

describe("the files host serves a machine's folders when it has a registry", () => {
  it("adds a folder through main's own Show box and keeps it in machine-folders.json", async (t) => {
    const registry = fakeRegistry(new Map([[MACHINE, fakeLink({ ...TREE })]]));
    const { answer, boxes, file } = await host(t, { registry });
    const { body: { session } } = await answer({ op: "hello", machine: MACHINE });
    assert.equal(typeof session, "string");
    const added = await answer({ op: "addRoot", session, rel: "notes" });
    assert.equal(added.body.ok, true, JSON.stringify(added.body));
    assert.deepEqual(boxes.map(({ buttons, message, detail, defaultId, cancelId }) => ({ buttons, message, detail, defaultId, cancelId })), [{
      buttons: ["Cancel", "Show"],
      message: "Show “~/notes” of “build box” in the Explorer?",
      detail: "ASAP will be able to read files in that folder on that machine. Nothing there can be changed.",
      defaultId: 0, cancelId: 0,
    }]);
    assert.ok(fs.existsSync(file));
    const roots = await answer({ op: "roots", session });
    assert.deepEqual(roots.body.roots.map((root) => root.label), ["~/notes"]);
  });

  it("without a registry a machine's hello is refused and no machine list is made", async (t) => {
    const { answer, file } = await host(t, { registry: null });
    assert.deepEqual(await answer({ op: "hello", machine: MACHINE }), { status: 400, body: { error: "shape" } });
    assert.equal(typeof (await answer({ op: "hello" })).body.session, "string");
    assert.equal(fs.existsSync(file), false);
  });
});
