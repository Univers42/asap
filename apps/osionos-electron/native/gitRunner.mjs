// How main runs git for the Source Control panel (ADR 0109 U3, ruling WB25-WB28, WB31, WB32). A
// repository is a folder the owner chose, not one they wrote, so nothing it configures may run a
// program: every key that names one is blanked through GIT_CONFIG_COUNT (WB25; a `-c` cannot blank a
// driver named `a=b`), the drivers the repo declares are found and blanked per op (WB26), and the env
// is built from nothing (WB27). Only a real `.git` directory owned by this user is served (WB31,
// WB28). Each run is bounded in time and output and killed as a process group (WB32), one at a time
// per root. git's stderr goes to main's log only, never to the page (LF25).
import { spawn as spawnChild } from "node:child_process";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { refusedFor } from "./hostFsWhy.mjs";

// `--literal-pathspecs`: a file named `*.txt` names itself, never every text file.
export const GIT_PREFIX = Object.freeze(["--no-pager", "--no-optional-locks", "--literal-pathspecs"]);
export const CAP_BYTES = 4 * 1024 * 1024;
const STDERR_CAP = 64 * 1024;
const QUEUE_CAP = 8;
const C0 = /[\u0000-\u001f\u007f]/;
const DRIVER_SCAN = ["config", "-z", "--get-regexp", "^(filter|diff)\\."];

/** WB25: every key a repository could use to run a program, as [key, value] pairs. */
export function hardeningPairs({ hooksDir, noProgram }) {
  return [
    ["core.fsmonitor", "false"], ["core.hooksPath", hooksDir], ["core.pager", "cat"], ["core.editor", "false"],
    ["core.askPass", ""], ["core.sshCommand", ""], ["diff.external", ""], ["diff.ignoreSubmodules", "all"],
    ["sequence.editor", "false"], ["commit.gpgSign", "false"], ["tag.gpgSign", "false"], ["credential.helper", ""],
    ["protocol.allow", "never"], ["log.showSignature", "false"], ["gpg.program", noProgram],
    ["gpg.ssh.program", noProgram], ["gpg.x509.program", noProgram], ["gpg.ssh.defaultKeyCommand", ""],
    ["gc.auto", "0"], ["maintenance.auto", "false"], ["submodule.recurse", "false"],
  ];
}

/** WB26: blanking pairs for every filter and diff driver `config -z --get-regexp` listed. */
export function driverPairs(nulText) {
  const filters = new Set();
  const diffs = new Set();
  for (const entry of nulText.split("\0")) {
    if (entry === "") continue;
    const key = entry.split("\n", 1)[0];
    const first = key.indexOf(".");
    const last = key.lastIndexOf(".");
    if (last <= first) continue;
    const name = key.slice(first + 1, last);
    if (C0.test(name)) throw refusedFor("git-failed");
    (key.slice(0, first).toLowerCase() === "filter" ? filters : diffs).add(name);
  }
  const pairs = [];
  for (const name of filters) {
    pairs.push([`filter.${name}.clean`, ""], [`filter.${name}.smudge`, ""], [`filter.${name}.process`, ""], [`filter.${name}.required`, "false"]);
  }
  for (const name of diffs) pairs.push([`diff.${name}.textconv`, ""], [`diff.${name}.command`, ""]);
  return pairs;
}

function basicEnv({ platform, home, env }) {
  const base = { HOME: home, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };
  if (platform !== "win32") return { PATH: "/usr/bin:/bin", ...base };
  const systemRoot = env.SystemRoot || "C:\\Windows";
  return { PATH: path.win32.join(systemRoot, "System32"), SystemRoot: systemRoot, ...base };
}

/** WB27: the env of a hardened run, from nothing; `pairs` travel as GIT_CONFIG_COUNT/KEY_n/VALUE_n. */
export function gitEnv({ platform, home, env = {}, globalFile, root, pairs }) {
  const built = { ...basicEnv({ platform, home, env }), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: globalFile };
  built.GIT_DIR = path.join(root, ".git");
  built.GIT_WORK_TREE = root;
  built.GIT_CONFIG_COUNT = String(pairs.length);
  pairs.forEach(([key, value], index) => {
    built[`GIT_CONFIG_KEY_${index}`] = key;
    built[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  return built;
}

export function createGitRunner({
  binary, hooksDir, noProgram, globalFile, home, platform = process.platform, env = process.env,
  spawn = spawnChild, timeoutMs = 10_000, capBytes = CAP_BYTES, log = () => {},
  getuid = process.getuid ? () => process.getuid() : null,
}) {
  const tails = new Map();
  const depth = new Map();
  const running = new Set();
  const base = hardeningPairs({ hooksDir, noProgram });

  // Caveat: on Windows only git itself is killed (no process groups there); a filter it started may
  // outlive the deadline. The 4 MiB cap counts stdout only; stderr is cut at 64 KiB for the log.
  function exec(file, argv, childEnv, { cwd, input }) {
    return new Promise((resolve, reject) => {
      const group = platform !== "win32";
      const child = spawn(file, argv, { cwd, env: childEnv, detached: group, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      const chunks = [];
      let size = 0;
      let stderr = "";
      let settled = false;
      const killAll = () => {
        try { if (group && child.pid) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); } catch { /* already gone */ }
      };
      const finish = (failure, answer) => {
        if (settled) return;
        settled = true;
        running.delete(stop);
        clearTimeout(timer);
        killAll();
        if (stderr) log(`git ${argv.find((arg) => !arg.startsWith("-")) ?? ""}: ${stderr.trim().slice(0, 2000)}`);
        if (failure) reject(refusedFor(failure)); else resolve(answer);
      };
      const timer = setTimeout(() => finish("timeout"), timeoutMs);
      const stop = () => finish("timeout");
      running.add(stop);
      child.stdout.on("data", (chunk) => {
        size += chunk.length;
        if (size > capBytes) finish("git-failed"); else chunks.push(chunk);
      });
      child.stderr.on("data", (chunk) => { if (stderr.length < STDERR_CAP) stderr += chunk.toString("utf8"); });
      child.on("error", () => finish("git-missing"));
      child.on("close", (code) => finish(null, { code: code ?? 1, stdout: Buffer.concat(chunks) }));
      child.stdin.on("error", () => {});
      child.stdin.end(input ?? "");
    });
  }

  // WB31 + WB28: a `.git` directory by lstat, owned by this user; anything else is not served.
  async function checkRepo(root) {
    let stat;
    try { stat = await lstat(path.join(root, ".git")); } catch { throw refusedFor("not-a-repo"); }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw refusedFor("not-a-repo");
    if (getuid && stat.uid !== getuid()) throw refusedFor("not-a-repo");
  }

  function queued(root, task) {
    const waiting = depth.get(root) ?? 0;
    if (waiting >= QUEUE_CAP) return Promise.reject(refusedFor("busy"));
    depth.set(root, waiting + 1);
    const next = (tails.get(root) ?? Promise.resolve()).then(task, task);
    const tail = next.catch(() => {}).finally(() => {
      const left = depth.get(root) - 1;
      if (left === 0) { depth.delete(root); tails.delete(root); } else depth.set(root, left);
    });
    tails.set(root, tail);
    return next;
  }

  const hardenedEnv = (root, pairs) => gitEnv({ platform, home, env, globalFile, root, pairs });

  /** git `args` in `root`, hardened: `{code, stdout}`; refusals carry their why. */
  async function run(root, args, { input, pairs = [] } = {}) {
    await checkRepo(root);
    return queued(root, async () => {
      const { path: file } = await binary.resolve();
      const scan = await exec(file, [...GIT_PREFIX, ...DRIVER_SCAN], hardenedEnv(root, base), { cwd: root });
      if (scan.code !== 0 && scan.code !== 1) throw refusedFor("git-failed");
      const all = [...base, ...pairs, ...driverPairs(scan.stdout.toString("utf8"))];
      return exec(file, [...GIT_PREFIX, ...args], hardenedEnv(root, all), { cwd: root, input });
    });
  }

  /** WB28: `{name, email, excludesFile}` from the owner's own config ("" when unset); runs no driver. */
  async function ownerValues(root) {
    await checkRepo(root);
    return queued(root, async () => {
      const { path: file } = await binary.resolve();
      const values = {};
      for (const [field, key] of [["name", "user.name"], ["email", "user.email"], ["excludesFile", "core.excludesFile"]]) {
        const answer = await exec(file, [...GIT_PREFIX, "-C", root, "config", "--get", key], basicEnv({ platform, home, env }), { cwd: root });
        if (answer.code !== 0 && answer.code !== 1) throw refusedFor("git-failed");
        values[field] = answer.code === 0 ? answer.stdout.toString("utf8").trim() : "";
      }
      return values;
    });
  }

  /** Kills every live run's process group, each answering timeout; main calls it on quit. */
  const stop = () => { for (const each of [...running]) each(); };

  return { run, ownerValues, stop };
}
