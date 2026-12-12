// The launch offer for database engines on this computer (ruling local-engine-offer LE1–LE14).
// After the folder offers, main checks whether a program answers on the usual loopback port of
// each engine ASAP can attach, and offers to open "Attach a database" with engine, host and port
// filled in. No login is guessed and nothing is attached here: the owner types the rest.
const net = require("node:net");
const path = require("node:path");
const { folderDialogs } = require("./desktop-folder-dialogs");
const { OFFERS_MAX, readDeclined, saveDeclined, offerWhenFocused } = require("./desktop-own-folder");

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

// room: the boxes this launch may still show. ask({name, port}) => "attach" | "later" | "never".
// openAttach({engine, host, port}) opens the attach window. Answers the engines a box was shown for.
async function offerEngines({ room, declinedFile, databases, ask, openAttach, table, connect, log = console.error }) {
  const shown = [];
  if (room <= 0) return shown;
  const found = await findEngines({ taken: databases.loopbackPorts(), declined: readDeclined(declinedFile), table, connect, log });
  for (const engine of found.slice(0, room)) {
    let answer;
    try { answer = await databases.whileAsking(() => ask(engine)); } catch (e) { log("[files] engine offer:", e.message); continue; }
    if (answer === "never") saveDeclined(declinedFile, [...readDeclined(declinedFile), declinedKey(engine)]);
    if (answer === "attach") openAttach({ engine: engine.engine, host: engine.host, port: engine.port });
    shown.push({ engine: engine.engine, port: engine.port, answer });
    // WHY stop: the attach window is now in front; a second box would cover it.
    if (answer === "attach") break;
  }
  return shown;
}

// The folder offers first, then the engines, under one cap of boxes per launch (LE10).
function launchOffers({ win, dialog, documentsDir, userDataDir, databases, openAttach }) {
  const { offerEngine } = folderDialogs({ dialog, window: () => win });
  const declinedFile = path.join(userDataDir, "files-edition", "declined-folders.json");
  offerWhenFocused({
    win, dialog, documentsDir, userDataDir, databases,
    afterFolders: (folders) => offerEngines({ room: OFFERS_MAX - folders.length, declinedFile, databases, ask: offerEngine, openAttach })
      .catch((e) => console.error("[files] engine offer:", e.message)),
  });
}

module.exports = { PROBES, answers, findEngines, offerEngines, launchOffers };
