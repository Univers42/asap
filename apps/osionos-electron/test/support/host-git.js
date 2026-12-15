// The system git a fixture drives on this host, where native/gitBinary.mjs looks for it: Git for
// Windows under %ProgramFiles% on win32, /usr/bin/git on the Linux and macOS runners.
const path = require("node:path");

const IS_WINDOWS = process.platform === "win32";
const HOST_GIT = IS_WINDOWS
  ? path.win32.join(process.env.ProgramFiles || "C:\\Program Files", "Git", "cmd", "git.exe")
  : "/usr/bin/git";

// git config reads a backslash as an escape, so a Windows path goes into a config value with slashes.
const configPath = (file) => (IS_WINDOWS ? file.split(path.sep).join("/") : file);

// The env plain (unhardened) git runs under: Windows needs SystemRoot and git's own PATH to start.
function plainGitEnv(home) {
  const base = { HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
  if (!IS_WINDOWS) return { ...base, PATH: "/usr/bin:/bin" };
  return { ...base, USERPROFILE: home, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
}

module.exports = { HOST_GIT, configPath, plainGitEnv };
