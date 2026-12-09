// The databases window's only bridge: list, attach, detach (main re-checks the sender).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("attachedDatabases", {
  list: () => ipcRenderer.invoke("mounts:list"),
  attach: (input) => ipcRenderer.invoke("mounts:attach", input),
  detach: (id) => ipcRenderer.invoke("mounts:detach", id),
});
