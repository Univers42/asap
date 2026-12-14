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

module.exports = { documentsOverride };
