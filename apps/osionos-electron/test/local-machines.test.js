"use strict";
// The page's side of machines (DESIGN §4, ruling machines-ssh MS14–MS17, MS35): every answer of
// /api/systems for a kind "ssh" system, read through the real route table. No body may carry a
// host, a user, a key, a fingerprint, a path or anything ssh wrote (MS16).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { defer } = require("./support/defer.js");
const { createDatabases } = require("../desktop-databases");
const { createSystems } = require("../desktop-systems");

const ED = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDZUu+S7r1cAf+020w26EUpKY+8txxQ/Kz35q5zdtX56";
const EC = "ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBA92nLGtTzTh7J41lGyGVXQstAoRIt1Js1Z1awxq5Fizukm84nLoG55palOemzHSXjuuuKyehLTEzxTbeziVjNY=";
const keychain = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => "gnome_libsecret",
  encryptString: (t) => Buffer.from(`enc(${t})`),
  decryptString: (b) => b.toString().replace(/^enc\((.*)\)$/s, "$1"),
};
const session = { verify: (h) => h === "Bearer t" };
// Every host, user, key and path the rig holds, the fingerprint prefix, ssh's own words, and the
// keys that would carry one.
const LEAK = /10\.0\.0|nas\.local|alice|AAAA|SHA256|known_hosts|\/|denied|Host key verification|"host"|"user"|"hostKeys"/i;
const yes = async () => true;
const no = async () => false;
const answered = (...lines) => async ({ routes }) => routes.map(({ name }) => ({ name, result: "keys", keys: lines }));
const office = { kind: "ssh", label: "Studio", user: "alice", routes: [{ name: "Office", host: "10.0.0.5" }, { name: "VPN", host: "nas.local" }] };

async function rig(t, machine = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "local-machines-"));
  defer(t, () => fs.rmSync(dir, { recursive: true, force: true }));
  const { createLocalApi } = await import(pathToFileURL(path.join(__dirname, "..", "native", "localApi.mjs")).href);
  const databases = createDatabases({ file: path.join(dir, "mounts.json"), safeStorage: null, router: () => ({}), confirm: no });
  const systems = createSystems({ file: path.join(dir, "systems.json"), safeStorage: keychain, confirm: yes, machine: { localUser: () => "alice", confirmRoutes: yes, confirmKey: yes, scanKeys: answered(ED), ...machine } });
  const api = createLocalApi({ session, registry: { stores: () => [] }, databases, serve: async () => new Response("{}"), systems });
  const call = async (method, p, body) => {
    const res = await api(new Request(`app://osionos${p}`, { method, headers: { authorization: "Bearer t", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }));
    const text = await res.text();
    assert.doesNotMatch(text, LEAK, `${method} ${p} leaked a host, user, key or path: ${text}`);
    return { status: res.status, body: JSON.parse(text) };
  };
  return { api, call, dir, systems };
}

test("POST /api/systems adds a machine: 201 with id, label and kind only", async (t) => {
  const { call } = await rig(t);
  const { status, body } = await call("POST", "/api/systems", office);
  assert.equal(status, 201);
  assert.deepEqual(Object.keys(body.system), ["id", "label", "kind"]);
  assert.deepEqual({ ...body.system, id: "" }, { id: "", label: "Studio", kind: "ssh" });
});

test("every refusal of a machine add has its own error and quotes no host, user or key (MS14, MS16)", async (t) => {
  const down = async ({ routes }) => routes.map(({ name }, i) => ({ name, result: i ? "timeout" : "unreachable" }));
  const split = async () => [{ name: "Office", result: "keys", keys: [ED] }, { name: "VPN", result: "keys", keys: [EC] }];
  const cases = [
    [{ confirmRoutes: no }, office, 403, { error: "system_declined", message: "The system was declined in ASAP's dialog." }],
    [{ confirmKey: no }, office, 403, { error: "system_declined", message: "The system was declined in ASAP's dialog." }],
    [{ inOneBox: async () => ({ refused: true }) }, office, 429, { error: "busy" }],
    [{ scanKeys: down }, office, 502, { error: "unreachable", details: { routes: [{ name: "Office", result: "unreachable" }, { name: "VPN", result: "timeout" }] } }],
    [{ scanKeys: split }, office, 409, { error: "routes_disagree" }],
    [{}, { ...office, routes: [{ name: "Office", host: "-oProxyCommand=x" }] }, 422, { error: "system_refused" }],
  ];
  for (const [machine, body, status, expected] of cases) {
    const answer = await (await rig(t, machine)).call("POST", "/api/systems", body);
    assert.equal(answer.status, status, JSON.stringify(expected));
    const { message, ...rest } = answer.body;
    assert.equal(typeof message, "string");
    assert.deepEqual({ ...rest, ...(expected.message ? { message } : {}) }, expected);
  }
  const twice = await rig(t);
  await twice.call("POST", "/api/systems", office);
  const again = await twice.call("POST", "/api/systems", { ...office, label: "Again" });
  assert.deepEqual([again.status, again.body.error], [409, "system_exists"]);
});
