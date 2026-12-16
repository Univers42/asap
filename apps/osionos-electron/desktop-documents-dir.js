"use strict";

const path = require("node:path");

function documentsOverride(env, fs, warn = console.warn) {
  const dir = env.ASAP_DOCUMENTS_DIR;
  if (!dir) return null;
  if (!path.isAbsolute(dir)) {
    warn("ASAP_DOCUMENTS_DIR is not absolute");
    return null;
  }
  try {
    if (fs.statSync(dir).isDirectory()) return dir;
  } catch (error) {
    if (error.code !== "ENOTDIR") {
      warn(error.code === "ENOENT" ? "ASAP_DOCUMENTS_DIR does not exist" : "Cannot access ASAP_DOCUMENTS_DIR");
      return null;
    }
  }
  warn("ASAP_DOCUMENTS_DIR is not a directory");
  return null;
}

// asap #254: a first start on macOS makes its workspace in ~/ASAP, not ~/Documents: touching
// Documents raises the system's privacy prompt before the owner did anything, and main blocked on it.
// "Home" is Documents' parent, not $HOME, so a test copy started with CFFIXED_USER_HOME stays in its
// scratch home; one given ASAP_DOCUMENTS_DIR keeps its whole override. Null: use Documents/ASAP.
function firstWorkspaceDir(platform, documentsDir, override) {
  return platform === "darwin" && !override ? path.join(path.dirname(documentsDir), "ASAP") : null;
}

module.exports = { documentsOverride, firstWorkspaceDir };
