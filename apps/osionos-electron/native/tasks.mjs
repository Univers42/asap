// Task detection for the Run panel (ADR 0109 U4, ruling WB37-WB39): a pure parse of a root's
// package.json, Makefile and .vscode/tasks.json texts. A task's id is its index in the list; its
// `line` is the exact text main types into a fresh shell, built here and nowhere else, or null when
// the parse cannot type it safely (listed as unsupported).
import { createHash } from "node:crypto";
import { hasControl, shellWord } from "./shellQuote.mjs";

// A line longer than this is listed as unsupported: the box must show all of it.
const MAX_LINE = 4096;
const TASK_KEYS = new Set(["label", "type", "command", "args", "group", "problemMatcher", "presentation", "detail"]);
const SAFE_ROOT = /^[A-Za-z0-9_./-]+$/;
const OTHER_VARIABLE = /\$\{(?!workspaceFolder\})/;

const typed = (text) => (text.length > MAX_LINE ? null : ` ${text}\n`);
const task = (label, source, line, bodies = []) => ({ label, source, line, bodies });

function parsedJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function scriptLine(runner, key) {
  const word = key.startsWith("-") ? null : shellWord(key);
  if (word === null) return null;
  return typed(runner === "npm" ? `npm run -- ${word}` : `${runner} run ${word}`);
}

function npmTasks(text, runner) {
  const scripts = text === null ? null : parsedJson(text)?.scripts;
  if (!isRecord(scripts)) return [];
  const bodyOf = (key) => (typeof scripts[key] === "string" ? [`${key}: ${scripts[key]}`] : []);
  return Object.keys(scripts).map((key) => {
    const runnable = typeof scripts[key] === "string";
    const bodies = runnable ? [...bodyOf(`pre${key}`), ...bodyOf(key), ...bodyOf(`post${key}`)] : [];
    return task(key, "npm", runnable ? scriptLine(runner, key) : null, bodies);
  });
}

// Caveat: a line-start `name:` regex. It misses targets from included makefiles, pattern rules and
// variables (`$(X):`), and over-lists a literal `name:` line inside a `define` or an untaken
// conditional. Recipe lines (tab-led), `.SPECIAL` targets and `NAME:=value` lines are skipped.
const TARGET = /^([A-Za-z0-9_.-]+):(?!=)/;

function makeTasks(text) {
  if (text === null) return [];
  const seen = new Set();
  for (const raw of text.split("\n")) {
    const name = TARGET.exec(raw)?.[1];
    if (name && !name.startsWith(".")) seen.add(name);
  }
  return [...seen].map((name) => task(name, "make", typed(`make -- ${shellWord(name)}`)));
}

/** `text` with JSONC `//` and block comments removed, strings left whole. */
function withoutComments(text) {
  let out = "";
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (char === '"') {
      const end = stringEnd(text, at);
      out += text.slice(at, end);
      at = end - 1;
    } else if (char === "/" && text[at + 1] === "/") {
      at = text.indexOf("\n", at) === -1 ? text.length : text.indexOf("\n", at) - 1;
    } else if (char === "/" && text[at + 1] === "*") {
      at = text.indexOf("*/", at + 2) === -1 ? text.length : text.indexOf("*/", at + 2) + 1;
    } else out += char;
  }
  return out;
}

function stringEnd(text, start) {
  let at = start + 1;
  while (at < text.length && text[at] !== '"') at += text[at] === "\\" ? 2 : 1;
  return at + 1;
}

function vscodeLine(entry, rootReal) {
  const { type, command } = entry;
  const args = entry.args ?? [];
  if (!Object.keys(entry).every((key) => TASK_KEYS.has(key))) return null;
  if ((type !== "shell" && type !== "process") || typeof command !== "string") return null;
  if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string")) return null;
  const texts = [command, ...args];
  if (texts.some((text) => hasControl(text) || OTHER_VARIABLE.test(text))) return null;
  const usesRoot = texts.some((text) => text.includes("${workspaceFolder}"));
  if (usesRoot && type === "shell" && !SAFE_ROOT.test(rootReal)) return null;
  const [head, ...rest] = texts.map((text) => text.replaceAll("${workspaceFolder}", rootReal));
  const words = rest.map(shellWord);
  return typed([type === "shell" ? head : shellWord(head), ...words].join(" "));
}

// Caveat: JSONC is read as JSON with comments removed; a trailing comma (which VS Code accepts)
// makes the whole file list no tasks rather than a wrong one.
function vscodeTasks(text, rootReal) {
  const list = text === null ? null : parsedJson(withoutComments(text))?.tasks;
  if (!Array.isArray(list)) return [];
  return list.filter(isRecord).map((entry) => {
    const label = typeof entry.label === "string" ? entry.label : "(no label)";
    return task(label, "tasks.json", typeof entry.label === "string" ? vscodeLine(entry, rootReal) : null);
  });
}

/**
 * Every task of one root, in the order npm scripts, Makefile targets, tasks.json; a source text that
 * is null was not in the folder. `runner` is npm, pnpm or yarn, named by the lockfile beside.
 */
export function detectTasks({ packageJson = null, makefile = null, tasksJson = null, runner, rootReal }) {
  return [...npmTasks(packageJson, runner), ...makeTasks(makefile), ...vscodeTasks(tasksJson, rootReal)];
}

/** sha256 over every source text and the runner: any change to what the list was built from changes it. */
export function listHashOf({ packageJson = null, makefile = null, tasksJson = null, runner }) {
  return createHash("sha256").update(JSON.stringify([runner, packageJson, makefile, tasksJson])).digest("hex");
}
