// The launch offer (ruling own-folder-offer OF1–OF12): databases the owner dropped in
// "<Documents>/ASAP Databases" are offered once the window has focus, one native box per folder.
// The path is built here from Electron's documents dir; the app's page cannot start, steer or
// answer the offer. Nothing is created and nothing is attached without the owner's "Attach".
const fs = require("node:fs");
const path = require("node:path");
const { folderDialogs } = require("./desktop-folder-dialogs");

const FOLDER_NAME = "ASAP Databases";
const OFFERS_MAX = 4;

const isPlainDir = (dir) => {
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  return Boolean(stat) && stat.isDirectory() && !stat.isSymbolicLink();
};

// The folder itself, then its direct subfolders by name. A link is never followed (OF3).
function ownFolders(documentsDir) {
  const top = path.join(documentsDir, FOLDER_NAME);
  if (!isPlainDir(top)) return [];
  const inside = fs.readdirSync(top).sort((a, b) => a.localeCompare(b)).map((name) => path.join(top, name)).filter(isPlainDir);
  return [top, ...inside];
}

// The folders the owner answered "Don't ask again" for. An unreadable file means none (OF6):
// the worst a damaged or edited list does is one more offer.
function readDeclined(file) {
  try {
    const list = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(list) ? list.filter((entry) => typeof entry === "string") : [];
  } catch { return []; }
}

function saveDeclined(file, list) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(list), { mode: 0o600 });
}

// databases: the attached-databases store. ask({folder, names}) => "attach" | "later" | "never".
// Answers the folders a box was shown for, with each answer.
async function offerOwnFolders({ documentsDir, declinedFile, databases, ask, log = console.error }) {
  const shown = [];
  for (const dir of ownFolders(documentsDir)) {
    if (shown.length >= OFFERS_MAX) break;
    const real = fs.realpathSync(dir);
    if (readDeclined(declinedFile).includes(real)) continue;
    let result;
    try { result = await databases.offerFolder(dir, ask); } catch (e) { log("[files] databases folder offer:", e.message); continue; }
    if (result.answer === "nothing") continue;
    if (result.answer === "over") { log(`[files] ${real} holds ${result.count} new databases, more than ASAP can still attach; not offered.`); continue; }
    if (result.answer === "never") saveDeclined(declinedFile, [...readDeclined(declinedFile), real]);
    shown.push({ folder: real, answer: result.answer });
  }
  return shown;
}

// Runs the offer at the window's first focus (OF1): a window in the background raises no box.
// afterFolders(shown): what follows the folder boxes in the same launch (the engine offer).
// inOneBox: the app's box limiter (MS55), or none.
function offerWhenFocused({ win, dialog, documentsDir, userDataDir, databases, inOneBox = null, afterFolders = async () => {} }) {
  const { offerFolder } = folderDialogs({ dialog, window: () => win, inOneBox });
  const run = () => offerOwnFolders({ documentsDir, declinedFile: path.join(userDataDir, "files-edition", "declined-folders.json"), databases, ask: offerFolder })
    .then(afterFolders)
    .catch((e) => console.error("[files] databases folder offer:", e.message));
  if (win.isFocused()) run(); else win.once("focus", run);
}

module.exports = { FOLDER_NAME, OFFERS_MAX, readDeclined, saveDeclined, ownFolders, offerOwnFolders, offerWhenFocused };
