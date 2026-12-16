// One small JSON file of the install, read whole and replaced whole (temp + rename). The one
// rule that shaped it: a file that exists but cannot be used is moved aside before it reads as
// empty, so a bad row or a half-written file never lets the next write replace what was there.
import fs from "node:fs";
import path from "node:path";
import { ApiError } from "./pageFiles.mjs";

function setAside(file, name) {
  const kept = `${file}.corrupt-${Date.now()}`;
  try {
    fs.renameSync(file, kept);
  } catch {
    throw new ApiError(500, { error: `${name}_read_failed` });
  }
  // The names only: an unreadable file's contents are never logged.
  console.error(`[files] ${name}:`, path.basename(file), "was unreadable and is kept as", path.basename(kept));
}

// isValid(data): the shape a caller can use. empty: what an absent or set-aside file reads as.
// name: the store's word in error codes (`<name>_read_failed`) and in the log line.
export function readJson(file, { isValid, empty, name }) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return empty;
    throw new ApiError(500, { error: `${name}_read_failed` });
  }
  try {
    const data = JSON.parse(text);
    if (isValid(data)) return data;
  } catch { /* unparsable: set aside below */ }
  setAside(file, name);
  return empty;
}

export function writeJson(file, data, { name }) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const scratch = `${file}.tmp`;
    fs.writeFileSync(scratch, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(scratch, file);
  } catch {
    throw new ApiError(500, { error: `${name}_write_failed` });
  }
}
