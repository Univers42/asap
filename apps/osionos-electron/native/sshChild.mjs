// One ssh child of a machine link (machines-ssh ruling MS10–MS12): which ssh runs, the env it
// sees, and how its fate becomes one fixed state. The child's stderr never leaves this module: it
// holds fingerprints, paths and user names, and the renderer only ever hears the state word.
import { existsSync } from "node:fs";
import { posix, win32 } from "node:path";
import { createSftpClient } from "./sftpClient.mjs";
import { childEnv } from "./routerChild.mjs";

// Caveat: only the first 8 KiB are kept. A failure line printed after 8 KiB of other text (a long
// server banner) is not seen and the attempt reads as offline, which retries instead of refusing.
export const STDERR_CAP = 8192;
// Caveat: a child that ignores stdin EOF and SIGTERM holds its stop for the full 2 s. One whose
// stderr a grandchild keeps open (an owner `Match exec` that backgrounds) is given 2 s more for
// 'close' and then let go (MS40): its last stderr bytes go unread, which only matters to a child
// the link is already stopping.
const STOP_TERM_MS = 1000;
const STOP_KILL_MS = 2000;
const STOP_CLOSE_MS = 2000;

// The system copy before PATH, so a writable PATH entry cannot swap the binary that holds the
// pins. Relative PATH entries are dropped: they resolve against whatever folder the app runs in.
// Caveat: existence only — a directory named ssh on PATH is picked and the dial fails as no-ssh.
// ssh-keyscan (MS15) is looked up the same way, so the scan that picks the pins and the ssh that
// holds them come from the same trusted folder.
export function resolveSsh({ name = "ssh", platform = process.platform, env = process.env, exists = existsSync } = {}) {
  const windows = platform === "win32";
  const path = windows ? win32 : posix;
  const file = windows ? `${name}.exe` : name;
  const root = env.SystemRoot ?? env.SYSTEMROOT;
  const fixed = windows ? root && path.join(root, "System32", "OpenSSH", file) : path.join("/usr/bin", file);
  const dirs = (env.PATH ?? env.Path ?? "").split(windows ? ";" : ":").filter((dir) => path.isAbsolute(dir));
  const candidates = [fixed, ...dirs.map((dir) => path.join(dir, file))];
  return candidates.find((file) => file && exists(file)) ?? null;
}

// MS11: no askpass, no display, so ssh can never put a password prompt in front of the owner.
export function sshEnv(parent = process.env) {
  const agent = parent.SSH_AUTH_SOCK;
  return childEnv(agent === undefined ? {} : { SSH_AUTH_SOCK: agent }, parent);
}

// Caveat: OpenSSH's English text, matched as probed on 9.6. A reworded or translated message
// falls through to offline: the link retries instead of naming the refusal, and the pins still
// refuse the host because StrictHostKeyChecking, not this table, enforces them.
const STDERR_STATES = [
  [/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed|no matching host key type found/, "key-changed"],
  [/Permission denied \(/, "needs-key"],
  [/subsystem request failed/, "no-sftp"],
];
export function classifyStderr(text) {
  return STDERR_STATES.find(([pattern]) => pattern.test(text))?.[1] ?? "offline";
}

export function collectStderr(stream) {
  const chunks = [];
  let size = 0;
  stream.on("data", (chunk) => {
    if (size >= STDERR_CAP) return;
    const kept = Buffer.from(chunk).subarray(0, STDERR_CAP - size);
    chunks.push(kept);
    size += kept.length;
  });
  stream.on("error", () => {});
  return { text: () => Buffer.concat(chunks).toString("utf8") };
}

const exited = (child) => child.exitCode !== null || child.signalCode !== null;

function failedAttempt(state) {
  return { outcome: Promise.resolve({ state }), client: null, kill: () => {}, child: null };
}

/**
 * Dials once. `outcome` settles `{ready: true}` on the server's VERSION or `{state}` when the child
 * ends first; a child lost after that is reported through `onLost(state)`.
 */
export function startAttempt({ spawn, command, args, env, onLost = () => {} }) {
  let child;
  try {
    child = spawn(command, args, { env, stdio: "pipe", windowsHide: true });
  } catch (error) {
    return failedAttempt(error?.code === "ENOENT" ? "no-ssh" : "offline");
  }
  let forced = null;
  let isReady = false;
  let settle;
  const outcome = new Promise((resolve) => { settle = resolve; });
  const kill = () => { if (!exited(child)) child.kill("SIGKILL"); };
  const stderr = collectStderr(child.stderr);
  const onFatal = (reason) => {
    if (reason === "no-sftp") forced ??= "no-sftp";
    if (reason === "no-sftp" || reason === "protocol") kill();
  };
  const client = createSftpClient({ input: child.stdout, output: child.stdin, onFatal });
  client.ready.then(() => { isReady = true; settle({ ready: true }); }, () => {});
  child.on("error", (error) => { if (error?.code === "ENOENT") forced ??= "no-ssh"; });
  child.on("close", () => {
    const state = forced ?? classifyStderr(stderr.text());
    if (isReady) onLost(state);
    else settle({ state });
  });
  return { outcome, client, kill, child };
}

// MS10: EOF first so ssh closes the session cleanly, then the signals for one that does not.
// Settles on 'close', or STOP_CLOSE_MS after 'exit' when the pipes stay open (MS40).
export function stopChild(child, timers = globalThis) {
  return new Promise((resolve) => {
    if (exited(child)) { resolve(); return; }
    const pending = [
      timers.setTimeout(() => child.kill("SIGTERM"), STOP_TERM_MS),
      timers.setTimeout(() => child.kill("SIGKILL"), STOP_KILL_MS),
    ];
    const clear = () => { for (const id of pending.splice(0)) timers.clearTimeout(id); };
    const settle = () => { clear(); resolve(); };
    child.once("close", settle);
    child.once("exit", () => { clear(); pending.push(timers.setTimeout(settle, STOP_CLOSE_MS)); });
    if (!child.stdin.writableEnded) child.stdin.end();
  });
}
