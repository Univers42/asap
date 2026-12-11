// The files edition's terminal view over the panel (groot F14 ruling T2, ADR 0097): this preload
// runs only in that view, on app://terminal, and hands its page the shell API the app's page never
// gets. The main process re-checks every call against the view's webContents (T4).
const { contextBridge, ipcRenderer } = require("electron");

if (location.origin === "app://terminal" && process.isMainFrame) {
  const exits = new Map();
  ipcRenderer.on("pty:exit", (_event, id, exitCode) => {
    for (const cb of exits.get(id) || []) cb(exitCode);
  });
  // contextBridge cannot carry a MessagePort: each pty's port is reposted to this window, and the
  // page routes only ports whose source is itself (ptyPortRouter.ts).
  ipcRenderer.on("pty:port", (event, message) => {
    const id = message && message.id;
    if (typeof id !== "string" || event.ports.length !== 1) {
      for (const port of event.ports) port.close();
      return;
    }
    window.postMessage({ type: "osionos-pty-port", id }, location.origin, [event.ports[0]]);
  });
  contextBridge.exposeInMainWorld("osionosTerminal", {
    create: (cols, rows) => ipcRenderer.invoke("pty:create", cols, rows),
    kill: (id) => ipcRenderer.send("pty:kill", id),
    onExit: (id, cb) => {
      const set = exits.get(id) || new Set();
      set.add(cb);
      exits.set(id, set);
      return () => {
        set.delete(cb);
        if (set.size === 0) exits.delete(id);
      };
    },
  });
}
