// The git repository the files smoke's Source Control steps read and commit in (ADR 0109 U3):
// a granted folder holding one committed file, then that file changed, so the panel has one
// modified file to list, diff, stage and commit. The owner's identity is the container's own
// $HOME/.gitconfig, which main's git reads for user.name/user.email (gitRunner ownerValues).
// The fixture runs git.real, the image's untouched git, so /tmp/git-argv.log holds main's runs only.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const HOME = process.env.HOME ?? "/tmp/home";
export const REPO_ROOT = join(HOME, "Repo");
export const REPO = { label: "Repo", file: "tracked.txt", branch: "main", before: "first line\n", after: "first line\nchanged by the smoke\n" };
export const GIT_REAL = existsSync("/usr/bin/git.real") ? "/usr/bin/git.real" : "git";
export const ARGV_LOG = "/tmp/git-argv.log";

const git = (...args) => execFileSync(GIT_REAL, ["-C", REPO_ROOT, ...args], { stdio: ["ignore", "pipe", "pipe"] }).toString("utf8");

/** Writes the repository and the owner's identity; returns the root entry for folders.json. */
export function writeRepo() {
  mkdirSync(REPO_ROOT, { recursive: true });
  writeFileSync(join(HOME, ".gitconfig"), "[user]\n\tname = Smoke Owner\n\temail = smoke@example.invalid\n");
  git("init", "-q", "-b", REPO.branch);
  writeFileSync(join(REPO_ROOT, REPO.file), REPO.before);
  git("add", REPO.file);
  git("commit", "-q", "-m", "first commit");
  writeFileSync(join(REPO_ROOT, REPO.file), REPO.after);
  writeFileSync(ARGV_LOG, "");
  return { id: "9c2e3f4a5b6d7e81", realpath: REPO_ROOT, appOrigin: "app://files", addedAt: Date.now(), allowEdits: true };
}

/** The repository's last commit subject, read with git.real. */
export const lastSubject = () => git("log", "-1", "--format=%s").trim();
