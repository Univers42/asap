"use strict";
// A shortcut dropped on a list of apps (Apps OS S3, ruling apps-os AO41). The page sends the
// dropped file's path; main reads it under droppedShortcut.mjs's guards and answers with an
// address and a name, or a refusal. Nothing at that path is opened as a program.

const path = require("node:path");
const { pathToFileURL } = require("node:url");

const REFUSED = Object.freeze({ ok: false, reason: "unsupported" });

// allowed(event): the C12 check that a call comes from the app's top frame. parse(name, bytes):
// the app's own reader of a shortcut's bytes (droppedApp.ts through the codec).
function registerAppDrop({ ipcMain, allowed, nativeDir, parse }) {
  const reader = () => import(pathToFileURL(path.join(nativeDir, "droppedShortcut.mjs")).href);
  ipcMain.handle("apps:read-shortcut", async (event, dropped) => {
    if (!allowed(event)) return REFUSED;
    const { readDroppedShortcut } = await reader();
    return readDroppedShortcut(dropped, { parse });
  });
}

module.exports = { registerAppDrop };
