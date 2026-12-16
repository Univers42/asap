// ASAP's own data folder holds the sealed stores, the workspace list and the transfer journal, and
// only the folder's 700 keeps some of them from other accounts on this computer (asap #265, measured
// 2026-12-16: workspaces.json 664 on Linux, files-edition 755 on the Mac). Electron makes it 700; a
// folder loosened since is tightened back at launch, and one another account owns is reported.
const fs = require("node:fs");

/** "private", "repaired" or "not-yours" for `dir`, followed through a link; "unchecked" on Windows. */
function keepDataPrivate(dir, { platform = process.platform, uid = process.getuid?.() } = {}) {
  if (platform === "win32") return "unchecked";
  const info = fs.statSync(dir);
  if (!info.isDirectory() || info.uid !== uid) return "not-yours";
  if ((info.mode & 0o077) === 0) return "private";
  fs.chmodSync(dir, 0o700);
  return "repaired";
}

module.exports = { keepDataPrivate };
