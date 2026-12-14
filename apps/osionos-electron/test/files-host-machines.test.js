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
const { pathToFileURL } = require("node:url");
const { startProxied, sftpServerSkipReason } = require("./support/fake-sftp-server.js");
const { trustedAbove } = require("./support/trusted-above.js");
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
      detail: "ASAP will be able to read files in that folder on that machine. That machine cannot change them safely, so it is shown read-only.",
      defaultId: 0, cancelId: 0,
    }]);
    assert.ok(fs.existsSync(file));
    const roots = await answer({ op: "roots", session });
    assert.deepEqual(roots.body.roots.map((root) => root.label), ["~/notes"]);
  });

  it("MW37-MW39: a folder on OpenSSH's sftp-server is shown with edits on, Make read-only needs no box, and Allow edits asks main's own box", { skip: sftpServerSkipReason() ?? false }, async (t) => {
    const { createSftpClient } = await import(pathToFileURL(path.join(__dirname, "..", "native", "sftpClient.mjs")).href);
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "files-host-edits-")));
    const served = startProxied(createSftpClient, { cwd: base });
    defer(t, () => { served.stop(); fs.rmSync(base, { recursive: true, force: true }); });
    await served.client.ready;
    fs.mkdirSync(path.join(base, "notes"));
    fs.chmodSync(path.join(base, "notes"), 0o755);
    const link = fakeLink({});
    link.client = trustedAbove(served.client, base);
    const { answer, boxes } = await host(t, { registry: fakeRegistry(new Map([[MACHINE, link]])) });
    const { body: { session } } = await answer({ op: "hello", machine: MACHINE });
    const { body: { root: { id: root } } } = await answer({ op: "addRoot", session, rel: "notes" });
    assert.deepEqual((await answer({ op: "roots", session })).body.roots.map((shown) => shown.allowEdits), [true]);
    assert.deepEqual(await answer({ op: "makeReadOnly", session, root }), { status: 200, body: { ok: true, allowEdits: false } });
    assert.equal(boxes.length, 1, "only the Show box");
    assert.deepEqual(await answer({ op: "allowEdits", session, root }), { status: 200, body: { ok: true, allowEdits: true } });
    assert.deepEqual(boxes.slice(1).map(({ buttons, message, defaultId, cancelId }) => ({ buttons, message, defaultId, cancelId })), [{
      buttons: ["Cancel", "Allow edits"], message: "Allow edits in “~/notes” on “build box”?", defaultId: 0, cancelId: 0,
    }]);
    assert.doesNotMatch(JSON.stringify(boxes), new RegExp(base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    const roots = await answer({ op: "roots", session });
    assert.deepEqual(roots.body.roots.map((shown) => shown.allowEdits), [true]);
  });

  it("without a registry a machine's hello is refused and no machine list is made", async (t) => {
    const { answer, file } = await host(t, { registry: null });
    assert.deepEqual(await answer({ op: "hello", machine: MACHINE }), { status: 400, body: { error: "shape" } });
    assert.equal(typeof (await answer({ op: "hello" })).body.session, "string");
    assert.equal(fs.existsSync(file), false);
  });
});
