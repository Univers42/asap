"use strict";
// A files session over one machine folder served by OpenSSH's real sftp-server (groot ruling
// machines-writes): the world the machine edit tests share, and the MS23 leak check they all end on.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { startProxied } = require("./fake-sftp-server.js");
const { trustedAbove } = require("./trusted-above.js");
const { MACHINE, setup } = require("./machine-fs-world.js");

const load = (name) => import(pathToFileURL(path.join(__dirname, "..", "..", "native", name)).href);
const CREATE = { expect: null, create: true, overwrite: false };

// A ready link over a real sftp-server rooted at a fresh temp folder; `notes` is the shown folder.
async function world(t, { onRequest, edits = true, sensitive = true, remove = true } = {}) {
  const { createSftpClient } = await load("sftpClient.mjs");
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asap-machine-edits-")));
  const served = startProxied(createSftpClient, { cwd: base, onRequest });
  t.after(() => { served.stop(); fs.rmSync(base, { recursive: true, force: true }); });
  await served.client.ready;
  const notes = path.join(base, "notes");
  fs.mkdirSync(notes);
  fs.chmodSync(notes, 0o755);
  const client = trustedAbove(served.client, base);
  const link = { runs: 0, status: "ready", before: null };
  link.state = () => ({ state: link.status, route: null });
  link.run = async (task) => { link.runs += 1; await link.before?.(); return task(client); };
  const at = await setup(t, { link, edits, sensitive, remove });
  const { id: root } = await at.store.add({ machine: MACHINE, path: notes, label: "~/notes" });
  const session = await at.hello(MACHINE);
  const ask = async (body) => (await at.answer({ session, root, ...body })).body;
  const grants = async () => (await at.answer({ session, op: "roots" })).body.roots.map((shown) => shown.allowEdits);
  const save = (rel, text, options = CREATE) => ask({ op: "write", rel, data: Buffer.from(text).toString("base64"), offset: 0, total: Buffer.byteLength(text), ...options });
  return { ...at, base, notes, root, session, ask, grants, save, link, requests: served.requests };
}

// MS23: nothing a session saw — answers, events, boxes — carries the remote folder, the user or the host.
function assertNoLeak(at) {
  at.events(at.session);
  const text = JSON.stringify([at.seen, at.boxes]);
  assert.equal(text.includes(at.base), false);
  assert.equal(text.includes(os.userInfo().username), false);
  assert.equal(text.includes(os.hostname()), false);
}

module.exports = { CREATE, world, assertNoLeak };
