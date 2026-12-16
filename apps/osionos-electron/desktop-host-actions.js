// Main's half of the files frame's host actions (ADR 0109): the frame names a root and a rel,
// hostFsActions resolves them, and only the resolved realpath reaches these deps. openTerminal mints
// a one-use cwd ticket for the terminal view's own webContents, so the page never carries a path.
// preview is the web tab's token mint (ADR 0112 LP8) and previewBuffer its reservation for a machine
// file (ADR 0113 BF13-cap3); previewSource mints a token that reads a machine page's assets on demand (BF31);
// without them the files op answers no-web-tab.
const path = require("node:path");

// startTask (WB40 WB43) opens a new tab whose ticket carries the confirmed line: "full" when the
// view already holds maxPerWindow shells, "refused" when there is no view or it would not open.
// afterBox: the owner just answered the Run box, whose focus comes back late under load (#249).
// asap #238: with no session bus, Electron's Linux fallback for showItemInFolder opens the folder
// above the containing one. Measured on 0.6.86 (Electron 44.8), xdg-open faked: Open Containing
// Folder on granted/top.txt ran xdg-open in granted's parent. With no bus, the containing folder is
// opened directly, without the item selected.
// Caveat: a session bus with no FileManager1 service on it still takes Electron's fallback and opens
// one level too high; the desktops that ship a file manager (GNOME, KDE, Xfce, Cinnamon, MATE) provide one.
function revealItem(shell, real, { platform, env, log }) {
  if (platform !== "linux" || env.DBUS_SESSION_BUS_ADDRESS) return shell.showItemInFolder(real);
  shell.openPath(path.dirname(real)).then((error) => { if (error) log(`[files] open containing folder: ${error}`); });
}

function hostActionsFor({ clipboard, shell, terminalView, tickets, windowId, preview, previewBuffer, previewSource, hasRoom = () => true, platform = process.platform, env = process.env, log = console.warn }) {
  return {
    copyText: (text) => clipboard.writeText(text),
    reveal: (real) => revealItem(shell, real, { platform, env, log }),
    openTerminal: async (dir) => {
      if (!terminalView || !tickets) return false;
      return terminalView.open((viewId) => tickets.mint({ windowId: windowId(), viewId, cwdReal: dir }));
    },
    startTask: async (dir, line, afterBox = false) => {
      if (!terminalView || !tickets) return "refused";
      if (afterBox && terminalView.focusBack) await terminalView.focusBack();
      if (!hasRoom(terminalView.contents ? terminalView.contents() : null)) return "full";
      const opened = await terminalView.open((viewId) => tickets.mint({ windowId: windowId(), viewId, cwdReal: dir, input: line }));
      return opened ? "opened" : "refused";
    },
    preview: typeof preview === "function" ? preview : null,
    previewBuffer: typeof previewBuffer === "function" ? previewBuffer : null,
    previewSource: typeof previewSource === "function" ? previewSource : null,
  };
}

module.exports = { hostActionsFor };
