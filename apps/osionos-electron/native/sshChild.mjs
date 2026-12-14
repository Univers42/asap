// One ssh child of a machine link (machines-ssh ruling MS10–MS12): which ssh runs, the env it
// sees, and how its fate becomes one fixed state. The child's stderr never leaves this module: it
// holds fingerprints, paths and user names, and the renderer only ever hears the state word.
import { existsSync } from "node:fs";
import { posix, win32 } from "node:path";
import { createSftpClient } from "./sftpClient.mjs";
import { childEnv } from "./routerChild.mjs";

// MS50: the first and the last 4 KiB are kept, because ssh prints the line that decides last, after
// whatever banner the server sent. Caveat: the middle of a longer stderr is dropped; a deciding
// line followed by more than 4 KiB of other text is not seen and the attempt reads as offline,
// which retries instead of refusing. Before key exchange a server can send only a disconnect
// reason, and ssh 9.6 prints it cut short (a 30 000-character reason came out as one 449-character
// line, 491 bytes of stderr in all, probed 2026-12-14), so it always fits in the head.
export const STDERR_CAP = 8192;
const STDERR_HALF = STDERR_CAP / 2;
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

// MS51: each pattern is the whole line ssh writes, so a phrase quoted inside another line names
// nothing, and the last matching line decides, because ssh writes its own verdict after whatever
// banner the server sent.
// Caveat: OpenSSH's English text, matched as captured on 9.6 (test/fixtures/ssh-stderr.js). A
// reworded or translated message falls through to offline: the link retries instead of naming the
// refusal, and the pins still refuse the host because StrictHostKeyChecking, not this table,
// enforces them. A banner from the pinned key's holder can still forge a line after which ssh
// writes nothing that matches (a sign-in that then works): that party already owns the link.
const STDERR_STATES = [
  [/^Unable to negotiate with \S+ port \d+: no matching host key type found\./, "key-changed"],
  [/^@\s+WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\s+@$/, "key-changed"],
  [/^Host key verification failed\.$/, "key-changed"],
  [/^\S+@\S+: Permission denied \(/, "needs-key"],
  [/^subsystem request failed on channel \d+$/, "no-sftp"],
];
const lineState = (line) => STDERR_STATES.find(([pattern]) => pattern.test(line))?.[1];
// MS52: a disconnect reason is the only text a server that holds no pinned key can put into
// stderr, and ssh passes its CRLF through as whole lines, so any disconnect line makes the attempt
// offline whatever follows it: a retry, never a refusal that skips the route and nudges a re-pin.
// Caveat: a real disconnect that names a refusal (sshd's "Too many authentication failures")
// reads offline too, and the owner sees a retry instead of needs-key.
const DISCONNECT = "Received disconnect from ";
export function classifyStderr(text) {
  const lines = text.split(/\r?\n/);
  if (lines.some((line) => line.startsWith(DISCONNECT))) return "offline";
  return lines.map(lineState).filter(Boolean).at(-1) ?? "offline";
}

export function collectStderr(stream) {
  let head = Buffer.alloc(0);
  let tail = Buffer.alloc(0);
  let seen = 0;
  stream.on("data", (data) => {
    const chunk = Buffer.from(data);
    seen += chunk.length;
    const room = STDERR_HALF - head.length;
    if (room > 0) head = Buffer.concat([head, chunk.subarray(0, room)]);
    const rest = chunk.subarray(Math.max(room, 0));
    // A copy, so a large chunk is not held alive through a view of its last bytes.
    if (rest.length) tail = Buffer.from(Buffer.concat([tail, rest.subarray(-STDERR_HALF)]).subarray(-STDERR_HALF));
  });
  stream.on("error", () => {});
  // The middle's absence is a line break, so a cut head line and a cut tail line never join.
  const gap = () => (seen > STDERR_CAP ? "\n" : "");
  return { text: () => `${head.toString("utf8")}${gap()}${tail.toString("utf8")}` };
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
