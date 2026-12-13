// The SQLite files of one folder the owner picked (ruling attach-folder AF4, AF14): what
// "Attach a folder" may offer. Reads names and the first 16 bytes of each file, nothing else.
const fs = require("node:fs");
const path = require("node:path");

const MAGIC = Buffer.from("SQLite format 3\0", "latin1");
const NAME_MAX = 80;
const RESIDENT_MAX = 4096;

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

// Caveat: "bytes but no blocks" is how an evicted iCloud or OneDrive online-only file looks,
// and reading one would stall the main process on its download (own-folder-offer OF9). A fully
// sparse local file looks the same and is skipped too. On Windows, NTFS keeps files under 4096
// bytes inside the MFT record with zero allocation, so files below that are never skipped and
// an online-only placeholder that small is read (downloading at most 4 KiB). Not measured on a
// real OneDrive folder: the placeholder's zero allocation size is from Microsoft's documentation.
function isLocalFile(stat, platform = process.platform) {
  if (!stat?.isFile()) return false;
  if (platform === "win32") return !(stat.size >= RESIDENT_MAX && stat.blocks === 0);
  return !(stat.size > 0 && stat.blocks === 0);
}

// [{name, file}] sorted by name: regular files directly in dir (a link is never followed, a
// subfolder never entered) that start as SQLite. name is the file name cut to 80 characters.
function sqliteFilesIn(dir, platform = process.platform) {
  const real = fs.realpathSync(dir);
  return fs.readdirSync(real, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => ({ name: entry.name.slice(0, NAME_MAX), file: path.join(real, entry.name) }))
    .filter(({ file }) => isLocalFile(fs.lstatSync(file, { throwIfNoEntry: false }), platform) && startsAsSqlite(file))
    .sort((a, b) => a.name.localeCompare(b.name));
}

module.exports = { sqliteFilesIn, isLocalFile };
