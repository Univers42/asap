"use strict";
// A files edition started the way main.js starts it, with a fake router and a keychain whose sealed
// bytes differ from the plain text, so a plaintext search of the data folder means something.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { startFilesEdition } = require("../../desktop-files-edition");
const { defer } = require("./defer.js");

const keychain = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => "gnome_libsecret",
  encryptString: (text) => Buffer.from(text, "utf8").map((byte) => byte ^ 0x5a),
  decryptString: (buf) => Buffer.from(buf).map((byte) => byte ^ 0x5a).toString("utf8"),
};

const fakeRouter = { url: () => null, key: "k".repeat(64), port: () => null, setMounts: async () => {}, probeMount: async () => ({ ok: true }), stop: async () => {} };

/** `machine` and `platform` reach startFilesEdition as is; `before(dataDir)` runs before the edition starts. */
async function bootMachines(t, machine = {}, { before = () => {}, platform = process.platform } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "asap-machines-edition-"));
  defer(t, () => fs.rmSync(root, { recursive: true, force: true }));
  const userDataDir = path.join(root, "data");
  const dataDir = path.join(userDataDir, "files-edition");
  before(dataDir);
  const edition = await startFilesEdition({ nativeDir: path.join(__dirname, "..", "..", "native"), userDataDir, documentsDir: path.join(root, "docs"), trash: async () => {}, router: fakeRouter, safeStorage: keychain, machine, platform });
  defer(t, () => edition.stop());
  await edition.openDatabases();
  const send = (method, url, headers, body) => edition.localApi(new Request(`app://osionos${url}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }));
  const token = new URL(edition.homeUrl()).hash.replace("#bridge_token=", "");
  const { session } = await (await send("POST", "/api/auth/bridge/consume", {}, { token })).json();
  const call = async (method, url, body) => {
    const response = await send(method, url, { authorization: `Bearer ${session.accessToken}` }, body);
    return { status: response.status, body: await response.json() };
  };
  return { edition, call, dataDir, userDataDir };
}

module.exports = { bootMachines };
