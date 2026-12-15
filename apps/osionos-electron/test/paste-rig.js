"use strict";
// Two "This computer" roots and one window's sessions, shared by the W3 paste suites (machines-writes
// MW21-MW32). `journal` records every phase and runs `rig.onPhase` so a test can act mid-transfer.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { fakeRoots } = require("./fake-roots");

const modulePath = path.join(__dirname, "..", "native", "hostFsSessions.mjs");
const ID_A = "a".repeat(16);
const ID_B = "c".repeat(16);

async function pasteRig(made) {
  const { createFsSessions, SESSION_LIMITS } = await import(pathToFileURL(modulePath).href);
  const mk = (prefix) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    made.push(dir);
    return dir;
  };
  const rig = {
    a: mk("paste-a-"), b: mk("paste-b-"), bin: mk("paste-bin-"),
    boxes: [], phases: [], trashed: [], clock: 1_000_000, mono: 0,
    answer: () => true, onPhase: async () => {}, freeBytes: async () => 1024 ** 4,
  };
  rig.roots = fakeRoots({ [ID_A]: rig.a, [ID_B]: rig.b });
  rig.roots.edits.add(ID_A);
  rig.roots.edits.add(ID_B);
  rig.journal = {
    record: async (entry) => { rig.phases.push(entry); await rig.onPhase(entry); },
  };
  rig.open = (extra = {}) => createFsSessions({
    roots: rig.roots, chooseFolder: async () => null, isFocused: () => true, isLive: () => true,
    confirmSensitive: async () => true,
    confirmTransfer: async (box) => { rig.boxes.push(box); return rig.answer(box); },
    trash: async (abs) => { rig.trashed.push(abs); await fs.promises.rename(abs, path.join(rig.bin, `${rig.trashed.length}-${path.basename(abs)}`)); },
    journal: rig.journal, freeBytes: (dir) => rig.freeBytes(dir),
    now: () => rig.clock, monotonic: () => rig.mono,
    limits: { ...SESSION_LIMITS, picks: 1000 },
    ...extra,
  });
  rig.window = (extra) => {
    const sessions = rig.open(extra);
    const id = sessions.hello("1:1");
    return { sessions, id, call: (request) => sessions.call(id, "1:1", request) };
  };
  rig.at = (root, rel) => path.join(root === ID_A ? rig.a : rig.b, rel);
  rig.write = (root, rel, text = rel) => {
    const file = rig.at(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  rig.read = (root, rel) => fs.readFileSync(rig.at(root, rel), "utf8");
  rig.has = (root, rel) => fs.lstatSync(rig.at(root, rel), { throwIfNoEntry: false }) !== undefined;
  rig.names = (root, rel = "") => fs.readdirSync(rig.at(root, rel)).sort();
  return rig;
}

module.exports = { pasteRig, ID_A, ID_B };
