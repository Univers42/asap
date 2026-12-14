// Main's half of the files frame's host actions (ADR 0109): the frame names a root and a rel,
// hostFsActions resolves them, and only the resolved realpath reaches these deps. openTerminal mints
// a one-use cwd ticket for the terminal view's own webContents, so the page never carries a path.
// preview is the web tab's token mint (ADR 0112 LP8); without one the files op answers no-web-tab.

function hostActionsFor({ clipboard, shell, terminalView, tickets, windowId, preview }) {
  return {
    copyText: (text) => clipboard.writeText(text),
    reveal: (real) => shell.showItemInFolder(real),
    openTerminal: async (dir) => {
      if (!terminalView || !tickets) return false;
      return terminalView.open((viewId) => tickets.mint({ windowId: windowId(), viewId, cwdReal: dir }));
    },
    preview: typeof preview === "function" ? preview : null,
  };
}

module.exports = { hostActionsFor };
