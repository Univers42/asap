// The owner's engine-logins.txt (ruling local-engine-offer LE15–LE30): logins for the engines the
// launch offer finds, written by the owner in "<Documents>/ASAP Databases". Read at most once per
// launch, only from main, and never written: the password goes from here to databases.attach and
// nowhere else. One line per login, tokens split on whitespace, so a password has no spaces:
//   postgres 127.0.0.1:5432 user me password s3cret database app,shop
//   mongodb localhost:27017 user me password s3cret authSource admin database notes
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { validMount, loopbackDatabaseOf } = require("./desktop-mounts");
const { isLocalFile } = require("./desktop-sqlite-folder");
const { MOUNTS_MAX } = require("./desktop-databases");

const LOGINS_FILE = "engine-logins.txt";
const MAX_BYTES = 16384;
const READ_MS = 2000;
const ENGINE_WORDS = Object.freeze({ postgres: "postgresql", postgresql: "postgresql", mysql: "mysql", mariadb: "mariadb", mongodb: "mongodb", mssql: "mssql" });
const ENGINE_NAMES = Object.freeze({ postgresql: "PostgreSQL", mysql: "MySQL", mariadb: "MariaDB", mongodb: "MongoDB", mssql: "SQL Server" });
const HOST_PORT = /^(127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})$/;
const KEYS = new Set(["user", "password", "authSource", "database"]);

// Shown in the LE5 box (LE22). None quotes the file.
const REASONS = Object.freeze({
  notPlain: `${LOGINS_FILE} is not a plain file (a link, a folder or a pipe): ASAP reads only a plain file.`,
  owner: `${LOGINS_FILE} belongs to another account: ASAP uses only a file your account owns.`,
  mode: `${LOGINS_FILE} can be read by other accounts: ASAP uses it only after chmod 600.`,
  size: `${LOGINS_FILE} is empty or larger than ${MAX_BYTES} bytes: ASAP does not read it.`,
  icloud: `${LOGINS_FILE} is in iCloud and not downloaded on this computer: open it once, then launch ASAP again.`,
  slow: `${LOGINS_FILE} took more than ${READ_MS / 1000} seconds to read: ASAP did not use it.`,
  changed: `${LOGINS_FILE} changed while ASAP opened it: ASAP did not use it.`,
  unreadable: `${LOGINS_FILE} could not be read.`,
});

const icloudSibling = (file) => path.join(path.dirname(file), `.${path.basename(file)}.icloud`);

// LE17, LE18: the lstat checks, or the reason the file goes unused.
// Caveat: "blocks === 0" (isLocalFile) also flags an HFS+-compressed file, which then goes
// unused, and misses an iCloud placeholder that reports blocks; that one is caught by the timer.
function refusalOf(stat, uid) {
  if (!stat.isFile()) return REASONS.notPlain;
  if (stat.uid !== uid) return REASONS.owner;
  if ((stat.mode & 0o077) !== 0) return REASONS.mode;
  if (stat.size < 1 || stat.size > MAX_BYTES) return REASONS.size;
  return isLocalFile(stat) ? null : REASONS.icloud;
}

// WHY O_NONBLOCK: a FIFO swapped in after the lstat would otherwise hang the open; the fstat then
// proves the fd is the very file the lstat checked.
async function readOpened({ file, stat, open }) {
  const handle = await open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const now = await handle.stat();
    if (!now.isFile() || now.dev !== stat.dev || now.ino !== stat.ino) return { reason: REASONS.changed };
    const buffer = Buffer.alloc(MAX_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, MAX_BYTES, 0);
    return { text: buffer.toString("utf8", 0, bytesRead) };
  } finally { await handle.close(); }
}

// {text} when the file passed every check, {reason} when it was refused, {} when there is none
// or it is never read (Windows, LE19: stat reports 0666 there, so the mode check proves nothing).
// Caveat: the 2 s timer abandons a stalled read but cannot cancel it; the fd closes when the
// read ends. A slow disk reading a small file past 2 s gets the LE5 box for that launch.
async function readLogins({ file, platform = process.platform, uid = process.getuid?.(), timeoutMs = READ_MS, open = fs.promises.open }) {
  if (platform === "win32") return {};
  let timer;
  try {
    if (fs.lstatSync(icloudSibling(file), { throwIfNoEntry: false })) return { reason: REASONS.icloud };
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return {};
    const reason = refusalOf(stat, uid);
    if (reason) return { reason };
    const slow = new Promise((resolve) => { timer = setTimeout(() => resolve({ reason: REASONS.slow }), timeoutMs); });
    return await Promise.race([readOpened({ file, stat, open }), slow]);
  } catch { return { reason: REASONS.unreadable }; } finally { clearTimeout(timer); }
}

// The file as the offer uses it: whether it may be there (an lstat, no read), its one read, and
// its stamp.
function loginsFile({ file, platform = process.platform, ...options }) {
  return {
    file,
    mayExist: () => platform !== "win32" && [file, icloudSibling(file)].some((f) => Boolean(fs.lstatSync(f, { throwIfNoEntry: false }))),
    read: () => readLogins({ file, platform, ...options }),
    // ND7: which version of the file a failure was seen with; null when it is gone.
    stamp: () => {
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      return stat ? `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}` : null;
    },
  };
}

// One line's fields (LE20), or null when any part is not understood.
function parseLine(tokens) {
  const engine = ENGINE_WORDS[tokens[0]];
  const where = HOST_PORT.exec(tokens[1] ?? "");
  if (!engine || !where || tokens.length % 2 !== 0) return null;
  const keys = {};
  for (let i = 2; i < tokens.length; i += 2) {
    if (!KEYS.has(tokens[i]) || Object.hasOwn(keys, tokens[i])) return null;
    keys[tokens[i]] = tokens[i + 1];
  }
  const port = Number(where[2]);
  const databases = String(keys.database ?? "").split(",");
  if (port < 1 || port > 65535 || !keys.user || !keys.database || (keys.authSource && engine !== "mongodb")) return null;
  if (databases.length > MOUNTS_MAX || databases.some((name) => !name) || new Set(databases).size !== databases.length) return null;
  return { engine, host: where[1], port, user: keys.user, password: keys.password ?? "", ...(keys.authSource ? { authSource: keys.authSource } : {}), databases };
}

// The understood lines, each with its 1-based number. A line not understood is logged by number only.
function parseLogins(text, log) {
  const lines = [];
  String(text).replace(/^﻿/, "").split(/\r?\n/).forEach((raw, index) => {
    const tokens = raw.trim().split(/\s+/);
    if (!tokens[0] || tokens[0].startsWith("#")) return;
    const line = parseLine(tokens);
    if (line) lines.push({ number: index + 1, ...line });
    else log(`[files] ${LOGINS_FILE} line ${index + 1} not understood.`);
  });
  return lines;
}

// The one line for a probed engine: same port, same engine, or a mariadb line for the port the
// "MySQL or MariaDB" probe found. Two such lines: neither, both numbers logged.
function matchLogin(lines, { engine, port }, log) {
  const hits = lines.filter((l) => l.port === port && (l.engine === engine || (engine === "mysql" && l.engine === "mariadb")));
  if (hits.length > 1) log(`[files] ${LOGINS_FILE} lines ${hits.map((h) => h.number).join(" and ")} both match port ${port}; neither is used.`);
  return hits.length === 1 ? hits[0] : null;
}

// What one line would attach (LE21, LE25): its databases not attached yet on this port, each one
// validMount accepts, labelled by name or "<name> (<Engine>)" when the name is taken. skipped:
// the names validMount refused. host: the loopback address the probe reached.
function loginPlan(line, { records, reserved, host = line.host }) {
  const attached = new Set(records.map((m) => loopbackDatabaseOf(m.dsn)).filter((t) => t?.port === line.port).map((t) => t.database));
  const labels = new Set(records.map((m) => m.label));
  const inputs = [];
  const skipped = [];
  for (const name of line.databases.filter((d) => !attached.has(d))) {
    const label = labels.has(name) ? `${name} (${ENGINE_NAMES[line.engine]})` : name;
    const input = { id: crypto.randomUUID(), engine: line.engine, label, host, port: line.port, user: line.user, password: line.password, database: name, ...(line.authSource ? { authSource: line.authSource } : {}) };
    try { validMount(input, reserved); inputs.push(input); } catch { skipped.push(name); }
  }
  return { inputs, skipped };
}

// LE27: every message shown or logged on the login path passes through here.
// Caveat: catches the password as typed, percent-encoded, and in any scheme://user:pw@ userinfo;
// a router that echoed it in another form (base64, cut in half) would get past. A short password
// also blanks the same letters elsewhere in the message: over-hiding, never leaking.
function redact(text, password) {
  let out = String(text).replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, "$1•••@");
  if (!password) return out;
  for (const form of [password, encodeURIComponent(password)]) out = out.split(form).join("•••");
  return out;
}

module.exports = { LOGINS_FILE, ENGINE_NAMES, REASONS, readLogins, loginsFile, parseLogins, matchLogin, loginPlan, redact };
