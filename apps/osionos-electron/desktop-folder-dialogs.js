// The native dialogs of "Attach a folder" (ruling attach-folder AF7, AF8) and of the launch offer
// (rulings own-folder-offer, local-engine-offer). All hang on the app's window; script in the page
// can open them but cannot answer them.
const NAMES_SHOWN = 12;

// dialog: Electron's. window(): the app's BrowserWindow or null. inOneBox: the app's box limiter
// (hostFsBoxes.mjs), or none where no machine or files box exists to stack on.
function folderDialogs({ dialog, window, inOneBox = null }) {
  const live = () => { const win = window(); return win && !win.isDestroyed() ? win : null; };
  // MS55: a launch offer or a folder confirm never stacks on a machine or files box. A refused box
  // is dropped as "Not now" / Cancel, and a launch offer comes back at the next launch.
  // Caveat: the limiter's rate cap counts these boxes too, so a fourth box within 10 s of the first
  // (an owner answering a long launch fast) is dropped the same way, and each of them leaves one
  // fewer machine box for those 10 s.
  const oneBox = async (show) => {
    if (!inOneBox) return show();
    const { refused, answer } = await inOneBox(show);
    return refused ? null : answer;
  };
  // WHY wait and not give up: closing the previous box does not always hand focus straight
  // back (seen with no window manager, 2026-12-12), and the next offer would go unshown.
  const focused = async () => {
    const win = live();
    if (win && !win.isFocused()) await new Promise((resolve) => { win.once("focus", resolve); });
    return live();
  };
  const offer = async (box) => {
    const win = await focused();
    if (!win) return "later";
    const shown = await oneBox(() => dialog.showMessageBox(win, { type: "question", buttons: ["Attach", "Not now", "Don't ask again"], defaultId: 1, cancelId: 1, ...box }));
    return ["attach", "later", "never"][shown?.response] ?? "later";
  };
  const listed = (names) => `${names.slice(0, NAMES_SHOWN).join("\n")}${names.length > NAMES_SHOWN ? `\n… and ${names.length - NAMES_SHOWN} more` : ""}`;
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
      const shown = await oneBox(() => dialog.showMessageBox(win, {
        type: "question", buttons: ["Attach", "Cancel"], defaultId: 1, cancelId: 1, title: "Attach a folder",
        message: `Attach ${names.length} SQLite ${names.length === 1 ? "database" : "databases"} from this folder?`,
        detail: `${folder}\n\n${listed(names)}\n\nASAP will open these files and can change them when you edit their tables.`,
      }));
      return shown?.response === 0;
    },
    // The launch offer (ruling own-folder-offer OF5): Escape and Enter both mean "Not now", so a
    // reflex key press never attaches and never silences the offer for good.
    offerFolder: ({ folder, names }) => offer({
      title: "Databases found",
      message: `ASAP found ${names.length} SQLite ${names.length === 1 ? "database" : "databases"} in its databases folder. Attach ${names.length === 1 ? "it" : "them"}?`,
      detail: `${folder}\n\n${listed(names)}\n\nASAP will open these files and can change them when you edit their tables.`,
    }),
    // The engine offer (ruling local-engine-offer LE5): the same three answers and the same
    // reflex-safe default. The wording claims an answering port, never the engine itself.
    // note: why engine-logins.txt went unused (LE22), never its content.
    offerEngine: ({ name, port, note }) => offer({
      title: "Database engine found",
      message: `A program is answering on port ${port} of this computer, the usual port of ${name}. Attach it?`,
      detail: `ASAP will open "Attach a database" with the engine, host and port filled in. You type the database, user and password there; nothing is attached before you press "Test and attach".${note ? `\n\n${note}` : ""}`,
    }),
    // The login offer (LE22): what will be attached, with which user, and where the password goes.
    offerLogin: ({ name, port, file, user, names, skipped, inKeychain }) => offer({
      title: "Database engine found",
      message: `A program is answering on port ${port}, the usual port of ${name}. Attach ${names.length} ${names.length === 1 ? "database" : "databases"} with the login in engine-logins.txt?`,
      detail: [
        file, `User: ${user}`, listed(names),
        ...(skipped.length ? [`Skipped, not a name ASAP can attach: ${skipped.join(", ")}`] : []),
        `ASAP keeps the password ${inKeychain ? "in the system keychain" : "in a file only your account can read"}.`,
        `If you did not install ${name}, choose Not now: the password would be sent to whatever program holds this port.`,
      ].join("\n\n"),
    }),
    // One box for every attach the login offer made (LE26), shown even when all failed.
    async showLoginResult({ message, detail }) {
      const win = await focused();
      if (win) await dialog.showMessageBox(win, { type: "info", buttons: ["OK"], title: "Database engine found", message, detail });
    },
  };
}

module.exports = { folderDialogs };
