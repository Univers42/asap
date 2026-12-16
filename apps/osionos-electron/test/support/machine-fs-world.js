"use strict";
// The files host's fs API with the machines' dispatcher in front, over an in-memory SFTP client and
// a fake link and registry: what host-fs-machines.test.js drives. `seen` keeps every answer and
// event a test produced, so the MS23 check scans all of them.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { sealedFiles } = require("../../desktop-seal.js");
const { defer } = require("./defer.js");
const { createFakeClock } = require("./fake-clock.js");
const { TREE, fakeClient } = require("./fake-remote-client.js");

const native = path.join(__dirname, "..", "..", "native");
const MACHINE = "0b6c2f1e-4a7d-4c3b-9f21-6d8e5a4b3c2d";
const LOCAL_ID = "aaaaaaaaaaaaaaaa";
const FRAME = "7:3";

function post(body, headers = {}) {
  const request = new Request("app://files/api/fs", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  Object.defineProperty(request, "initiatorOrigin", { value: "app://files" });
  return request;
}

function fakeLink(tree) {
  const link = { runs: 0, status: "ready", client: fakeClient(tree) };
  link.state = () => ({ state: link.status, route: null });
  link.run = async (task) => { link.runs += 1; return task(link.client); };
  link.runLong = async (task) => { link.runs += 1; return task(link.client, { step: (work) => work, now: () => 0 }); };
  return link;
}

function fakeRegistry(links) {
  const listeners = new Set();
  return {
    dialled: [],
    link(id) { this.dialled.push(id); return links.get(id) ?? null; },
    existing: (id) => links.get(id) ?? null,
    onForget(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async forget(id) { links.delete(id); for (const listener of listeners) await listener(id); },
  };
}

// `link` and `clock` replace the fake link and the poll hub's clock, for the real-server and
// hung-read tests (machine-fs-sshd.test.js, machine-fs-deadline.test.js). `edits`, `sensitive` and
// `remove` answer the machine's Allow edits, sensitive-file and delete boxes (`remove` may be a
// function of the box, for a test that changes the tree while the box is open); each box asked lands in `boxes`.
// `host` is the host actions' deps (ADR 0109); `chooseSave` is Download a copy's save dialog (BF45).
async function setup(t, { confirm = true, limits, link: given, clock = createFakeClock(), edits = true, sensitive = true, remove = true, writable = true, host = null, chooseSave = null } = {}) {
  const { createFsApi } = await import(pathToFileURL(path.join(native, "hostFsApi.mjs")).href);
  const { createFsSessions } = await import(pathToFileURL(path.join(native, "hostFsSessions.mjs")).href);
  const { createMachineFs } = await import(pathToFileURL(path.join(native, "hostFsMachines.mjs")).href);
  const { createPollHub, POLL_LIMITS } = await import(pathToFileURL(path.join(native, "remotePollHub.mjs")).href);
  const { openMachineRoots } = await import(pathToFileURL(path.join(native, "machineRoots.mjs")).href);
  // The real host roots hand out realpaths (hostRoots.mjs); macOS tmpdir is a /var link to /private/var.
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "host-fs-machines-")));
  defer(t, () => fs.rmSync(dir, { recursive: true, force: true }));
  const localDir = path.join(dir, "local");
  fs.mkdirSync(localDir);
  fs.writeFileSync(path.join(localDir, "here.md"), "local");
  const tree = { ...TREE };
  const link = given ?? fakeLink(tree);
  const registry = fakeRegistry(new Map([[MACHINE, link]]));
  const resolved = [];
  const asked = [];
  const boxes = [];
  const roots = {
    list: async () => [{ id: LOCAL_ID, label: "local", missing: false, allowEdits: false }],
    resolve: async (id) => { resolved.push(id); return id === LOCAL_ID ? localDir : null; },
    remove: async () => true,
    claimedDirs: () => [],
  };
  const store = openMachineRoots({ file: path.join(dir, "machine-folders.json"), files: sealedFiles(null), isTaken: async (id) => id === LOCAL_ID });
  const machines = createMachineFs({
    registry, store, systems: { find: (id) => (id === MACHINE ? { id, kind: "ssh", label: "build box" } : null) },
    hub: createPollHub({ schedule: clock.setTimeout, cancel: clock.clearTimeout, limits: { ...POLL_LIMITS, ...limits } }),
    confirmShow: async (box) => { asked.push(box); return confirm; },
    confirmEdits: async (box) => { boxes.push({ kind: "edits", ...box }); return edits; },
    confirmSensitive: async (box) => { boxes.push({ kind: "sensitive", ...box }); return sensitive; },
    confirmDelete: async (box) => { boxes.push({ kind: "delete", ...box }); return typeof remove === "function" ? remove(box) : remove; },
    confirmWritable: async (box) => { boxes.push({ kind: "writable", ...box }); return typeof writable === "function" ? writable(box) : writable; },
  });
  const sessions = createFsSessions({ roots, chooseFolder: async () => null, isFocused: () => true, isLive: () => true, machines, host, chooseSave });
  const api = createFsApi({ sessions, frameOf: () => FRAME, log: () => {} });
  const seen = [];
  const answer = async (body) => {
    const response = await api.handle(post(body));
    const reply = { status: response.status, body: await response.json() };
    seen.push(reply);
    return reply;
  };
  const cursors = new Map();
  const events = (session) => {
    const { events: list, next } = sessions.events(session, FRAME, cursors.get(session) ?? 0);
    cursors.set(session, next);
    seen.push(list);
    return list;
  };
  const hello = async (machine) => (await answer(machine ? { op: "hello", machine } : { op: "hello" })).body.session;
  return { answer, events, hello, link, registry, clock, tree, store, resolved, asked, boxes, seen };
}

async function addNotes(world, session) {
  const added = await world.answer({ op: "addRoot", session, rel: "notes" });
  return added.body.root.id;
}

module.exports = { MACHINE, LOCAL_ID, post, fakeLink, fakeRegistry, setup, addNotes };
