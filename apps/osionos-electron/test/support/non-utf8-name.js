"use strict";
// A file whose name is not UTF-8, for the tests that check such names are skipped. APFS refuses
// the name itself (EILSEQ), so on macOS the case cannot exist and the fixture is left out.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/** Writes `dir/<bytes>`; false when the filesystem refuses a name that is not UTF-8. */
function writeNonUtf8Name(dir, bytes) {
  try {
    fs.writeFileSync(Buffer.concat([Buffer.from(`${dir}/`), Buffer.from(bytes)]), "not UTF-8");
    return true;
  } catch (error) {
    if (error.code === "EILSEQ") return false;
    throw error;
  }
}

/** A skip reason when the temp filesystem refuses such names, else false. */
function nonUtf8SkipReason() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asap-non-utf8-"));
  try {
    return writeNonUtf8Name(dir, [0xff, 0xfe]) ? false : "the temp filesystem refuses names that are not UTF-8 (APFS: EILSEQ)";
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { writeNonUtf8Name, nonUtf8SkipReason };
