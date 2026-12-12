// The SQLite files of one folder the owner picked (ruling attach-folder AF4, AF14): what
// "Attach a folder" may offer. Reads names and the first 16 bytes of each file, nothing else.
const fs = require("node:fs");
const path = require("node:path");

const MAGIC = Buffer.from("SQLite format 3\0", "latin1");
const NAME_MAX = 80;

// WHY the header and not the extension: an empty file opens in SQLite as a blank database the
// router would then write into, and a .db file is not always SQLite.
function startsAsSqlite(file) {
  let handle;
  try {
    handle = fs.openSync(file, "r");
    const head = Buffer.alloc(MAGIC.length);
    return fs.readSync(handle, head, 0, MAGIC.length, 0) === MAGIC.length && head.equals(MAGIC);
  } catch { return false; } finally {
    if (handle !== undefined) fs.closeSync(handle);
  }
}

// [{name, file}] sorted by name: regular files directly in dir (a link is never followed, a
// subfolder never entered) that start as SQLite. name is the file name cut to 80 characters.
function sqliteFilesIn(dir) {
  const real = fs.realpathSync(dir);
  return fs.readdirSync(real, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => ({ name: entry.name.slice(0, NAME_MAX), file: path.join(real, entry.name) }))
    .filter(({ file }) => fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() && startsAsSqlite(file))
    .sort((a, b) => a.name.localeCompare(b.name));
}

module.exports = { sqliteFilesIn };
