// The host keys a new machine answers with (DESIGN §4.2, ruling MS15). Each route is scanned by
// its own ssh-keyscan, all at once, with no shell. The output is the only thing read (stderr is
// dropped: it names hosts), and a route reads as keys only when every line is a well-formed key of
// a type the scan asked for, so the pins written later are exactly what the server presented.
import { spawn as nodeSpawn } from "node:child_process";
import grammar from "../desktop-ssh-grammar.js";
import { resolveSsh, sshEnv } from "./sshChild.mjs";

// Caveat: 6 s for the whole scan and -T 4 per route: a machine slower than that to send its keys
// (a sleeping NAS waking on the first packet) reads as timeout, and the owner adds it again.
// Caveat: 16 KiB of output is several times what three keys need even at rsa-16384; a server that
// sends more is read as unreachable rather than parsed in part.
export const SCAN_LIMITS = Object.freeze({ overallMs: 6000, outputCap: 16384 });
const ASKED = new Set(["ssh-ed25519", "ecdsa-sha2-nistp256", "ecdsa-sha2-nistp384", "ecdsa-sha2-nistp521", "ssh-rsa"]);

// The key type an SSH wire blob names in its first string (RFC 4253 §6.6), or null when the text
// is not canonical base64 or the string does not fit.
// Caveat: only that name is checked, not the key material after it. A blob with the right name and
// a broken key is pinned, and every later dial then fails as key-changed: refused, never trusted.
function blobType(text) {
  const blob = Buffer.from(text, "base64");
  if (blob.length < 4 || blob.toString("base64") !== text) return null;
  const end = 4 + blob.readUInt32BE(0);
  return end <= blob.length ? blob.subarray(4, end).toString("latin1") : null;
}

// One `<host> <type> <base64>` line → the pin line `<type> <base64>`, or null.
function keyOf(line) {
  const fields = line.split(" ");
  if (fields.length !== 3 || !fields[0]) return null;
  const [, type, text] = fields;
  const key = `${type} ${text}`;
  return ASKED.has(type) && grammar.keyLineType(key) === type && blobType(text) === type ? key : null;
}

// Caveat: one bad line refuses the whole route, so a future ssh-keyscan that prints a new kind of
// line reads every machine as unreachable (over-refusal) until this learns the line.
function parseKeys(text) {
  const keys = [];
  for (const line of text.split(/\r?\n/)) {
    if (line === "" || line.startsWith("#")) continue;
    const key = keyOf(line);
    if (!key) return null;
    if (!keys.includes(key)) keys.push(key);
  }
  return keys.length ? keys : null;
}

function scanRoute({ route, port, spawn, keyscanPath, env, cap }) {
  let settle;
  const done = new Promise((resolve) => { settle = resolve; });
  let settled = false;
  const end = (result, keys) => {
    if (settled) return;
    settled = true;
    settle(keys ? { name: route.name, result, keys } : { name: route.name, result });
  };
  const child = keyscanPath ? startKeyscan({ route, port, spawn, keyscanPath, env }) : null;
  if (!child) { end("unreachable"); return { done, timeout() {} }; }
  const chunks = [];
  let size = 0;
  child.stdout.on("data", (chunk) => {
    if (settled) return;
    size += chunk.length;
    if (size > cap) { child.kill("SIGKILL"); end("unreachable"); } else chunks.push(chunk);
  });
  child.on("error", () => end("unreachable"));
  child.on("close", () => { const keys = parseKeys(Buffer.concat(chunks).toString("utf8")); end(keys ? "keys" : "unreachable", keys); });
  return { done, timeout() { if (!settled) { child.kill("SIGKILL"); end("timeout"); } } };
}

// A spawn that throws (EACCES on a swapped binary) is the same answer as a host that never replies.
function startKeyscan({ route, port, spawn, keyscanPath, env }) {
  const args = ["-T", "4", "-p", String(port), "-t", "ed25519,ecdsa,rsa", "--", route.host];
  try {
    return spawn(keyscanPath, args, { env: sshEnv(env), stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  } catch {
    return null;
  }
}

/**
 * Scans every route at once. Resolves, in route order, `{name, result: "keys", keys}` or
 * `{name, result: "unreachable" | "timeout"}`; never rejects.
 */
export function scanHostKeys({ routes, port = 22, spawn = nodeSpawn, keyscanPath = resolveSsh({ name: "ssh-keyscan" }), env = process.env, timers = globalThis, limits = SCAN_LIMITS }) {
  const scans = routes.map((route) => scanRoute({ route, port, spawn, keyscanPath, env, cap: limits.outputCap }));
  return new Promise((resolve) => {
    const timer = timers.setTimeout(() => { for (const scan of scans) scan.timeout(); }, limits.overallMs);
    Promise.all(scans.map((scan) => scan.done)).then((results) => { timers.clearTimeout(timer); resolve(results); });
  });
}
