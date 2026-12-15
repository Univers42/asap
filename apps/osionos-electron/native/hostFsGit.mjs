// The Source Control ops of a local root (ADR 0109 U3, ruling WB28, WB33-WB36). Reads need the root
// in scope; stage and unstage need the folder allowed for edits, read fresh (LF34); a commit also
// needs the owner's yes in main's own box (LF29), which names the first line, the author and that
// the repository's hooks do not run. The message goes on stdin, never in argv (WB34). No op here
// names a remote: every argv is in ARGV below, and a test greps it for network verbs (WB35).
import { isFsRel } from "./.generated/hostfs/fs-wire.mjs";
import { LOG_FORMAT, parseLog, parseStatus } from "./gitParse.mjs";
import { touchesGit } from "./hostFsWrites.mjs";
import { refusalOf, refusedFor } from "./hostFsWhy.mjs";

export const GIT_OPS = new Set(["gitStatus", "gitLog", "gitDiff", "gitStage", "gitUnstage", "gitCommit"]);
const WRITE_OPS = new Set(["gitStage", "gitUnstage", "gitCommit"]);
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
});

const isEntry = (rel) => typeof rel === "string" && rel !== "" && rel.length <= 4096 && isFsRel(rel) && !touchesGit(rel);
const exactly = (fields, keys) => Object.keys(fields).length === keys.length && keys.every((key) => Object.hasOwn(fields, key));

/** Whether `fields` (beside a checked root) is a shape the git op `op` serves. */
export function isGitCall(op, fields) {
  if (op === "gitStatus" || op === "gitLog") return exactly(fields, ["root"]);
  if (op === "gitDiff") return exactly(fields, ["root", "rel", "staged"]) && isEntry(fields.rel) && typeof fields.staged === "boolean";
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
 * deps: rootOf, editable, inOneBox, platform, runner, confirmCommit, canRead, canWrite.
 * `canRead`/`canWrite` are main's flags (WB36), read per call.
 */
export function createGitOps({ rootOf, editable, inOneBox, platform, runner, confirmCommit, canRead, canWrite }) {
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

  const READ = {
    gitStatus: async (root) => ({ ...parseStatus(await ok(root, ARGV.status, { pairs: await excludes(root) })), canWrite: writable() }),
    gitLog: async (root) => ({ commits: (await hasHead(root)) ? parseLog(await ok(root, ARGV.log)) : [] }),
    gitDiff: async (root, { rel, staged }) => ({ text: await ok(root, [...ARGV.diff, ...(staged ? ["--cached"] : []), "--", rel]) }),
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
