// Which git the Source Control panel runs (ADR 0109 U3, ruling WB24). Absolute candidates only, so a
// folder's PATH or a planted `git` next to it never decides. On a Mac /usr/bin/git without the
// Command Line Tools is a stub that opens an install dialog, so it is never run, nor is xcrun; the
// CLT git is reached through the directory `xcode-select -p` prints. One `--version`, refused below
// 2.32 (the floor the hardening keys were proved on).
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";
import { refusedFor } from "./hostFsWhy.mjs";

export const GIT_FLOOR = [2, 32];
const VERSION = /^git version (\d+)\.(\d+)(?:\.(\d+))?/;
const XCODE_SELECT = "/usr/bin/xcode-select";
const MAC_STUB = "/usr/bin/git";

/** `[major, minor, patch]` from `git --version`'s line, or null. */
export function versionOf(text) {
  const match = VERSION.exec(String(text).trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)] : null;
}

export const meetsFloor = (version) => Boolean(version) && (version[0] > GIT_FLOOR[0] || (version[0] === GIT_FLOOR[0] && version[1] >= GIT_FLOOR[1]));

const isFile = (file) => {
  try { return statSync(file).isFile(); } catch { return false; }
};

// Caveat: a hung `--version` or `xcode-select` is cut at 5 s and read as no git.
const runQuietly = (file, args) => new Promise((resolve) => {
  execFile(file, args, { timeout: 5000, env: { PATH: "/usr/bin:/bin", LC_ALL: "C" }, windowsHide: true }, (error, stdout) => {
    resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout: String(stdout ?? "") });
  });
});

async function firstCandidate({ platform, env, exists, run }) {
  if (platform === "win32") {
    const file = env.ProgramFiles ? path.win32.join(env.ProgramFiles, "Git", "cmd", "git.exe") : null;
    return file && exists(file) ? file : null;
  }
  if (platform !== "darwin") return ["/usr/bin/git", "/usr/local/bin/git"].find(exists) ?? null;
  const fixed = ["/opt/homebrew/bin/git", "/usr/local/bin/git"].find(exists);
  if (fixed) return fixed;
  const selected = await run(XCODE_SELECT, ["-p"]);
  const dir = selected.code === 0 ? selected.stdout.trim() : "";
  if (!dir.startsWith("/")) return null;
  const file = path.posix.join(dir, "usr", "bin", "git");
  return file !== MAC_STUB && exists(file) ? file : null;
}

/** `{ resolve() }`: `{path, version}` of the git to run, or a `git-missing` refusal; a success is kept. */
export function createGitBinary({ platform = process.platform, env = process.env, exists = isFile, run = runQuietly } = {}) {
  let found = null;
  async function resolve() {
    if (found) return found;
    const file = await firstCandidate({ platform, env, exists, run });
    if (!file) throw refusedFor("git-missing");
    const answer = await run(file, ["--version"]);
    const version = answer.code === 0 ? versionOf(answer.stdout) : null;
    if (!meetsFloor(version)) {
      const refusal = refusedFor("git-missing");
      if (version) refusal.version = version.join(".");
      throw refusal;
    }
    found = { path: file, version: version.join(".") };
    return found;
  }
  return { resolve };
}
