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
  // A cwd ticket main sent before the page registered waits here (ADR 0109 WB14); it is opaque.
  const opens = [];
  let onOpen = null;
  ipcRenderer.on("terminal:open", (_event, message) => {
    const ticket = message && message.ticket;
    if (typeof ticket !== "string") return;
    if (onOpen) onOpen(ticket);
    else opens.push(ticket);
  });
  // Only the last theme waits for the page; the page checks every field before it paints.
  let theme = null;
  let onTheme = null;
  ipcRenderer.on("terminal:theme", (_event, value) => {
    if (onTheme) onTheme(value);
    else theme = value;
  });
  contextBridge.exposeInMainWorld("osionosTerminal", {
    create: (cols, rows, ticket) => (ticket === undefined ? ipcRenderer.invoke("pty:create", cols, rows) : ipcRenderer.invoke("pty:create", cols, rows, ticket)),
    onOpen: (cb) => {
      onOpen = cb;
      for (const ticket of opens.splice(0)) cb(ticket);
    },
    onTheme: (cb) => {
      onTheme = cb;
      if (theme !== null) cb(theme);
      theme = null;
    },
    kill: (id) => ipcRenderer.send("pty:kill", id),
    // The terminal menu's Paste: main answers "" inside the key hold or off this view.
    readClipboard: () => ipcRenderer.invoke("terminal:clipboard-read"),
    popMenu: (fields) => ipcRenderer.invoke("terminal:menu", fields),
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
