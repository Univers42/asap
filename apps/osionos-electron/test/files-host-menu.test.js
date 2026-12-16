"use strict";
// startFilesHost pops a row menu from main's own label table when it is handed Electron's Menu, and
// answers Unsupported without it, so the frame falls back to drawing its own (hostMenu).
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { defer } = require("./support/defer.js");
const { post } = require("./support/machine-fs-world.js");
const { startFilesHost, FRAME_HEADER } = require("../desktop-files-host");

async function host(t, Menu) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "files-host-menu-")));
  defer(t, () => fs.rmSync(dir, { recursive: true, force: true }));
  const mainFrame = { name: "top" };
  const win = { isDestroyed: () => false, isFocused: () => true, webContents: { mainFrame } };
  const frame = { origin: "app://files", url: "app://files/index.html", parent: mainFrame };
  const started = await startFilesHost({
    nativeDir: path.join(__dirname, "..", "native"), userDataDir: path.join(dir, "data"), home: dir, appPaths: [], asapDir: path.join(dir, "ASAP"),
    workspaceDirs: () => [], session: { webRequest: { onBeforeSendHeaders: () => {} } }, webFrameMain: { fromId: () => frame },
    dialog: {}, window: () => win, Menu, log: () => {},
  });
  defer(t, () => started.stop());
  const call = async (body) => (await started.handle(post(body, { [FRAME_HEADER]: "7:3" }))).json();
  const { session } = await call({ op: "hello" });
  return (items, held = null) => call({ op: "menu", session, items, held });
}

describe("the files host's row menu (hostMenu)", () => {
  it("pops main's labels over its window and answers the id clicked", async (t) => {
    const shown = [];
    const Menu = {
      buildFromTemplate: (template) => ({
        popup: ({ window }) => { shown.push({ window, labels: template.map((item) => item.label || item.type) }); template[0].click(); },
        closePopup: () => {},
        once: () => {},
      }),
    };
    const menu = await host(t, Menu);
    assert.deepEqual(await menu([{ id: "rename", disabled: false }, { id: "delete", disabled: true }], "readOnly"), { ok: true, chosen: "rename" });
    assert.equal(shown.length, 1);
    assert.ok(shown[0].window);
    assert.equal(shown[0].labels[0], "Rename");
  });

  it("answers Unsupported with no Menu handed in", async (t) => {
    const menu = await host(t, null);
    assert.deepEqual(await menu([{ id: "open", disabled: false }]), { error: "Unsupported" });
  });
});
