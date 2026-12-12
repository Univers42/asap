// The two native dialogs of "Attach a folder" (ruling attach-folder AF7, AF8). Both hang on the
// app's window; script in the page can open them but cannot answer them.
const NAMES_SHOWN = 12;

// dialog: Electron's. window(): the app's BrowserWindow or null.
function folderDialogs({ dialog, window }) {
  const live = () => { const win = window(); return win && !win.isDestroyed() ? win : null; };
  return {
    // WHY focus-bound: a page in a background window must not raise a system dialog.
    async chooseFolder() {
      const win = live();
      if (!win || !win.isFocused()) return null;
      const { canceled, filePaths } = await dialog.showOpenDialog(win, { title: "Attach a folder of SQLite files", buttonLabel: "Choose", properties: ["openDirectory"] });
      return canceled || filePaths.length === 0 ? null : filePaths[0];
    },
    // The picker shows a folder, not its files: this is where the owner reads their names.
    async confirmFolder({ folder, names }) {
      const win = live();
      if (!win) return false;
      const more = names.length > NAMES_SHOWN ? `\n… and ${names.length - NAMES_SHOWN} more` : "";
      const { response } = await dialog.showMessageBox(win, {
        type: "question", buttons: ["Attach", "Cancel"], defaultId: 1, cancelId: 1, title: "Attach a folder",
        message: `Attach ${names.length} SQLite ${names.length === 1 ? "database" : "databases"} from this folder?`,
        detail: `${folder}\n\n${names.slice(0, NAMES_SHOWN).join("\n")}${more}\n\nASAP will open these files and can change them when you edit their tables.`,
      });
      return response === 0;
    },
  };
}

module.exports = { folderDialogs };
