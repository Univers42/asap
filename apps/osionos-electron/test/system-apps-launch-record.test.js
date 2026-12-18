"use strict";

// LP1 / LP13: a program-tab launch (record: true) answers the launched-pid record or a handoff.
// The page's own launch stays {ok:true}; gtk-launch and flatpak entries are handoffs, unscanned.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "native", "systemApps.mjs")).href);
const LINUX_ONLY = { skip: process.platform !== "linux" ? "Linux desktop entries" : false };
let root;
let n = 0;

before(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "launch-record-apps-")); });
after(() => fs.rmSync(root, { recursive: true, force: true }));

const put = (file, content = "") => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); return file; };
const tool = (dir, name) => { fs.chmodSync(put(path.join(dir, name), "#!/bin/sh\n"), 0o755); };

// One Linux home with entry `Alpha` (Exec as given) in `apps`, `launchers` on PATH, and a fake
// /proc where each run starts process 777 the way gio-launch-desktop does.
async function linux({ exec = "alpha %U", launchers = ["gio"], apps = "usr-share/applications", code = 0 } = {}) {
  const home = path.join(root, `h${n++}`);
  const bin = path.join(home, "bin");
  for (const name of launchers) tool(bin, name);
  const sys = path.join(home, apps);
  put(path.join(sys, "alpha.desktop"), `[Desktop Entry]\nType=Application\nName=Alpha\nExec=${exec}\n`);
  const procDir = path.join(home, "proc");
  put(path.join(procDir, "uptime"), "6.00 1.00");
  put(path.join(procDir, "sys/kernel/random/boot_id"), "boot-a\n");
  const ran = [];
  const run = async (command, args, env) => {
    ran.push([command, args, env]);
    put(path.join(procDir, "777", "stat"), "777 (alpha) S 1 1 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 700 0 0\n");
    put(path.join(procDir, "777", "environ"), `ASAP_LAUNCH_TOKEN=${env.ASAP_LAUNCH_TOKEN}\0GIO_LAUNCHED_DESKTOP_FILE_PID=777\0`);
    return code;
  };
  const { createSystemApps } = await load();
  const state = path.join(home, "state");
  const systemApps = createSystemApps({
    file: path.join(state, "system-apps.json"), cacheFile: path.join(state, "cache.json"), iconDir: path.join(state, "icons"),
    platform: "linux", env: { XDG_DATA_HOME: path.join(home, "none"), XDG_DATA_DIRS: path.dirname(sys), PATH: bin }, home,
    platformIcon: async () => null, run, shares: [], procDir,
  });
  const [app] = (await systemApps.list()).apps;
  return { systemApps, app, ran };
}

describe("program-tab launch record (LP1, LP13)", LINUX_ONLY, () => {
  it("records the process gio started, with a token for this launch only", async () => {
    const { systemApps, app, ran } = await linux();
    const got = await systemApps.launch(app.id, { record: true });
    assert.equal(got.ok, true);
    const { token, after: tick, ...record } = got.record;
    assert.deepEqual(record, { id: app.id, name: "Alpha", pid: 777, start: 700, bootId: "boot-a" });
    assert.equal(tick, 599);
    assert.equal(ran[0][2].ASAP_LAUNCH_TOKEN, token);
    const again = await systemApps.launch(app.id, { record: true });
    assert.notEqual(again.record.token, token, "a new token per launch");
  });

  it("the page's own launch stays {ok:true} and carries no token", async () => {
    const { systemApps, app, ran } = await linux();
    assert.deepEqual(await systemApps.launch(app.id), { ok: true });
    assert.ok(!("ASAP_LAUNCH_TOKEN" in ran[0][2]));
  });

  it("gtk-launch is a handoff until measured (U6)", async () => {
    const { systemApps, app } = await linux({ launchers: ["gtk-launch"] });
    assert.deepEqual(await systemApps.launch(app.id, { record: true }), { ok: true, handoff: "gtk_launch" });
  });

  it("a flatpak entry is a handoff: Exec runs flatpak, or the file is a flatpak export (LP13)", async () => {
    const byExec = await linux({ exec: "/usr/bin/flatpak run --branch=stable org.kde.kate" });
    assert.deepEqual(await byExec.systemApps.launch(byExec.app.id, { record: true }), { ok: true, handoff: "flatpak" });
    const byPlace = await linux({ apps: "var/lib/flatpak/exports/share/applications" });
    assert.deepEqual(await byPlace.systemApps.launch(byPlace.app.id, { record: true }), { ok: true, handoff: "flatpak" });
  });

  it("a failed launch is a failure, record or not", async () => {
    const { systemApps, app } = await linux({ code: 1 });
    assert.deepEqual(await systemApps.launch(app.id, { record: true }), { ok: false, reason: "launch_failed" });
  });
});
