// The systems the owner names in Settings → Systems & data (Systems & data P1, DESIGN §2).
// systems.json = {version: 1, systems}, sealed like mounts.json because a host says where the
// owner's data lives. Kind "address" names a host and dials nothing; kind "ssh" is a machine,
// added by desktop-machines.js. Adding either asks the owner in a native dialog (ruling
// systems-p1 S1): a page script could otherwise store hosts, or tell a stored host from a fresh
// one by its 409. "This computer" (id "local") is built in and never written here.
const crypto = require("node:crypto");
const { sealedFiles } = require("./desktop-seal");
const { hostOf, validLabel } = require("./desktop-mounts");
const { DECLINED, refuse, machineSsh, createMachineAdd } = require("./desktop-machines");

const VERSION = 1;

// The stored record. id and createdAt come from the caller, never from the request body.
// A name that reads like a built-in group would pass for one (S5); checked on adding, not on load.
const RESERVED = /^(this\s+computer|unsorted|server\s+\d+)$/i;
// localUser: the login name a machine without a user gets (desktop-machines.js).
function validSystem(input, id, createdAt, localUser) {
  if (input?.kind !== "address" && input?.kind !== "ssh") refuse(422, "A system added here is kind \"address\" or \"ssh\".");
  const label = validLabel(input.label, "system");
  if (RESERVED.test(label)) refuse(422, `"${label}" is the name of a built in group; give the system another.`);
  if (input.kind === "ssh") return { id, kind: "ssh", label, sources: [], createdAt, ssh: machineSsh(input, localUser) };
  return { id, kind: "address", label, address: { host: hostOf(input.host) }, sources: [], createdAt };
}

// A file from a newer ASAP, or one that does not parse, is refused, not read as empty: the next
// save would erase it. JSON.parse's own message quotes the text, which names hosts, so it is
// replaced before anything can log it; so is the keychain's, when it cannot open the file (S2).
function loadSystems(file, safeStorage) {
  let read;
  try { read = sealedFiles(safeStorage).read(file); } catch (e) {
    if (e?.code === "KEYCHAIN_LOCKED") throw e;
    refuse(500, "systems.json cannot be opened; ASAP leaves it as it is.");
  }
  if (!read) return [];
  let stored;
  try { stored = JSON.parse(read.text); } catch { refuse(500, "systems.json is not valid JSON; ASAP leaves it as it is."); }
  const version = Number.isInteger(stored?.version) ? stored.version : "unknown";
  if (version !== VERSION) refuse(500, `systems.json is version ${version}; this ASAP reads version ${VERSION}.`);
  return Array.isArray(stored.systems) ? stored.systems : [];
}

// Returns whether the file is sealed by the OS keychain (false: a 0600 plain file).
function saveSystems(file, systems, safeStorage) {
  return sealedFiles(safeStorage).write(file, JSON.stringify({ version: VERSION, systems }));
}

// confirm({label, host}) resolves true when the owner says yes; the default says no. It runs after
// the body is valid and before anything reads the file, so a decline answers the same for every
// host. From the stored records to the write, add is synchronous: two requests cannot interleave.
// machine: the boxes, scan and limiter of an ssh add (desktop-machines.js createMachineAdd).
function createSystems({ file, safeStorage, confirm = async () => false, machine = {} }) {
  const records = () => loadSystems(file, safeStorage);
  const addMachine = createMachineAdd({ records, save: (systems) => saveSystems(file, systems, safeStorage), machine });
  const sameHost = (a, b) => a.address?.host?.toLowerCase() === b.address.host.toLowerCase();
  return {
    records,
    find: (id) => records().find((s) => s.id === String(id)) ?? null,
    async add(input) {
      const system = validSystem(input, crypto.randomUUID(), new Date().toISOString(), machine.localUser);
      if (system.kind === "ssh") return addMachine(system);
      if (await confirm({ label: system.label, host: system.address.host }) !== true) refuse(403, DECLINED);
      const current = records();
      const twin = current.find((s) => sameHost(s, system));
      if (twin) refuse(409, `The system "${twin.label}" already names this host.`);
      saveSystems(file, [...current, system], safeStorage);
      return system;
    },
    remove(id) {
      if (String(id) === "local") refuse(422, "This computer is built in and cannot be removed.");
      const current = records();
      if (!current.some((s) => s.id === String(id))) refuse(404, "No such system.");
      saveSystems(file, current.filter((s) => s.id !== String(id)), safeStorage);
    },
  };
}

module.exports = { validSystem, loadSystems, saveSystems, createSystems };
