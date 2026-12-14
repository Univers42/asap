"use strict";
// Adding a machine, a system of kind "ssh" (DESIGN §4.1–4.2, ruling machines-ssh MS14–MS15). The
// order is the ruling's: the request is checked whole, box 1 names every route before anything
// depends on the host (a decline answers alike for a known and an unknown host, and dials
// nothing), then each route is scanned, then box 2 shows the key, then the record is sealed with
// that one key, the strongest the routes agree on (MS42): a second pinned type would be a second
// key an attacker could serve. No refusal message quotes a host, a user or a key.
const crypto = require("node:crypto");
const os = require("node:os");
const grammar = require("./desktop-ssh-grammar");
const { validLabel } = require("./desktop-mounts");

// Caveat: fixed by the ruling, not measured: an owner with a seventh way to reach one machine, or
// a seventeenth machine, is refused with a 422 that says the limit.
const MAX_ROUTES = 6;
const MAX_MACHINES = 16;
const ROUTE_NAME_MAX = 40;
const RSA_MIN_BITS = 2048;
const DECLINED = "The system was declined in ASAP's dialog.";

function refuse(status, message, extra = {}) { throw Object.assign(new Error(message), { status, ...extra }); }

// An absent user is the login name on this computer, the one ssh itself would use, written into
// the record so the argv always passes -l (MS5) and the pins never depend on who runs ASAP later.
function machineUser(user, localUser) {
  if (user !== undefined) {
    if (!grammar.validUser(user)) refuse(422, "The user must be 1 to 32 letters, digits, dots, dashes or underscores, not starting with a dash.");
    return user;
  }
  let login = null;
  try { login = localUser(); } catch { login = null; }
  if (!grammar.validUser(login)) refuse(422, "Your login name on this computer cannot be an ssh user; give the machine a user.");
  return login;
}

function machineRoutes(routes) {
  if (!Array.isArray(routes) || routes.length < 1 || routes.length > MAX_ROUTES) refuse(422, `A machine has 1 to ${MAX_ROUTES} routes.`);
  const names = new Set();
  return routes.map((route) => {
    const name = validLabel(route?.name, "route", ROUTE_NAME_MAX);
    if (names.has(name.toLowerCase())) refuse(422, `Two routes are named "${name}"; give each its own name.`);
    names.add(name.toLowerCase());
    if (!grammar.validHost(route.host)) refuse(422, `The route "${name}" needs a host name, or an IP address without brackets or a zone.`);
    return { id: crypto.randomUUID(), name, host: route.host };
  });
}

/** The `ssh` part of a new record; route ids come from here, never from the request. */
function machineSsh(input, localUser = () => os.userInfo().username) {
  const user = machineUser(input.user, localUser);
  if (input.port !== undefined && !grammar.validPort(input.port)) refuse(422, "The port must be a whole number from 1 to 65535.");
  const routes = machineRoutes(input.routes);
  return { user, ...(input.port === undefined ? {} : { port: input.port }), routes, hostKeys: [] };
}

// Routes that answer must present one key set: two sets mean two machines, or one route that
// reaches something else, and either way there is nothing safe to pin. The whole set is compared,
// not only the pinned key, so a route serving one extra key still disagrees.
function agreedKeys(answered) {
  const sets = answered.map(({ keys }) => [...new Set(keys)].sort().join("\n"));
  if (sets.some((set) => set !== sets[0])) refuse(409, "The routes of this machine answered with different host keys; nothing was added.", { error: "routes_disagree" });
  return grammar.byStrength([...new Set(answered[0].keys)]);
}

function pinnable(keys) {
  const pin = keys[0];
  if (grammar.keyLineType(pin) === "ssh-rsa" && grammar.rsaBits(pin) < RSA_MIN_BITS) {
    refuse(422, `This machine's strongest host key is an RSA key under ${RSA_MIN_BITS} bits, which ASAP does not pin; nothing was added.`, { error: "weak_host_key" });
  }
  return pin;
}

// A machine is its one pinned key, so a stored record pinning it names a machine already stored.
function checkFits(records, pin = null) {
  const machines = records.filter((record) => record.kind === "ssh");
  if (machines.length >= MAX_MACHINES) refuse(422, `ASAP keeps at most ${MAX_MACHINES} machines; remove one first.`);
  const twin = pin && machines.find((record) => record.ssh?.hostKeys?.includes(pin));
  if (twin) refuse(409, `The machine "${twin.label}" already has this host key.`, { error: "system_exists" });
}

function keyQuestion(label, keys, answered) {
  const strongest = keys[0];
  const others = new Set(keys.map(grammar.keyLineType)).size - 1;
  return { label, type: grammar.keyLineType(strongest), fingerprint: grammar.keyFingerprint(strongest), others, routes: answered.map(({ name }) => name) };
}

/**
 * The add flow for a validated ssh system. `machine`: confirmRoutes({label, routes}) and
 * confirmKey({label, type, fingerprint, others, routes}) resolve true for yes; scanKeys is
 * native/hostKeyScan.mjs's scanHostKeys; inOneBox is the shared box limiter. Every default says no.
 */
function createMachineAdd({ records, save, machine = {} }) {
  const { confirmRoutes = async () => false, confirmKey = async () => false } = machine;
  const scanKeys = machine.scanKeys ?? (async (scan) => (await import("./native/hostKeyScan.mjs")).scanHostKeys(scan));
  const inOneBox = machine.inOneBox ?? (async (ask) => ({ answer: await ask() }));
  const ask = async (box, question) => {
    const asked = await inOneBox(() => box(question));
    if (asked.refused) refuse(429, "Another ASAP dialog is open or opened a moment ago; try again.", { error: "busy" });
    if (asked.answer !== true) refuse(403, DECLINED, { error: "system_declined" });
  };
  return async function addMachine(system) {
    const { label, ssh } = system;
    const port = ssh.port ?? 22;
    await ask(confirmRoutes, { label, routes: ssh.routes.map(({ name, host }) => ({ name, user: ssh.user, host, port })) });
    checkFits(records());
    const results = await scanKeys({ routes: ssh.routes.map(({ name, host }) => ({ name, host })), port });
    const answered = results.filter(({ result }) => result === "keys");
    if (!answered.length) refuse(502, "No route of this machine answered.", { error: "unreachable", details: { routes: results.map(({ name, result }) => ({ name, result })) } });
    const keys = agreedKeys(answered);
    const pin = pinnable(keys);
    checkFits(records(), pin);
    await ask(confirmKey, keyQuestion(label, keys, answered));
    // From the re-read to the write, synchronous: a second add cannot slip in between.
    const current = records();
    checkFits(current, pin);
    const stored = { ...system, ssh: { ...ssh, hostKeys: [pin] } };
    save([...current, stored]);
    return stored;
  };
}

module.exports = { DECLINED, refuse, machineSsh, createMachineAdd };
