// The opens-as box's only bridge: read the program and its choice, answer (main re-checks the sender).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("opensAsBox", {
  state: () => ipcRenderer.invoke("opensAsBox:state"),
  answer: (answer) => ipcRenderer.invoke("opensAsBox:answer", answer),
});
