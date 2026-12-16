// Main's half of the files frame's host actions (ADR 0109): the frame names a root and a rel,
// hostFsActions resolves them, and only the resolved realpath reaches these deps. openTerminal mints
// a one-use cwd ticket for the terminal view's own webContents, so the page never carries a path.
// preview is the web tab's token mint (ADR 0112 LP8) and previewBuffer its reservation for a machine
// file (ADR 0113 BF13-cap3); previewSource mints a token that reads a machine page's assets on demand (BF31),
// and previewSaved tells the live previews about a save the app landed on a machine (asap #242);
// without them the files op answers no-web-tab. openInBrowser gets a realpath hostFsActions checked
// twice around the owner's yes (ADR 0117 HL14) and hands the browser its file URL, nothing else.
// openServed opens only a live server's own address (ADR 0122), which hostFsServe takes from its list.
const { pathToFileURL } = require("node:url");

const SERVED_URL = /^http:\/\/127\.0\.0\.1:\d{1,5}\/p[a-z2-7]{26}\/$/;

// startTask (WB40 WB43) opens a new tab whose ticket carries the confirmed line: "full" when the
// view already holds maxPerWindow shells, "refused" when there is no view or it would not open.
// afterBox: the owner just answered the Run box, whose focus comes back late under load (#249).
function hostActionsFor({ clipboard, shell, terminalView, tickets, windowId, preview, previewBuffer, previewSource, previewSaved, hasRoom = () => true }) {
  return {
    copyText: (text) => clipboard.writeText(text),
    reveal: (real) => shell.showItemInFolder(real),
    openInBrowser: (real) => shell.openExternal(pathToFileURL(real).href),
    openServed: (url) => (SERVED_URL.test(url) ? shell.openExternal(url) : Promise.reject(new Error("not a live server address"))),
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
    previewSaved: typeof previewSaved === "function" ? previewSaved : null,
  };
}

module.exports = { hostActionsFor };
