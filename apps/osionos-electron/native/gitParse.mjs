// What the Source Control panel reads out of git's machine output (ruling WB29): the porcelain v2
// status and the fixed log format. Both are NUL-separated, so a name with a space, a newline or a
// quote arrives as written and is never unquoted by hand.

// WB29: no %G placeholder, so `git log` never asks for a signature check (the probe ran gpg.program).
// Fields: full hash, short hash, author name, author time (unix seconds), subject.
export const LOG_FORMAT = "%H%x00%h%x00%an%x00%at%x00%s";
const LOG_FIELDS = 5;

const AB = /^\+(\d+) -(\d+)$/;

function branchLine(head, line) {
  const [key, ...rest] = line.slice(2).split(" ");
  const value = rest.join(" ");
  if (key === "branch.head") {
    head.detached = value === "(detached)";
    head.branch = head.detached ? null : value;
  } else if (key === "branch.oid") {
    head.initial = value === "(initial)";
  } else if (key === "branch.upstream") {
    head.upstream = value;
  } else if (key === "branch.ab") {
    const match = AB.exec(value);
    if (match) [head.ahead, head.behind] = [Number(match[1]), Number(match[2])];
  }
}

// The path is the field after a fixed count of space-separated ones, so it may itself hold spaces.
const pathAfter = (line, fields) => line.split(" ").slice(fields).join(" ");

/** `status --porcelain=v2 -z --branch` as `{branch, detached, initial, ahead, behind, files}`. */
export function parseStatus(text) {
  const head = { branch: null, detached: false, initial: false, upstream: null, ahead: 0, behind: 0 };
  const files = [];
  const entries = text.split("\0");
  for (let index = 0; index < entries.length; index += 1) {
    const line = entries[index];
    if (line === "") continue;
    const kind = line[0];
    if (kind === "#") branchLine(head, line);
    else if (kind === "1") files.push({ rel: pathAfter(line, 8), x: line[2], y: line[3] });
    else if (kind === "u") files.push({ rel: pathAfter(line, 10), x: line[2], y: line[3], conflict: true });
    else if (kind === "?") files.push({ rel: line.slice(2), x: "?", y: "?" });
    else if (kind === "2") {
      // A rename or copy: its original path is the next NUL entry.
      files.push({ rel: pathAfter(line, 9), x: line[2], y: line[3], from: entries[index + 1] ?? "" });
      index += 1;
    }
  }
  return { ...head, files };
}

/** `log -z --format=LOG_FORMAT` as `[{hash, short, author, time, subject}]`. */
export function parseLog(text) {
  const fields = text.split("\0");
  const commits = [];
  for (let at = 0; at + LOG_FIELDS <= fields.length; at += LOG_FIELDS) {
    const [hash, short, author, time, subject] = fields.slice(at, at + LOG_FIELDS);
    if (!/^[0-9a-f]{40,64}$/.test(hash)) break;
    commits.push({ hash, short, author, time: Number(time), subject });
  }
  return commits;
}
