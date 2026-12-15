// The Source Control panel's reading of git's machine output (ruling WB29): porcelain v2 status and
// the fixed log format, both NUL-separated.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "native", "gitParse.mjs")).href);
const HASH = "a".repeat(40);

describe("git output parsing (WB29)", () => {
  it("the log format asks for no signature (no %G)", async () => {
    const { LOG_FORMAT } = await load();
    assert.ok(!/%G/.test(LOG_FORMAT));
  });

  it("reads the branch, ahead/behind and every entry kind, names with spaces and newlines kept", async () => {
    const { parseStatus } = await load();
    const text = [
      "# branch.oid " + HASH, "# branch.head main", "# branch.upstream origin/main", "# branch.ab +2 -1",
      `1 .M N... 100644 100644 100644 ${HASH} ${HASH} a b.txt`,
      `1 A. N... 000000 100644 100644 ${HASH} ${HASH} new\nline.md`,
      `2 R. N... 100644 100644 100644 ${HASH} ${HASH} R100 to.md`, "from.md",
      `u UU N... 100644 100644 100644 100644 ${HASH} ${HASH} ${HASH} clash.md`,
      "? untracked one.txt", "",
    ].join("\0");
    assert.deepEqual(parseStatus(text), {
      branch: "main", detached: false, initial: false, upstream: "origin/main", ahead: 2, behind: 1,
      files: [
        { rel: "a b.txt", x: ".", y: "M" },
        { rel: "new\nline.md", x: "A", y: "." },
        { rel: "to.md", x: "R", y: ".", from: "from.md" },
        { rel: "clash.md", x: "U", y: "U", conflict: true },
        { rel: "untracked one.txt", x: "?", y: "?" },
      ],
    });
  });

  it("reads a detached head and a repo with no commit yet", async () => {
    const { parseStatus } = await load();
    assert.equal(parseStatus("# branch.oid " + HASH + "\0# branch.head (detached)\0").detached, true);
    const fresh = parseStatus("# branch.oid (initial)\0# branch.head main\0");
    assert.deepEqual([fresh.initial, fresh.branch, fresh.files], [true, "main", []]);
  });

  it("reads commits five fields at a time and stops at a malformed one", async () => {
    const { parseLog } = await load();
    const text = [HASH, "aaaaaaa", "Owner Name", "1700000000", "first: subject", "b".repeat(40), "bbbbbbb", "O", "1", "", ""].join("\0");
    assert.deepEqual(parseLog(text), [
      { hash: HASH, short: "aaaaaaa", author: "Owner Name", time: 1700000000, subject: "first: subject" },
      { hash: "b".repeat(40), short: "bbbbbbb", author: "O", time: 1, subject: "" },
    ]);
    assert.deepEqual(parseLog(""), []);
    assert.deepEqual(parseLog("not-a-hash\0x\0y\0z\0w\0"), []);
  });
});
