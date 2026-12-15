"use strict";
// An in-memory SFTP client with sftpClient's realpath/stat/list/read answers, over a tree of
// absolute path → node ({kind:"dir"}, {kind:"file", data}, or a symlink {to}). Every call is
// recorded in `calls`, so a test proves which paths were asked and that nothing else was.
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const wire = () => import(pathToFileURL(path.join(__dirname, "..", "..", "native", ".generated", "hostfs", "fs-errors.mjs")).href);

const HOME = "/home/zz-probe-user";

function fakeClient(tree, calls = []) {
  const fail = async (code) => { const { fsFail } = await wire(); throw fsFail(code); };
  const resolve = (p, depth = 0) => {
    const parts = p.split("/").filter(Boolean);
    let at = "";
    for (let i = 0; i < parts.length; i += 1) {
      if (parts[i] === "..") { at = path.posix.dirname(at || "/"); if (at === "/") at = ""; continue; }
      at = `${at}/${parts[i]}`;
      const node = tree[at];
      if (node === undefined) return null;
      if (node.to !== undefined) {
        if (depth > 8) return null;
        const next = resolve(path.posix.resolve(path.posix.dirname(at), node.to), depth + 1);
        if (next === null) return null;
        at = next === "/" ? "" : next;
      }
    }
    return at || "/";
  };
  const describe = (node) => ({ kind: node.to !== undefined ? "symlink" : node.kind, size: node.data?.length ?? 4096, mtimeMs: 1700000000000 });
  return {
    calls,
    async realpath(p) {
      calls.push(["realpath", p]);
      const resolved = resolve(p === "." ? HOME : p);
      return resolved ?? fail("NotFound");
    },
    async stat(p) {
      calls.push(["stat", p]);
      const resolved = resolve(p);
      return resolved === null ? fail("NotFound") : describe(tree[resolved] ?? { kind: "dir" });
    },
    async list(p) {
      calls.push(["list", p]);
      if (tree[p]?.kind !== "dir") return fail(tree[p] ? "NotADirectory" : "NotFound");
      const names = Object.keys(tree).filter((key) => path.posix.dirname(key) === p).map((key) => path.posix.basename(key));
      return { entries: names.reverse().map((name) => ({ name, ...describe(tree[`${p}/${name}`]) })), skipped: 0, truncated: false };
    },
    async read(p, offset, length) {
      calls.push(["read", p, offset, length]);
      return Buffer.from(tree[p].data.subarray(offset, offset + length));
    },
  };
}

const dir = { kind: "dir" };
const file = (text) => ({ kind: "file", data: Buffer.from(text) });
const ROOT = `${HOME}/notes`;
const TREE = {
  "/home": dir, [HOME]: dir, [`${HOME}/.ssh`]: dir, [`${HOME}/.ssh/keys`]: dir, [`${HOME}/.cache`]: dir,
  [ROOT]: dir, [`${ROOT}/a.md`]: file("hello world"), [`${ROOT}/sub`]: dir, [`${ROOT}/sub/b.md`]: file("b"),
  [`${ROOT}/in-file`]: { to: "a.md" }, [`${ROOT}/in-dir`]: { to: "sub" }, [`${ROOT}/out`]: { to: "/etc" },
  [`${ROOT}/dangling`]: { to: "nope" }, [`${HOME}/docs`]: dir, "/etc": dir, "/etc/passwd": file("root"),
  "/srv": dir, "/srv/data": dir, "/var": dir, "/var/www": dir,
};

module.exports = { HOME, ROOT, TREE, dir, file, fakeClient };
