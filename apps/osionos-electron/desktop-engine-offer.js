// The launch offer for database engines on this computer (ruling local-engine-offer LE1–LE14).
// After the folder offers, main checks whether a program answers on the usual loopback port of
// each engine ASAP can attach, and offers to open "Attach a database" with engine, host and port
// filled in. No login is guessed: the owner types the rest, or wrote it in engine-logins.txt
// (LE15–LE30), and then this offer attaches the databases that file names, after a yes.
const net = require("node:net");
const path = require("node:path");
const { folderDialogs } = require("./desktop-folder-dialogs");
const { OFFERS_MAX, FOLDER_NAME, readDeclined, saveDeclined, offerWhenFocused } = require("./desktop-own-folder");
const { MOUNTS_MAX } = require("./desktop-databases");
const { sealedFiles } = require("./desktop-seal");
const { LOGINS_FILE, ENGINE_NAMES, loginsFile, parseLogins, matchLogin, loginPlan, redact } = require("./desktop-engine-logins");

// LE1: fixed, with no override. Port 3306 is MySQL's and MariaDB's alike.
const PROBES = Object.freeze([
  { engine: "postgresql", port: 5432, name: "PostgreSQL" },
  { engine: "mysql", port: 3306, name: "MySQL or MariaDB" },
  { engine: "mongodb", port: 27017, name: "MongoDB" },
  { engine: "mssql", port: 1433, name: "SQL Server" },
]);
const HOSTS = ["127.0.0.1", "::1"];
const PROBE_MS = 300;

const declinedKey = ({ engine, port }) => `engine-offer:${engine}:${port}`;

// Caveat: an accepted connection is not proof of the engine: any program can hold the port, so
// the box says "a program is answering". A loaded computer that takes over 300 ms to accept goes
// unoffered until the next launch. Each launch may leave one connection line in the engine's log.
// Nothing is written to the socket and nothing is read from it (LE2).
function answers(host, port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(PROBE_MS, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

// The engines answering on this computer that are neither attached (taken: loopback ports in use
// by a mount or by ASAP itself) nor declined, each with the address that answered.
async function findEngines({ taken, declined, table = PROBES, connect = answers, log = console.error }) {
  const open = table.filter((probe) => !taken.includes(probe.port) && !declined.includes(declinedKey(probe)));
  const found = await Promise.all(open.map(async (probe) => {
    try {
      for (const host of HOSTS) if (await connect(host, probe.port)) return { ...probe, host };
    } catch { log(`[files] engine offer: port ${probe.port} could not be checked.`); }
    return null;
  }));
  return found.filter(Boolean);
}

// ND7: a database that failed to attach, remembered for this exact engine-logins.txt. The stamp
// carries nothing derived from the password, and any edit to the file changes it.
// Caveat: dev:ino:size:mtimeMs misses an edit that keeps the size within one mtime tick (a
// coarse-clock filesystem); that name then stays unoffered until the next real edit.
const failedKey = (line, database, stamp) => `engine-failed:${line.engine}:${line.port}:${database}@${stamp}`;

function rememberFailed({ declinedFile, keys, stamp }) {
  if (!stamp || keys.length === 0) return;
  const kept = readDeclined(declinedFile).filter((k) => !k.startsWith("engine-failed:") || k.endsWith(`@${stamp}`));
  saveDeclined(declinedFile, [...new Set([...kept, ...keys])]);
}

// The usable login of each found engine, by port: the line, and what it would attach (LE20, LE21),
// less the names that failed with this same file (ND7).
function loginsByPort({ found, text, stamp, declined, databases, log }) {
  const lines = parseLogins(text, log);
  const byPort = new Map();
  for (const engine of found) {
    const line = matchLogin(lines, engine, log);
    if (!line) continue;
    const plan = loginPlan(line, { records: databases.records(), reserved: databases.reservedPorts(), host: engine.host });
    if (plan.skipped.length > 0) log(`[files] engine offer: ${plan.skipped.length} databases on port ${engine.port} cannot be attached.`);
    const inputs = plan.inputs.filter((i) => !declined.includes(failedKey(line, i.database, stamp)));
    byPort.set(engine.port, { line, stamp, inputs, skipped: plan.skipped, remembered: plan.inputs.length - inputs.length });
  }
  return byPort;
}

// The engines to offer, each with its login when one can be used, or the note its LE5 box gains.
// WHY probe the attached ports too when the file may be there: a port with one database attached
// still gets an offer while its login line names another (LE16 reads the file only after a probe).
async function offersOf({ databases, logins, declined, table, connect, log }) {
  const mayRead = logins?.mayExist() ?? false;
  const found = await findEngines({ taken: mayRead ? databases.reservedPorts() : databases.loopbackPorts(), declined, table, connect, log });
  const file = found.length > 0 && mayRead ? await logins.read() : {};
  const byPort = file.text ? loginsByPort({ found, text: file.text, stamp: logins.stamp(), declined, databases, log }) : new Map();
  // ND6: skipped names alone no longer keep a port offered; they would lead to the window again.
  const unattachedLeft = (port) => (byPort.get(port)?.inputs.length ?? 0) > 0;
  const taken = databases.loopbackPorts(unattachedLeft);
  return found.filter((engine) => !taken.includes(engine.port)).flatMap((engine) => {
    const login = byPort.get(engine.port);
    if (login?.inputs.length > 0) return [{ engine, login }];
    // ND7: every name left failed with this file; the shipped box would only lead to the same failure.
    return login?.remembered > 0 ? [] : [{ engine, note: file.reason }];
  });
}

// ND1: read right before each box, so an engine attached earlier in this launch counts.
function fitsCap({ offer, databases, log }) {
  const count = databases.records().length;
  if (offer.login ? count + offer.login.inputs.length <= MOUNTS_MAX : count < MOUNTS_MAX) return true;
  log(`[files] engine offer: port ${offer.engine.port} not offered: ${count} of ${MOUNTS_MAX} databases attached.`);
  return false;
}

const ATTACH_HINT = "Attach a database (⌘⇧D / Ctrl+Shift+D)";

// LE25–LE27, ND3: one attach at a time with the login in memory, then one box for all of them.
// A failure names the shortcut instead of opening the window, which could refuse at the cap; no
// message shown or logged carries the password.
async function attachLogin({ engine, login, databases, declinedFile, showResult, log }) {
  const { line, inputs } = login;
  const failed = [];
  for (const input of inputs) {
    try { await databases.attach(input); } catch (e) { failed.push({ database: input.database, text: `${input.database}: ${redact(e.message, line.password)}` }); }
  }
  if (failed.length > 0) log(`[files] engine offer: ${failed.length} of ${inputs.length} databases on port ${engine.port} not attached.`);
  rememberFailed({ declinedFile, keys: failed.map((f) => failedKey(line, f.database, login.stamp)), stamp: login.stamp });
  await showResult({
    message: `Attached ${inputs.length - failed.length} of ${inputs.length} ${inputs.length === 1 ? "database" : "databases"} on port ${engine.port}.`,
    detail: failed.length > 0 ? [...failed.map((f) => f.text), ATTACH_HINT].join("\n\n") : "",
  });
}

// One box, and with a login its attaches and their result, under one whileAsking (LE26).
function askOne({ offer, options }) {
  const { databases, ask, askLogin, logins, inKeychain } = options;
  const { engine, login, note } = offer;
  if (!login) return databases.whileAsking(() => ask({ ...engine, note }));
  return databases.whileAsking(async () => {
    const answer = await askLogin({
      name: ENGINE_NAMES[login.line.engine], port: engine.port, file: logins.file, user: login.line.user,
      names: login.inputs.map((i) => i.database), skipped: login.skipped, inKeychain: inKeychain(),
    });
    if (answer === "attach") await attachLogin({ engine, login, ...options });
    return answer;
  });
}

// room: the boxes this launch may still show. ask({name, port, note}) and askLogin(...) answer
// "attach" | "later" | "never". openAttach({engine, host, port}) opens the attach window.
// logins: loginsFile(...) or none. Answers the engines a box was shown for.
async function offerEngines(options) {
  const { room, declinedFile, databases, openAttach, table, connect, log = console.error } = options;
  const shown = [];
  if (room <= 0) return shown;
  const offers = await offersOf({ databases, logins: options.logins, declined: readDeclined(declinedFile), table, connect, log });
  for (const offer of offers) {
    if (shown.length >= room) break;
    if (!fitsCap({ offer, databases, log })) continue;
    const { engine } = offer;
    let answer;
    try { answer = await askOne({ offer, options: { inKeychain: () => false, ...options, log } }); } catch (e) { log("[files] engine offer:", e.message); continue; }
    if (answer === "never") saveDeclined(declinedFile, [...readDeclined(declinedFile), declinedKey(engine)]);
    shown.push({ engine: engine.engine, port: engine.port, answer });
    if (answer !== "attach" || offer.login) continue;
    // ND2: the window would refuse every attach at the cap.
    if (databases.records().length < MOUNTS_MAX) openAttach({ engine: engine.engine, host: engine.host, port: engine.port });
    else log(`[files] engine offer: attach window for port ${engine.port} not opened: ${MOUNTS_MAX} databases attached.`);
    // WHY stop after a no-login "attach" only (ND5): the window is now in front, and a box would
    // cover it. A login box's result box is answered before the next box opens.
    break;
  }
  return shown;
}

// The folder offers first, then the engines, under one cap of boxes per launch (LE10).
function launchOffers({ win, dialog, documentsDir, userDataDir, databases, openAttach, inOneBox = null }) {
  const { offerEngine, offerLogin, showLoginResult } = folderDialogs({ dialog, window: () => win, inOneBox });
  const declinedFile = path.join(userDataDir, "files-edition", "declined-folders.json");
  const logins = loginsFile({ file: path.join(documentsDir, FOLDER_NAME, LOGINS_FILE) });
  // Lazy: the keychain is asked only when a login box is about to say where the password goes.
  const inKeychain = () => sealedFiles(require("electron").safeStorage).sealed;
  offerWhenFocused({
    win, dialog, documentsDir, userDataDir, databases, inOneBox,
    afterFolders: (folders) => offerEngines({
      room: OFFERS_MAX - folders.length, declinedFile, databases, logins, inKeychain, openAttach,
      ask: offerEngine, askLogin: offerLogin, showResult: showLoginResult,
    }).catch((e) => console.error("[files] engine offer:", e.message)),
  });
}

module.exports = { PROBES, answers, findEngines, offerEngines, launchOffers };
