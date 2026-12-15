"use strict";
// Main's side of the Run panel (ADR 0109 U4). WB42: a run is on where the delayed input write was
// measured (Linux, bash, 20/20 on 2026-12-15); the Mac and Windows wait for their own measurement.
// The owner turns it on or off with ASAP_TASKS, or "tasks" in desktop-config.json.
const { configOf, flagOf } = require("./desktop-git");

const MEASURED = new Set(["linux"]);

/** WB42: whether runTask runs on this platform, from the environment, then the edition config. */
const wantsTasks = (env, configFile, platform) => flagOf(env.ASAP_TASKS, configOf(configFile).tasks, MEASURED.has(platform));

// WB38: what will be typed, what the runner reads from package.json, and what else it reads.
const runBox = ({ folder, command, bodies, note }) => ({
  buttons: ["Cancel", "Run"],
  message: `Run “${command}” in ${folder}?`,
  detail: [`This line is typed in a new terminal tab:\n${command}`, ...(bodies.length ? [`It runs:\n${bodies.join("\n")}`] : []), note].join("\n\n"),
  checkboxLabel: "Don't ask again for this task while these files stay the same",
});

/** `{ run, remember }`: Run is the second button; Cancel is the default and the Escape answer. */
async function askRun(dialog, win, box) {
  if (!win) return { run: false, remember: false };
  const { response, checkboxChecked } = await dialog.showMessageBox(win, { type: "question", ...runBox(box), checkboxChecked: false, defaultId: 0, cancelId: 0, noLink: true });
  const run = response === 1;
  return { run, remember: run && checkboxChecked === true };
}

/** The `tasks` deps factory hostFsSessions takes; startTask is main's host action. */
async function tasksSide({ load, enabled, dialog, live, startTask, platform = process.platform }) {
  const { createTaskOps } = await load("hostFsTasks.mjs");
  return (deps) => createTaskOps({ ...deps, platform, enabled: () => enabled, confirmRun: (box) => askRun(dialog, live(), box), startTask });
}

module.exports = { wantsTasks, runBox, askRun, tasksSide };
