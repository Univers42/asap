"use strict";
// app://files/api/fs wired into Electron (groot ADR 0098): the folder view's caller is told by the
// frame main stamps on each request, never by anything the page sends (files-origin spike RESULT
// (a): no Origin header arrives cross-origin, and the page can set any header it likes). The picker
// is Electron's dialog, handed in, so tests drive it and the product has no way around it. So are
// the two boxes that guard a save (ADR 0099, LF32, LF37): main draws them over its own window, the
// button a stray Return or Escape presses changes nothing, and the folder's path is shown by main
// and never sent to a page. A delete is asked the same way and reaches only the Trash handed in
// (LF56, LF57).
const path = require("node:path");
const { readFileSync } = require("node:fs");
const { pathToFileURL } = require("node:url");
const { isFilesPage } = require("./desktop-guards");
const { sealedFiles } = require("./desktop-seal");
const { askOwner } = require("./desktop-confirms");

const FRAME_HEADER = "x-asap-frame";
const FILES_API = "app://files/api/fs";
const FRAME_KEY = /^(0|[1-9]\d*):(0|[1-9]\d*)$/;
// Caveat: a session idle past its 60 s is closed up to this much later; a removed frame's watches
// live as long, since nothing tells main a subframe went away except a poll's cancel().
const SWEEP_MS = 15_000;

// LF22: on in FILES unless ASAP_LOCAL_FOLDERS=0 or "localFolders": false in desktop-config.json.
function wantsLocalFolders(env, configFile) {
  if (env.ASAP_LOCAL_FOLDERS) return env.ASAP_LOCAL_FOLDERS !== "0";
  try { return JSON.parse(readFileSync(configFile, "utf8")).localFolders !== false; } catch { return true; }
}

const frameKeyOf = (frame) => `${frame.processId}:${frame.routingId}`;

// The request headers with every page-supplied copy of the frame header gone, and main's own on api/fs.
function stampFrame({ url, frame, requestHeaders }) {
  const headers = {};
  for (const [name, value] of Object.entries(requestHeaders || {})) {
    if (name.toLowerCase() !== FRAME_HEADER) headers[name] = value;
  }
  if (frame && url === FILES_API) headers[FRAME_HEADER] = frameKeyOf(frame);
  return headers;
}

// The key when it names a live frame showing the folder view directly inside the app's window, else null.
function filesFrameKey(key, { fromId, mainFrame }) {
  const match = typeof key === "string" && mainFrame ? FRAME_KEY.exec(key) : null;
  if (!match) return null;
  let frame = null;
  try { frame = fromId(Number(match[1]), Number(match[2])); } catch { return null; }
  if (!frame || frame.origin !== "app://files" || !isFilesPage(frame.url) || frame.parent !== mainFrame) return null;
  return key;
}

// The owner's answer to a box over `win`, drawn as every other box is (askOwner); no window, no box.
const askOver = async (dialog, win, box) => (win ? askOwner(dialog, [win], box) : false);

const editsBox = ({ label, path: folder }) => ({
  buttons: ["Keep read-only", "Allow edits"],
  message: `Allow edits in “${label}”?`,
  detail: `ASAP will be able to save changes to files in:\n${folder}\n\nNothing changes on disk until you save a file. Removing the folder from the Explorer turns this off.`,
});

// LF52: a new folder is asked about as a folder, never as a save of a file it does not hold yet.
// LF55: a move names both ends; `into` "" is the top of the folder.
const moveBox = ({ label, name, into }) => ({
  buttons: ["Cancel", "Move"],
  message: into === "" ? `Move “${name}” to the top of “${label}”?` : `Move “${name}” into “${into}” in “${label}”?`,
  detail: "Tools on this computer read the files in these folders and can run what they say.",
});
// LF55: a rename names the entry and its new name in the same folder (LF53), so it never reads as a move.
const renameBox = ({ label, name, newName }) => ({
  buttons: ["Cancel", "Rename"],
  message: `Rename “${name}” to “${newName}” in “${label}”?`,
  detail: "Tools on this computer read the files in these folders and can run what they say.",
});
const sensitiveBox = ({ label, name, folder = false, into, newName }) => (newName !== undefined ? renameBox({ label, name, newName }) : into !== undefined ? moveBox({ label, name, into }) : folder ? {
  buttons: ["Cancel", "Create folder"],
  message: `Create the folder “${name}” in “${label}”?`,
  detail: "Tools on this computer read the files in this folder and can run what they say.",
} : {
  buttons: ["Cancel", "Save"],
  message: `Save “${name}” in “${label}”?`,
  detail: "Tools on this computer read this file and can run what it says.",
});

// LF40: the four effects are stated before the yes, because the third and fourth change files on disk.
const workspaceBox = ({ label, path: folder }) => ({
  buttons: ["Cancel", "Open as workspace"],
  message: `Open “${label}” as a workspace?`,
  detail: `${folder}\n\n• Its .omd files become pages.\n• Edits are saved into those files.\n• The first edit adds an id and ASAP fields to the front matter.\n• Deleting a page moves its file to the Trash.`,
});

// LF44: a folder of pages beside a page goes to the Trash only on this yes.
const trashFolderBox = ({ name, count }) => ({
  buttons: ["Cancel", "Move to Trash"],
  message: `Move the folder “${name}” to the Trash?`,
  detail: `It holds ${count} ${count === 1 ? "page" : "pages"}. You can restore it from the Trash.`,
});

// LF57: a delete in a folder of this computer names the entry and, for a folder, the exact count of
// what it holds, both from main's own walk; the page sends neither.
const deleteBox = ({ label, name, folder = false, count = 0 }) => ({
  buttons: ["Cancel", "Move to Trash"],
  message: folder ? `Move the folder “${name}” in “${label}” to the Trash?` : `Move “${name}” in “${label}” to the Trash?`,
  detail: `${folder ? `It holds ${count} ${count === 1 ? "item" : "items"}. ` : ""}You can restore it from the Trash.`,
});

// MS22: the folder is named as the page shows it, never by its remote path; the machine by its label.
const showBox = ({ label, machine }) => ({
  buttons: ["Cancel", "Show"],
  message: `Show “${label}” of “${machine}” in the Explorer?`,
  detail: "ASAP will be able to read files in that folder on that machine. Nothing there can be changed.",
});

// The machines' side of the Explorer (MS18, MS19): only with the files edition's machine registry.
// The two root stores check each other so one id names one kind.
async function machineSide({ load, userDataDir, registry, systems, safeStorage, rootIds, confirmShow }) {
  if (!registry) return { machines: null, isTaken: () => false };
  const { openMachineRoots } = await load("machineRoots.mjs");
  const { createMachineFs } = await load("hostFsMachines.mjs");
  const store = openMachineRoots({
    file: path.join(userDataDir, "files-edition", "machine-folders.json"),
    files: sealedFiles(safeStorage),
    isTaken: async (id) => (await rootIds()).includes(id),
  });
  return { machines: createMachineFs({ registry, systems, store, confirmShow }), isTaken: (id) => store.has(id) };
}

// window() is the app's BrowserWindow or null; workspaceDirs() lists the workspace folders (LF14).
// workspaces is the files edition's registry, so a root can open as a workspace (LF40, LF45, LF46).
// registry and systems are its machines and stored systems, null when it has none; inOneBox is the
// edition's box limiter, so a machine box and a folder box never stack (MS47). trash is
// shell.trashItem; null leaves every delete answering no-trash (LF56).
async function startFilesHost({ nativeDir, userDataDir, home, appPaths, asapDir, workspaceDirs, workspaces = null, registry = null, systems = null, safeStorage = null, inOneBox = null, trash = null, session, webFrameMain, dialog, window, log = console.error }) {
  const load = (file) => import(pathToFileURL(path.join(nativeDir, file)).href);
  const { openHostRoots } = await load("hostRoots.mjs");
  const { createFsSessions } = await load("hostFsSessions.mjs");
  const { createFsApi } = await load("hostFsApi.mjs");
  const live = () => { const win = window(); return win && !win.isDestroyed() ? win : null; };
  const mainFrame = () => { const win = live(); return win ? win.webContents.mainFrame : null; };
  const frameOf = (key) => filesFrameKey(key, { fromId: (p, r) => webFrameMain.fromId(p, r), mainFrame: mainFrame() });
  const chooseFolder = async () => {
    const win = live();
    if (!win) return null;
    const { canceled, filePaths } = await dialog.showOpenDialog(win, { properties: ["openDirectory"] });
    return canceled || filePaths.length === 0 ? null : filePaths[0];
  };
  let roots = null;
  const side = await machineSide({
    load, userDataDir, registry, systems, safeStorage, rootIds: () => roots.ids(),
    confirmShow: (box) => askOver(dialog, live(), showBox(box)),
  });
  roots = openHostRoots({ userData: userDataDir, home, appPaths, asapDir, workspaceDirs, isTaken: side.isTaken });
  const sessions = createFsSessions({
    roots, chooseFolder, workspaces, machines: side.machines, inOneBox,
    confirmWorkspace: (root) => askOver(dialog, live(), workspaceBox(root)),
    confirmEdits: (root) => askOver(dialog, live(), editsBox(root)),
    confirmSensitive: (file) => askOver(dialog, live(), sensitiveBox(file)),
    confirmDelete: (entry) => askOver(dialog, live(), deleteBox(entry)),
    trash,
    isFocused: () => Boolean(live() && live().isFocused()),
    isLive: (key) => frameOf(key) !== null,
  });
  const api = createFsApi({ sessions, frameOf: (request) => frameOf(request.headers.get(FRAME_HEADER)), log });
  // No URL filter: the spike's measured setup; stampFrame strips the header from every request.
  session.webRequest.onBeforeSendHeaders((details, callback) => {
    callback({ requestHeaders: stampFrame(details) });
  });
  const sweeper = setInterval(() => sessions.sweep(), SWEEP_MS);
  sweeper.unref();
  return {
    handle: (request) => api.handle(request),
    stop: () => {
      clearInterval(sweeper);
      session.webRequest.onBeforeSendHeaders(null);
      sessions.closeAll();
    },
  };
}

module.exports = { FRAME_HEADER, wantsLocalFolders, stampFrame, filesFrameKey, askOver, editsBox, sensitiveBox, workspaceBox, trashFolderBox, deleteBox, showBox, startFilesHost };
