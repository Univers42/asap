"use strict";
// Main's side of the Source Control panel (ADR 0109 U3). WB36: reading is on where its canary has
// run (Linux; the Mac 2026-12-15, git 2.54, 47/47) and writing is off everywhere until the Windows
// canary runs too; the owner turns
// either on with ASAP_GIT_READ / ASAP_GIT_WRITE, or "gitRead" / "gitWrite" in desktop-config.json.
// The git main runs gets an empty global config and a hooks folder that does not exist, both under
// main's own userData (WB25, WB27), so nothing outside the repository and the owner's HOME values
// read by WB28 shapes a run.
const path = require("node:path");
const { mkdirSync, writeFileSync, readFileSync } = require("node:fs");

const FIRST_LINE_SHOWN = 120;
const READ_CANARY_GREEN = new Set(["linux", "darwin"]);

function configOf(configFile) {
  try {
    const parsed = JSON.parse(readFileSync(configFile, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

const flagOf = (envValue, configValue, fallback) => {
  if (envValue) return envValue !== "0";
  return typeof configValue === "boolean" ? configValue : fallback;
};

/** WB36: `{ read, write }` for this platform, from the environment, then the edition config. */
function wantsGit(env, configFile, platform) {
  const config = configOf(configFile);
  return {
    read: flagOf(env.ASAP_GIT_READ, config.gitRead, READ_CANARY_GREEN.has(platform)),
    write: flagOf(env.ASAP_GIT_WRITE, config.gitWrite, false),
  };
}

// WB34: the first line and the author are main's own reading; the second button commits.
const commitBox = ({ firstLine, author }) => {
  const shown = firstLine.length > FIRST_LINE_SHOWN ? `${firstLine.slice(0, FIRST_LINE_SHOWN)}…` : firstLine;
  return {
    buttons: ["Cancel", "Commit"],
    message: `Commit “${shown}”?`,
    detail: `The commit is made as ${author}.\n\nThis repository's hooks do not run.`,
  };
};

/** `{ git, stop }`: the `git` deps factory hostFsSessions takes, and the kill main calls on quit. */
async function gitSide({ load, userDataDir, home, flags, confirmCommit, platform = process.platform, log = () => {} }) {
  const { createGitBinary } = await load("gitBinary.mjs");
  const { createGitRunner } = await load("gitRunner.mjs");
  const { createGitOps } = await load("hostFsGit.mjs");
  const own = path.join(userDataDir, "files-edition", "git");
  mkdirSync(own, { recursive: true });
  const globalFile = path.join(own, "empty-global");
  writeFileSync(globalFile, "");
  const runner = createGitRunner({
    binary: createGitBinary({ platform }),
    hooksDir: path.join(own, "no-hooks"), noProgram: path.join(own, "no-program"),
    globalFile, home, platform, log,
  });
  return {
    git: (deps) => createGitOps({ ...deps, platform, runner, confirmCommit, canRead: () => flags.read, canWrite: () => flags.write }),
    stop: () => runner.stop(),
  };
}

module.exports = { configOf, flagOf, wantsGit, commitBox, gitSide };
