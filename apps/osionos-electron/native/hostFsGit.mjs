// The Source Control ops of a local root (ADR 0109 U3, ruling WB28, WB33-WB36). Reads need the root
// in scope; stage and unstage need the folder allowed for edits, read fresh (LF34); a commit also
// needs the owner's yes in main's own box (LF29), which names the first line, the author and that
// the repository's hooks do not run. The message goes on stdin, never in argv (WB34). No op here
// names a remote: every argv is in ARGV below, and a test greps it for network verbs (WB35). Discard
// and a commit's changes are ruling scm-row-menus SR1-SR14 (asap #236): the owner's current bytes go to
// the Trash before git restores a file, and only a commit gitLog serves is shown.
import { lstat } from "node:fs/promises";
import path from "node:path";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";
import { isFsRel } from "./.generated/hostfs/fs-wire.mjs";
import { intoTrash, trashRefusal } from "./hostFsDeletes.mjs";
import { entryOf } from "./hostFsEntryChecks.mjs";
import { LOG_FORMAT, parseLog, parseStatus } from "./gitParse.mjs";
import { touchesGit } from "./hostFsWrites.mjs";
import { refusalOf, refusedFor } from "./hostFsWhy.mjs";

export const GIT_OPS = new Set(["gitStatus", "gitLog", "gitDiff", "gitShow", "gitStage", "gitUnstage", "gitCommit", "gitDiscard"]);
const WRITE_OPS = new Set(["gitStage", "gitUnstage", "gitCommit", "gitDiscard"]);
// SR12: git's own full id, SHA-1 or SHA-256.
const COMMIT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;
export const MAX_MESSAGE_BYTES = 8 * 1024;
const MAX_RELS = 256;
const LOG_COUNT = "50";

/** Every git argv this module can run, before its paths. WB35's test reads this table. */
export const ARGV = Object.freeze({
  status: ["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all", "--ignore-submodules=all"],
  hasHead: ["rev-parse", "--verify", "-q", "HEAD"],
  log: ["log", "-n", LOG_COUNT, "--no-color", `--format=${LOG_FORMAT}`, "-z"],
  diff: ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--ignore-submodules=all"],
  stage: ["add", "--"],
  unstage: ["restore", "--staged", "--"],
  unstageInitial: ["rm", "--cached", "-q", "--"],
  commit: ["commit", "--no-verify", "-F", "-"],
  show: ["show", "--no-ext-diff", "--no-textconv", "--no-color", "--format=", "--end-of-options"],
  discard: ["restore", "--worktree", "--"],
  filterAttr: ["check-attr", "-z", "filter", "--"],
});

const isEntry = (rel) => typeof rel === "string" && rel !== "" && rel.length <= 4096 && isFsRel(rel) && !touchesGit(rel);
const exactly = (fields, keys) => Object.keys(fields).length === keys.length && keys.every((key) => Object.hasOwn(fields, key));

/** Whether `fields` (beside a checked root) is a shape the git op `op` serves. */
export function isGitCall(op, fields) {
  if (op === "gitStatus" || op === "gitLog") return exactly(fields, ["root"]);
  if (op === "gitDiff") return exactly(fields, ["root", "rel", "staged"]) && isEntry(fields.rel) && typeof fields.staged === "boolean";
  if (op === "gitShow") return exactly(fields, ["root", "hash"]) && typeof fields.hash === "string" && COMMIT_ID.test(fields.hash);
  if (op === "gitDiscard") return exactly(fields, ["root", "rel", "kind"]) && isEntry(fields.rel) && (fields.kind === "changed" || fields.kind === "untracked");
  if (op === "gitStage" || op === "gitUnstage") {
    const { rels } = fields;
    return exactly(fields, ["root", "rels"]) && Array.isArray(rels) && rels.length >= 1 && rels.length <= MAX_RELS && rels.every(isEntry);
  }
  if (op === "gitCommit") return exactly(fields, ["root", "message"]) && typeof fields.message === "string";
  return false;
}

// WB34: refused before any spawn, so an oversized or NUL-carrying message never reaches git.
function checkedMessage(message) {
  if (typeof message !== "string" || message.trim() === "") throw refusedFor("git-failed");
  if (Buffer.byteLength(message, "utf8") > MAX_MESSAGE_BYTES) throw refusedFor("too-large");
  if (message.includes("\0")) throw refusedFor("unsafe-name");
  return message.endsWith("\n") ? message : `${message}\n`;
}

/**
 * deps: rootOf, editable, inOneBox, platform, runner, confirmCommit, canRead, canWrite, and for a discard
 * the Trash (shell.trashItem; null: no-trash) and main's box. `canRead`/`canWrite` are main's flags (WB36),
 * read per call.
 */
export function createGitOps({ rootOf, editable, inOneBox, platform, runner, confirmCommit, canRead, canWrite, trash = null, confirmDiscard = async () => false }) {
  const writable = () => canWrite() && platform !== "win32";

  async function ok(root, args, options) {
    const answer = await runner.run(root, args, options);
    if (answer.code !== 0) throw refusedFor("git-failed");
    return answer.stdout.toString("utf8");
  }

  async function hasHead(root) {
    const answer = await runner.run(root, ARGV.hasHead);
    if (answer.code === 0) return true;
    if (answer.code === 1) return false;
    throw refusedFor("git-failed");
  }

  async function excludes(root) {
    const { excludesFile } = await runner.ownerValues(root);
    return excludesFile ? [["core.excludesFile", excludesFile]] : [];
  }

  // SR2: the row's state now, for its one path; a row that no longer fits the kind named is a Conflict.
  async function rowOf(root, rel, kind) {
    const { files } = parseStatus(await ok(root, [...ARGV.status, "--", rel], { pairs: await excludes(root) }));
    const file = files.find((entry) => entry.rel === rel);
    const fits = kind === "untracked" ? file?.x === "?" : Boolean(file) && file.x !== "?" && !file.conflict && file.y !== ".";
    if (!fits) throw fsFail("Conflict");
    return file;
  }

  // SR5: a path a filter driver covers would come back unfiltered (an LFS pointer), so it is refused.
  async function filtered(root, rel) {
    const value = (await ok(root, [...ARGV.filterAttr, rel])).split("\0")[2];
    return value !== undefined && value !== "unspecified" && value !== "unset";
  }

  // SR3: the file that goes to the Trash and its identity; a link is refused by the delete's MW3 seam. A file
  // removed and written again while the box is open gets its inode number back (measured: ext4, the swap
  // test), so the change time and the size are part of it. Caveat: on a disk with coarse ctime and no
  // stable inodes (FAT, exFAT), a swap within one tick to a file of the same size still reads as the same.
  async function onDisk(root, rel) {
    const entry = await entryOf(root, rel);
    const info = await lstat(entry, { bigint: true }).catch((error) => { throw fsFail(error); });
    const why = trashRefusal(info, platform);
    if (why) throw refusedFor(why);
    if (!info.isFile()) throw fsFail("Conflict");
    return { entry, identity: `${info.dev}:${info.ino}:${info.ctimeNs}:${info.size}` };
  }

  async function discard(root, { root: rootId, rel, kind }) {
    const row = await rowOf(root, rel, kind);
    if (kind === "changed" && (await filtered(root, rel))) throw refusedFor("git-filter");
    const keeps = kind === "untracked" || row.y !== "D";
    if (keeps && typeof trash !== "function") throw refusedFor("no-trash");
    const before = keeps ? await onDisk(root, rel) : null;
    const asked = await inOneBox(() => confirmDiscard({ name: path.posix.basename(rel), untracked: kind === "untracked" }));
    if (asked.refused) throw refusedFor("busy");
    if (asked.answer !== true) return { ok: true, discarded: false };
    const fresh = await editable(rootId);
    await rowOf(fresh, rel, kind);
    if (before) {
      const after = await onDisk(fresh, rel);
      if (after.identity !== before.identity) throw fsFail("Conflict");
      await intoTrash(trash, after.entry);
    }
    if (kind === "changed") {
      // SR3: once the owner's bytes are in the Trash, a failed restore says so by name.
      await ok(fresh, [...ARGV.discard, rel]).catch((error) => { throw before ? refusedFor("restore-failed") : error; });
    }
    return { ok: true, discarded: true };
  }

  const READ = {
    gitStatus: async (root) => ({ ...parseStatus(await ok(root, ARGV.status, { pairs: await excludes(root) })), canWrite: writable() }),
    gitLog: async (root) => ({ commits: (await hasHead(root)) ? parseLog(await ok(root, ARGV.log)) : [] }),
    gitDiff: async (root, { rel, staged }) => ({ text: await ok(root, [...ARGV.diff, ...(staged ? ["--cached"] : []), "--", rel]) }),
    // SR12: only a commit the log serves; anything else reads as not there.
    gitShow: async (root, { hash }) => {
      const served = (await hasHead(root)) ? parseLog(await ok(root, ARGV.log)) : [];
      if (!served.some((commit) => commit.hash === hash)) throw fsFail("NotFound");
      return { text: await ok(root, [...ARGV.show, hash]) };
    },
  };

  const WRITE = {
    gitStage: async (root, { rels }) => (await ok(root, [...ARGV.stage, ...rels]), { ok: true }),
    gitUnstage: async (root, { rels }) => {
      const argv = (await hasHead(root)) ? ARGV.unstage : ARGV.unstageInitial;
      await ok(root, [...argv, ...rels]);
      return { ok: true };
    },
    gitCommit: async (root, { root: rootId, message }) => {
      const input = checkedMessage(message);
      const { name, email } = await runner.ownerValues(root);
      if (!name || !email) throw refusedFor("git-identity");
      const box = { firstLine: input.split("\n", 1)[0].slice(0, 200), author: `${name} <${email}>` };
      const asked = await inOneBox(() => confirmCommit(box));
      if (asked.refused) throw refusedFor("busy");
      if (!asked.answer) return { ok: true, committed: false };
      const fresh = await editable(rootId);
      await ok(fresh, ARGV.commit, { input, pairs: [["user.name", name], ["user.email", email]] });
      return { ok: true, committed: true };
    },
    gitDiscard: discard,
  };

  /** The wire answer of one git op on a local root. */
  async function call(request) {
    try {
      if (!canRead()) throw refusedFor("git-off");
      if (WRITE_OPS.has(request.op)) {
        if (!canWrite()) throw refusedFor("git-off");
        if (platform === "win32") throw refusedFor("read-only");
        return await WRITE[request.op](await editable(request.root), request);
      }
      return { ok: true, ...(await READ[request.op](await rootOf(request.root), request)) };
    } catch (error) {
      return refusalOf(error);
    }
  }

  return { call };
}
