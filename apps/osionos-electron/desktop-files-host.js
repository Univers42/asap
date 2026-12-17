"use strict";
// app://files/api/fs wired into Electron (groot ADR 0098): the folder view's caller is told by the
// frame main stamps on each request, never by anything the page sends (files-origin spike RESULT
// (a): no Origin header arrives cross-origin, and the page can set any header it likes). The picker
// is Electron's dialog, handed in, so tests drive it and the product has no way around it. So are
// the two boxes that guard a save (ADR 0099, LF32, LF37): main draws them over its own window, the
// button a stray Return or Escape presses changes nothing, and the folder's path is shown by main
// and never sent to a page. A delete is asked the same way and reaches only the Trash handed in
// (LF56, LF57). `Menu` (null: frame-drawn) pops row menus.
const path = require("node:path");
const { readFileSync } = require("node:fs");
const { pathToFileURL } = require("node:url");
const { isFilesPage } = require("./desktop-guards");
const { sealedFiles } = require("./desktop-seal");
const { askOwner } = require("./desktop-confirms");
const { transferBox } = require("./desktop-transfer-box");
const { showHidden } = require("./desktop-mounts");
const { commitBox, discardBox, gitSide } = require("./desktop-git");
const { wantsTasks, tasksSide } = require("./desktop-tasks");
const { serveBox, serveSide } = require("./desktop-live-server");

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
  // A frame whose renderer died throws on every property read ("Render frame was disposed"), not
  // only on fromId; the sweep runs in main, where a throw is a modal error box (NV0 S5).
  try {
    const frame = fromId(Number(match[1]), Number(match[2]));
    if (!frame || frame.origin !== "app://files" || !isFilesPage(frame.url) || frame.parent !== mainFrame) return null;
  } catch { return null; }
  return key;
}

// The owner's answer to a box over `win`, drawn as every other box is (askOwner); no window, no box.
const askOver = async (dialog, win, box) => (win ? askOwner(dialog, [win], box) : false);

// R260: a Finder-locked file says Locked, as Finder's Get Info does, and what unlocking it allows.
const writableBox = ({ label, name, locked = false }) => (locked ? {
  buttons: ["Cancel", "Unlock"],
  message: `“${name}” is locked. Unlock it?`,
  detail: `In “${label}”.\n\nThis turns off Locked, as unticking it in Finder's Get Info does, so you can save the file. Other programs you run can change it too.`,
} : {
  buttons: ["Cancel", "Make writable"],
  message: `Make “${name}” writable?`,
  detail: `In “${label}”.\n\nThis adds write permission for you. Other programs you run can change this file too.`,
});

// ADR 0117 HL15 HL16: on every open. U4 (asap #243, 2026-12-16): Chrome and Firefox refuse a file:// page's
// fetch, module import and XHR of its siblings. Caveat: Safari is unmeasured, so the box also says the worst case.
const browserBox = ({ name }) => ({
  buttons: ["Cancel", "Open in Browser"],
  message: `Open “${showHidden(name)}” in your browser?`,
  detail: "The page will run in your browser, outside ASAP's protection, with internet access.\n\n" +
    "Chrome and Firefox stop a page opened as a file from loading other files with fetch or modules, so parts of it may not work. Other browsers may let it read the other files in its folder.",
});

const editsBox = ({ label, path: folder }) => ({
  buttons: ["Keep read-only", "Allow edits"],
  message: `Allow edits in “${label}”?`,
  detail: `ASAP will be able to save changes to files in:\n${folder}\n\nNothing changes on disk until you save a file. Removing the folder from the Explorer turns this off.`,
});

// LF52: a new folder is asked about as a folder, never as a save of a file it does not hold yet.
// LF55: a move names both ends; `into` "" is the top of the folder. A rename names the new name.
const moveBox = ({ name, into, where, tools }) => ({
  buttons: ["Cancel", "Move"],
  message: into === "" ? `Move “${name}” to the top of ${where}?` : `Move “${name}” into “${into}” in ${where}?`,
  detail: `${tools} read the files in these folders and can run what they say.`,
});
const renameBox = ({ name, newName, where, tools }) => ({
  buttons: ["Cancel", "Rename"],
  message: `Rename “${name}” to “${newName}” in ${where}?`,
  detail: `${tools} read the files in these folders and can run what they say.`,
});
// MW17: a machine folder's box names the machine, as the page shows it, and whose tools run the file.
const sensitiveBox = ({ label, name, folder = false, into, newName, machine }) => {
  const where = machine === undefined ? `“${label}”` : `“${label}” on “${machine}”`;
  const tools = machine === undefined ? "Tools on this computer" : "Tools on that machine";
  if (newName !== undefined) return renameBox({ name, newName, where, tools });
  if (into !== undefined) return moveBox({ name, into, where, tools });
  return folder ? {
    buttons: ["Cancel", "Create folder"],
    message: `Create the folder “${name}” in ${where}?`,
    detail: `${tools} read the files in this folder and can run what they say.`,
  } : {
    buttons: ["Cancel", "Save"],
    message: `Save “${name}” in ${where}?`,
    detail: `${tools} read this file and can run what it says.`,
  };
};

// MW18, MS22: the folder and machine are named as the page shows them; no remote path leaves main.
const machineEditsBox = ({ label, machine }) => ({
  buttons: ["Cancel", "Allow edits"],
  message: `Allow edits in “${label}” on “${machine}”?`,
  detail: "ASAP will be able to change files in that folder on that machine; nothing changes until you do. Removing the folder from the Explorer turns this off.",
});

// A null machine is this computer (R265): the same boxes, said of the computer the owner sits at.
const onWhere = (machine) => (machine === null ? "on this computer" : `on “${machine}”`);
const machinePrivateBox = ({ label, machine, folders, group }) => ({
  buttons: ["Cancel", "Make private"],
  message: `Make the folders on the way to “${label}” private ${onWhere(machine)}?`,
  detail: folders.map(({ path, before, after }) => `${showHidden(path)}  ${before} → ${after}`).join("\n") +
    `\n\nOther accounts on ${machine === null ? "this computer" : "that machine"}, and anyone who uses ${group}, will no longer be able to change these folders.`,
});
const machineCannotRepairBox = ({ machine, path, repair }) => ({
  type: "info", buttons: ["OK"],
  message: `Cannot make “${showHidden(path)}” private ${onWhere(machine)}.`,
  detail: {
    admin: "This connection uses the root account.",
    root: "The filesystem root and folders owned by root cannot be changed here.",
    other: "This entry is not a folder owned by your account.",
    "still-shared": "The path would still be shared after the change.",
    server: machine === null ? "This computer did not let ASAP open that folder for this change." : "This machine does not allow opening a folder for this change.",
  }[repair],
});

// MW15, MW12: the counts are main's own walk; an entry whose name cannot be shown is never removed.
const counted = (count, one) => `${count} ${one}${count === 1 ? "" : "s"}`;
const machineDeleteBox = ({ label, machine, name, folder, files, folders, skipped }) => {
  const holds = `It holds ${counted(files, "file")} and ${counted(folders, "folder")}.`;
  const hidden = skipped > 0 ? `\n${skipped === 1 ? "1 entry" : `${skipped} entries`} cannot be shown; it stays, with the folders that hold it.` : "";
  return {
    buttons: ["Cancel", "Delete"],
    message: `Delete “${name}” from “${label}” on “${machine}”?`,
    detail: folder ? `${holds}${hidden}\n\nThis cannot be undone.` : "This cannot be undone.",
  };
};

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
// MW36/MW37: a shown folder takes edits unless its server cannot write it safely.
const showBox = ({ label, machine, readOnly = false }) => ({
  buttons: ["Cancel", "Show"],
  message: `Show “${label}” of “${machine}” in the Explorer?`,
  detail: readOnly
    ? "ASAP will be able to read files in that folder on that machine. That machine cannot change them safely, so it is shown read-only."
    : "ASAP will be able to read and change files in that folder on that machine. Make read-only from its menu.",
});

// MW36: macOS shows `message` in the picker; a chosen folder takes edits at once.
const folderPicker = Object.freeze({
  title: "Show a folder in the Explorer",
  message: "ASAP will be able to read and change files in the folder you choose. Make read-only from its menu.",
  properties: ["openDirectory"],
});

// The machines' side of the Explorer (MS18, MS19): only with the files edition's machine registry.
// The two root stores check each other so one id names one kind.
async function machineSide({ load, userDataDir, registry, systems, safeStorage, rootIds, confirms }) {
  if (!registry) return { machines: null, isTaken: () => false };
  const { openMachineRoots } = await load("machineRoots.mjs");
  const { createMachineFs } = await load("hostFsMachines.mjs");
  const store = openMachineRoots({
    file: path.join(userDataDir, "files-edition", "machine-folders.json"),
    files: sealedFiles(safeStorage),
    isTaken: async (id) => (await rootIds()).includes(id),
  });
  return { machines: createMachineFs({ registry, systems, store, ...confirms }), isTaken: (id) => store.has(id) };
}

// window() is the app's BrowserWindow or null; workspaceDirs() lists the workspace folders (LF14).
// workspaces is the files edition's registry, so a root can open as a workspace (LF40, LF45, LF46).
// registry and systems are its machines and stored systems, null when it has none; inOneBox is the
// edition's box limiter, so a machine box and a folder box never stack (MS47). trash is
// shell.trashItem; null leaves every delete answering no-trash (LF56). host is main's
// { copyText, reveal, openTerminal } (ADR 0109); null answers every host action Unsupported.
// gitFlags is wantsGit's { read, write } (ADR 0109 U3, WB36); null answers every git op Unsupported.
async function startFilesHost({ nativeDir, userDataDir, home, appPaths, asapDir, workspaceDirs, workspaces = null, registry = null, systems = null, safeStorage = null, inOneBox = null, trash = null, host = null, gitFlags = null, tasksOn = false, session, webFrameMain, dialog, window, Menu = null, log = console.error }) {
  const load = (file) => import(pathToFileURL(path.join(nativeDir, file)).href);
  const { openHostRoots } = await load("hostRoots.mjs");
  const { createFsSessions } = await load("hostFsSessions.mjs");
  const { createFsApi } = await load("hostFsApi.mjs");
  const { openJournal } = await load("transferJournal.mjs");
  // MW29: what a crash left mid-paste is cleaned before any new paste can start.
  const journal = await openJournal({ file: path.join(userDataDir, "files-edition", "transfers.journal") });
  const recovered = await journal.recover();
  if (recovered.removed || recovered.bothKept) log(`files host: transfer recovery removed ${recovered.removed} temp(s), kept both copies of ${recovered.bothKept}`);
  const live = () => { const win = window(); return win && !win.isDestroyed() ? win : null; };
  const mainFrame = () => { const win = live(); return win ? win.webContents.mainFrame : null; };
  const frameOf = (key) => filesFrameKey(key, { fromId: (p, r) => webFrameMain.fromId(p, r), mainFrame: mainFrame() });
  const chooseFolder = async () => {
    const win = live();
    if (!win) return null;
    const { canceled, filePaths } = await dialog.showOpenDialog(win, { ...folderPicker, properties: [...folderPicker.properties] });
    return canceled || filePaths.length === 0 ? null : filePaths[0];
  };
  // ADR 0113 BF45: "Download a copy" asks where in main's own dialog; the frame never names a path.
  const chooseSave = async (name) => {
    const win = live();
    if (!win) return null;
    const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath: name });
    return canceled || !filePath ? null : filePath;
  };
  let roots = null;
  const side = await machineSide({
    load, userDataDir, registry, systems, safeStorage, rootIds: () => roots.ids(),
    confirms: {
      confirmPrivate: (box) => askOver(dialog, live(), machinePrivateBox(box)),
      confirmWritable: (file) => askOver(dialog, live(), writableBox(file)),
      tellCannotRepair: (box) => askOver(dialog, live(), machineCannotRepairBox(box)),
      confirmShow: (box) => askOver(dialog, live(), showBox(box)),
      confirmEdits: (box) => askOver(dialog, live(), machineEditsBox(box)),
      confirmSensitive: (box) => askOver(dialog, live(), sensitiveBox(box)),
      confirmDelete: (box) => askOver(dialog, live(), machineDeleteBox(box)),
    },
  });
  const scm = gitFlags ? await gitSide({ load, userDataDir, home, flags: gitFlags, confirmCommit: (box) => askOver(dialog, live(), commitBox(box)),
    confirmDiscard: (box) => askOver(dialog, live(), discardBox(box)), log }) : null;
  const tasks = host && host.startTask ? await tasksSide({ load, enabled: tasksOn, dialog, live, startTask: host.startTask }) : null;
  const served = host && host.openServed ? await serveSide({ load, home, confirmServe: (box) => askOver(dialog, live(), serveBox(box)), openUrl: host.openServed }) : null;
  roots = openHostRoots({ userData: userDataDir, home, appPaths, asapDir, workspaceDirs, isTaken: side.isTaken });
  const sessions = createFsSessions({
    roots, chooseFolder, chooseSave, workspaces, machines: side.machines, inOneBox,
    confirmWorkspace: (root) => askOver(dialog, live(), workspaceBox(root)),
    confirmWritable: (file) => askOver(dialog, live(), writableBox(file)),
    confirmPrivate: (box) => askOver(dialog, live(), machinePrivateBox(box)),
    tellCannotRepair: (box) => askOver(dialog, live(), machineCannotRepairBox(box)),
    confirmEdits: (root) => askOver(dialog, live(), editsBox(root)),
    confirmSensitive: (file) => askOver(dialog, live(), sensitiveBox(file)),
    confirmDelete: (entry) => askOver(dialog, live(), deleteBox(entry)),
    confirmTransfer: (box) => askOver(dialog, live(), transferBox(box)),
    confirmBrowser: (page) => askOver(dialog, live(), browserBox(page)),
    journal,
    trash, host, git: scm && scm.git, tasks, serve: served && served.serve,
    isFocused: () => Boolean(live() && live().isFocused()),
    menu: Menu ? (await load("hostMenu.mjs")).createMenuPopup({ Menu, window: live }) : null,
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
    // R240: where a shell no Explorer item asked for starts (desktop-pty.js startDir).
    firstFolder: () => roots.first(),
    stop: () => {
      clearInterval(sweeper);
      session.webRequest.onBeforeSendHeaders(null);
      sessions.closeAll();
      if (scm) scm.stop();
      if (served) served.stopAll();
    },
  };
}

module.exports = { FRAME_HEADER, wantsLocalFolders, wantsTasks, stampFrame, filesFrameKey, askOver, writableBox, editsBox, browserBox, machineEditsBox, machinePrivateBox, machineCannotRepairBox, machineDeleteBox, sensitiveBox, workspaceBox, trashFolderBox, deleteBox, showBox, folderPicker, startFilesHost };
