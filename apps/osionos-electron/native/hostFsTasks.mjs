// The Run panel's ops on a local root (ADR 0109 U4, ruling WB37-WB41). `tasks` lists what the
// folder's package.json, makefile and .vscode/tasks.json define; `runTask` names one by its index
// and the hash of the list it came from, so an edited file never runs a script the owner did not
// see (F9). The owner says yes in main's own box (LF29), which shows the exact line main types and
// the scripts it runs; the line handed to the terminal is built from the read that was hashed last.
import { createHash } from "node:crypto";
import { constants, promises as fsp } from "node:fs";
import { resolveTarget } from "./.generated/hostfs/fs-confine.mjs";
import { detectTasks, listHashOf } from "./tasks.mjs";
import { refusalOf, refusedFor } from "./hostFsWhy.mjs";

export const TASK_OPS = new Set(["tasks", "runTask"]);
export const MAX_SOURCE_BYTES = 1024 * 1024;
// make reads the first of these that exists, so the list does too.
const MAKEFILES = ["GNUmakefile", "makefile", "Makefile"];
// Settings a runner reads from the folder; a change to any asks again (WB38).
const SIDE_FILES = [".npmrc", ".yarnrc", ".yarnrc.yml", ".pnpmfile.cjs"];
export const RUNNER_NOTE = "The runner also reads settings from this folder (.npmrc, .yarnrc.yml, included makefiles), and those can run code too.";

const exactly = (fields, keys) => Object.keys(fields).length === keys.length && keys.every((key) => Object.hasOwn(fields, key));

/** Whether `fields` (beside a checked root) is a shape the task op `op` serves (WB44). */
export function isTaskCall(op, fields) {
  if (op === "tasks") return exactly(fields, ["root"]);
  if (op === "runTask") {
    const { id, listHash } = fields;
    return exactly(fields, ["root", "id", "listHash"]) && Number.isSafeInteger(id) && id >= 0 && typeof listHash === "string" && /^[0-9a-f]{64}$/.test(listHash);
  }
  return false;
}

/** The text of `rel` inside `root`, or null when it is not there; never a link out, never a folder. */
async function textOf(root, rel) {
  let real;
  try {
    real = await resolveTarget(root, rel);
  } catch (error) {
    if (error?.wireCode === "NotFound" || error?.code === "ENOENT") return null;
    throw error;
  }
  const handle = await fsp.open(real, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return null;
    if (stat.size > MAX_SOURCE_BYTES) throw refusedFor("too-large");
    return (await handle.readFile()).toString("utf8");
  } finally {
    await handle.close();
  }
}

async function firstOf(root, rels) {
  for (const rel of rels) {
    const text = await textOf(root, rel);
    if (text !== null) return text;
  }
  return null;
}

async function exists(root, rel) {
  return (await textOf(root, rel)) !== null;
}

/** One read of everything the list and its approval depend on. */
export async function readSources(root) {
  const runner = (await exists(root, "pnpm-lock.yaml")) ? "pnpm" : (await exists(root, "yarn.lock")) ? "yarn" : "npm";
  const sources = {
    packageJson: await textOf(root, "package.json"),
    makefile: await firstOf(root, MAKEFILES),
    tasksJson: await textOf(root, ".vscode/tasks.json"),
    runner,
  };
  const sides = [];
  for (const rel of SIDE_FILES) sides.push(await textOf(root, rel));
  return { sources, sides, listHash: listHashOf(sources), tasks: detectTasks({ ...sources, rootReal: root }) };
}

const SOURCE_TEXT = { npm: "packageJson", make: "makefile", "tasks.json": "tasksJson" };

// WB38: a yes is remembered for this root, this task and these exact source and settings texts.
function approvalKey(root, read, entry) {
  const parts = [root, entry.source, entry.label, read.sources.runner, read.sources[SOURCE_TEXT[entry.source]], read.sides];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function entryOf(read, id, listHash) {
  if (read.listHash !== listHash) throw refusedFor("task-changed");
  const entry = read.tasks[id];
  if (!entry) throw refusedFor("task-changed");
  if (entry.line === null) throw refusedFor("unsafe-name");
  return entry;
}

/**
 * deps: rootOf, inOneBox, platform, enabled, confirmRun, startTask.
 * `enabled()` is main's flag, read per call. `confirmRun(box)` answers `{ run, remember }`;
 * `startTask(rootReal, line, afterBox)` answers "opened", "full" or "refused"; afterBox says a box was asked.
 */
export function createTaskOps({ rootOf, inOneBox, platform, enabled, confirmRun, startTask }) {
  const remembered = new Set();

  async function list(root) {
    const read = await readSources(root);
    const tasks = read.tasks.map((entry, id) => ({ id, label: entry.label, source: entry.source, supported: entry.line !== null }));
    return { ok: true, tasks, listHash: read.listHash };
  }

  async function run(root, { id, listHash }) {
    if (platform === "win32") throw refusedFor("platform");
    const first = await readSources(root);
    const entry = entryOf(first, id, listHash);
    const key = approvalKey(root, first, entry);
    const box = { folder: root, command: entry.line.trim(), bodies: entry.bodies, note: RUNNER_NOTE };
    let boxed = false;
    const asked = await inOneBox(async () => {
      if (remembered.has(key)) return { run: true, remember: true };
      boxed = true;
      return confirmRun(box);
    });
    if (asked.refused) throw refusedFor("busy");
    if (!asked.answer?.run) return { ok: true, ran: false };
    if (asked.answer.remember) remembered.add(key);
    // The files may have changed while the box was open: what runs is what this read hashed.
    const spawned = entryOf(await readSources(root), id, listHash);
    const started = await startTask(root, spawned.line, boxed);
    if (started === "full") throw refusedFor("terminal-full");
    if (started !== "opened") throw refusedFor("ticket");
    return { ok: true, ran: true };
  }

  /** The wire answer of one task op on a local root. */
  async function call(request) {
    try {
      if (!enabled()) throw refusedFor("tasks-off");
      const root = await rootOf(request.root);
      return request.op === "tasks" ? await list(root) : await run(root, request);
    } catch (error) {
      return refusalOf(error);
    }
  }

  return { call };
}
