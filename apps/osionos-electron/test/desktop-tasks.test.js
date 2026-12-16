// Main's side of the Run panel (ADR 0109 U4, WB38 WB40 WB42): the flag, and the box that says yes.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { wantsTasks, runBox, askRun } = require("../desktop-tasks");

const NOTE = "The runner also reads settings from this folder (.npmrc, .yarnrc.yml, included makefiles), and those can run code too.";
const BOX = { folder: "/srv/proj", command: "npm run -- 'build'", bodies: ["prebuild: echo pre", "build: echo built > out.txt"], note: NOTE };

test("WB42: on where the input timing was measured (Linux bash), off elsewhere until it is; env, then config", () => {
  const none = path.join(os.tmpdir(), "no-such-config.json");
  assert.equal(wantsTasks({}, none, "linux"), true);
  assert.equal(wantsTasks({}, none, "darwin"), false);
  assert.equal(wantsTasks({ ASAP_TASKS: "1" }, none, "darwin"), true);
  assert.equal(wantsTasks({ ASAP_TASKS: "0" }, none, "linux"), false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tasks-flag-"));
  const config = path.join(dir, "desktop-config.json");
  fs.writeFileSync(config, JSON.stringify({ tasks: true }));
  assert.equal(wantsTasks({}, config, "darwin"), true);
  fs.rmSync(dir, { recursive: true });
});

test("WB38: the box names the folder, the exact line, every body and the fixed runner note", () => {
  const box = runBox(BOX);
  assert.deepEqual(box.buttons, ["Cancel", "Run"]);
  const text = `${box.message}\n${box.detail}`;
  for (const part of [BOX.folder, BOX.command, ...BOX.bodies, NOTE]) assert.ok(text.includes(part), part);
  assert.equal(typeof box.checkboxLabel, "string");
});

test("WB38 WB40: Cancel is the default and the Escape answer; remember counts only with Run", async () => {
  const shown = [];
  const dialog = (response, checkboxChecked) => ({ showMessageBox: async (win, opts) => { shown.push([win, opts]); return { response, checkboxChecked }; } });
  assert.deepEqual(await askRun(dialog(1, true), "win", BOX), { run: true, remember: true });
  assert.deepEqual(await askRun(dialog(1, false), "win", BOX), { run: true, remember: false });
  assert.deepEqual(await askRun(dialog(0, true), "win", BOX), { run: false, remember: false });
  assert.equal(shown[0][0], "win");
  assert.equal(shown[0][1].defaultId, 0);
  assert.equal(shown[0][1].cancelId, 0);
  assert.equal(shown[0][1].checkboxChecked, false);
  assert.deepEqual(await askRun(dialog(1, true), null, BOX), { run: false, remember: false }, "no window: no box, no run");
});
