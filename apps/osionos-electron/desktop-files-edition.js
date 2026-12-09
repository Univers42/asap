"use strict";
// The files-only Local edition (groot ADR 0092): no backend process at all. The workspace
// folders are the store, the local API answers app://osionos/api/* inside this process, and
// the owner is signed in by a one-time handoff in the window URL's hash (F7). It is opt-in
// (ASAP_LOCAL_STORE=files, or "localStore":"files" baked into desktop-config.json) until
// ADR 0092's gates pass; the ADR 0091 path stays as it is (F14).
const os = require("node:os");
const path = require("node:path");
const { readFileSync } = require("node:fs");
const { pathToFileURL } = require("node:url");

function wantsFilesEdition(env, configFile) {
  if (env.ASAP_LOCAL_STORE) return env.ASAP_LOCAL_STORE === "files";
  try { return JSON.parse(readFileSync(configFile, "utf8")).localStore === "files"; } catch { return false; }
}

// trash: (absolutePath) => Promise, Electron's shell.trashItem (F4).
async function startFilesEdition({ nativeDir, userDataDir, documentsDir, trash }) {
  const load = (file) => import(pathToFileURL(path.join(nativeDir, file)).href);
  const codec = await load(path.join(".generated", "omdCodec.mjs"));
  const { openRegistry } = await load("localWorkspaces.mjs");
  const { createLocalSession } = await load("localSession.mjs");
  const { createLocalApi } = await load("localApi.mjs");
  const { guardFolders } = await load("folderLock.mjs");
  const registry = openRegistry({ configPath: path.join(userDataDir, "files-edition", "workspaces.json"), base: path.join(documentsDir, "ASAP"), codec, trash });
  const session = createLocalSession({ ownerId: registry.ownerId, ownerName: registry.ownerName, workspaces: registry.list });
  return {
    localApi: createLocalApi({ session, registry }),
    // listener({workspaceId, changed, removed}): pages changed on disk by another program (F16).
    watchPages: (listener) => registry.watch(listener),
    // Each load of the app's home gets a fresh handoff; the app clears it from the URL.
    // onElsewhere({dir, host, since}): a folder is open on another computer too (F15). Returns stop().
    guardFolders: (onElsewhere) => guardFolders({ folders: () => registry.list().map((w) => w.settings.localFolder), host: os.hostname(), pid: process.pid, onElsewhere }),
    homeUrl: () => `app://osionos/index.html#bridge_token=${session.rearm()}`,
  };
}

module.exports = { wantsFilesEdition, startFilesEdition };
