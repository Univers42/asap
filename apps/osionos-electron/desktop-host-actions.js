// Main's half of the files frame's host actions (ADR 0109): the frame names a root and a rel,
// hostFsActions resolves them, and only the resolved realpath reaches these deps. openTerminal mints
// a one-use cwd ticket for the terminal view's own webContents, so the page never carries a path.
// preview is the web tab's token mint (ADR 0112 LP8) and previewBuffer its reservation for a machine
// file (ADR 0113 BF13-cap3); previewSource mints a token that reads a machine page's assets on demand (BF31);
// without them the files op answers no-web-tab.

function hostActionsFor({ clipboard, shell, terminalView, tickets, windowId, preview, previewBuffer, previewSource }) {
  return {
    copyText: (text) => clipboard.writeText(text),
    reveal: (real) => shell.showItemInFolder(real),
    openTerminal: async (dir) => {
      if (!terminalView || !tickets) return false;
      return terminalView.open((viewId) => tickets.mint({ windowId: windowId(), viewId, cwdReal: dir }));
    },
    preview: typeof preview === "function" ? preview : null,
    previewBuffer: typeof previewBuffer === "function" ? previewBuffer : null,
    previewSource: typeof previewSource === "function" ? previewSource : null,
  };
}

module.exports = { hostActionsFor };
