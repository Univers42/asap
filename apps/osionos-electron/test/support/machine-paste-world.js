"use strict";
// One window with two "This computer" roots (paste-rig) and one machine folder served by OpenSSH's
// real sftp-server: what the cross-root paste suites drive (groot ruling machines-writes MW21-MW32).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { sealedFiles } = require("../../desktop-seal.js");
const { startProxied } = require("./fake-sftp-server.js");
const { trustedAbove } = require("./trusted-above.js");
const { MACHINE, fakeRegistry } = require("./machine-fs-world.js");
const { pasteRig, ID_A, ID_B } = require("../paste-rig.js");

const load = (name) => import(pathToFileURL(path.join(__dirname, "..", "..", "native", name)).href);

// `readOnly` stores the machine folder read-only (MW35); `deletes` answers the machine's own boxes.
async function machinePasteWorld(t, made, { readOnly = false, onRequest } = {}) {
  const { createSftpClient } = await load("sftpClient.mjs");
  const { createMachineFs } = await load("hostFsMachines.mjs");
  const { openMachineRoots } = await load("machineRoots.mjs");
  const rig = await pasteRig(made);
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asap-machine-paste-")));
  made.push(base);
  const served = startProxied(createSftpClient, { cwd: base, onRequest });
  t.after(() => served.stop());
  await served.client.ready;
  const notes = path.join(base, "notes");
  fs.mkdirSync(notes);
  fs.chmodSync(notes, 0o755);
  const client = trustedAbove(served.client, base);
  const link = { runs: 0, status: "ready" };
  link.state = () => ({ state: link.status, route: null });
  link.run = async (task) => { link.runs += 1; return task(client); };
  const store = openMachineRoots({
    file: path.join(base, "machine-folders.json"), files: sealedFiles(null),
    isTaken: async (id) => id === ID_A || id === ID_B,
  });
  const machines = createMachineFs({
    registry: fakeRegistry(new Map([[MACHINE, link]])), store,
    systems: { find: (id) => (id === MACHINE ? { id, kind: "ssh", label: "build box" } : null) },
    confirmShow: async () => true, confirmEdits: async () => true,
    confirmSensitive: async () => true, confirmDelete: async () => true,
  });
  const { id: machineRoot } = await store.add({ machine: MACHINE, path: notes, label: "~/notes", readOnly });
  const win = rig.window({ machines });
  // MW71: each frame names only its own scope's roots, so a machine-root op goes through the
  // machine's frame; the clip itself stays in main and crosses frames.
  const far = win.sessions.hello("1:2", MACHINE);
  const answers = [];
  const call = async (request) => {
    const answer = request.root === machineRoot ? await win.sessions.call(far, "1:2", request) : await win.call(request);
    answers.push(answer);
    return answer;
  };
  const onMachine = (rel) => path.join(notes, rel);
  const ours = (dir) => fs.readdirSync(dir).filter((name) => name.startsWith(".osionos-"));
  // MS23: nothing the window saw carries the remote folder, the user or the host.
  const assertNoLeak = () => {
    const text = JSON.stringify([answers, rig.boxes]);
    assert.equal(text.includes(base), false);
    assert.equal(text.includes(os.userInfo().username), false);
    assert.equal(text.includes(os.hostname()), false);
  };
  return { rig, call, machineRoot, notes, base, link, onMachine, ours, assertNoLeak, requests: served.requests };
}

module.exports = { machinePasteWorld, MACHINE, ID_A, ID_B };
