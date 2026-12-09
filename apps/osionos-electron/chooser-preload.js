// The server chooser's only bridge: list the profiles, choose one (main re-checks the sender).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("serverChooser", {
  list: () => ipcRenderer.invoke("profile:list"),
  choose: (name, url) => ipcRenderer.invoke("profile:choose", name, url),
});
