"use strict";
// The one preload call the widget smoke needs, as preload.js exposes it.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("osionosDesktop", { willOpen: (url) => ipcRenderer.sendSync("win:will-open", url) === true });
