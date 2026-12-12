// The native dialogs of "Attach a folder" (ruling attach-folder AF7, AF8) and of the launch offer
// (ruling own-folder-offer). All hang on the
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
    // The launch offer (ruling own-folder-offer OF5): Escape and Enter both mean "Not now", so a
    // reflex key press never attaches and never silences the offer for good.
    async offerFolder({ folder, names }) {
      const win = live();
      if (!win) return "later";
      // WHY wait and not give up: closing the previous box does not always hand focus straight
      // back (seen with no window manager, 2026-12-12), and the next folder would go unoffered.
      if (!win.isFocused()) await new Promise((resolve) => { win.once("focus", resolve); });
      if (win.isDestroyed()) return "later";
      const more = names.length > NAMES_SHOWN ? `\n… and ${names.length - NAMES_SHOWN} more` : "";
      const { response } = await dialog.showMessageBox(win, {
        type: "question", buttons: ["Attach", "Not now", "Don't ask again"], defaultId: 1, cancelId: 1, title: "Databases found",
        message: `ASAP found ${names.length} SQLite ${names.length === 1 ? "database" : "databases"} in its databases folder. Attach ${names.length === 1 ? "it" : "them"}?`,
        detail: `${folder}\n\n${names.slice(0, NAMES_SHOWN).join("\n")}${more}\n\nASAP will open these files and can change them when you edit their tables.`,
      });
      return ["attach", "later", "never"][response] ?? "later";
    },
    // The engine offer (ruling local-engine-offer LE5): the same three answers and the same
    // reflex-safe default. The wording claims an answering port, never the engine itself.
    async offerEngine({ name, port }) {
      const win = live();
      if (!win) return "later";
      if (!win.isFocused()) await new Promise((resolve) => { win.once("focus", resolve); });
      if (win.isDestroyed()) return "later";
      const { response } = await dialog.showMessageBox(win, {
        type: "question", buttons: ["Attach", "Not now", "Don't ask again"], defaultId: 1, cancelId: 1, title: "Database engine found",
        message: `A program is answering on port ${port} of this computer, the usual port of ${name}. Attach it?`,
        detail: "ASAP will open \"Attach a database\" with the engine, host and port filled in. You type the database, user and password there; nothing is attached before you press \"Test and attach\".",
      });
      return ["attach", "later", "never"][response] ?? "later";
    },
  };
}

module.exports = { folderDialogs };
