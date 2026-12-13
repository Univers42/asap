"use strict";
// One hash of a folder as an owner would see it change: every file and folder under it, dot names
// included, each file's bytes (a link's target, never what it points at) and, when asked, its mtime.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function treeHash(dir, { mtimes = false } = {}) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const abs = path.join(d, e.name);
      const rel = path.relative(dir, abs);
      if (e.isDirectory()) { out.push(`${rel}/`); walk(abs); continue; }
      const st = fs.lstatSync(abs);
      out.push(`${rel}:${e.isSymbolicLink() ? fs.readlinkSync(abs) : fs.readFileSync(abs, "utf8")}${mtimes ? `@${st.mtimeMs}` : ""}`);
    }
  };
  walk(dir);
  return crypto.createHash("sha256").update(out.join("\n")).digest("hex");
}

module.exports = { treeHash };
