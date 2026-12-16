"use strict";
// MW23: the text of main's paste box, built only from the engine's own walk and root records. Each field
// is read by name, so whatever else rides on the record never reaches the owner's eyes. A folder is
// named as root label plus its path inside the root, never the root alone (asap #238). Control and bidi
// characters in a name are written out, so a file name cannot add a line or reorder the text.
const { showHidden } = require("./desktop-mounts");

const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function sizeOf(bytes) {
  if (bytes < 1024) return plural(bytes, "byte");
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value.toFixed(1)} ${units[unit]}`;
}

const SKIPPED = [["links", "link"], ["specials", "special file"], ["git", ".git folder"], ["names", "unusable name"]];

function skippedLine(skipped) {
  const parts = SKIPPED.filter(([key]) => skipped[key] > 0).map(([key, one]) => plural(skipped[key], one));
  return parts.length ? `Not copied: ${parts.join(", ")}.` : "";
}

const placeOf = (label, dir) => showHidden(dir ? `${label}/${dir}` : label);

/** The box for one paste (`machine` = the label of a machine cut source, which has no Trash: MW15).
 *  `fromDir`/`toDir` are the folders inside each root, "" for the root itself. Cancel is the first
 *  button and so the default and the Escape answer (MW15). */
function transferBox({ mode, from, to, fromDir = "", toDir = "", name, folder, count, bytes, skipped, machine }) {
  const cut = mode === "cut";
  const verb = cut ? "Move" : "Copy";
  const source = placeOf(from, fromDir);
  const target = placeOf(to, toDir);
  const lines = [
    `${plural(count, "item")}, ${sizeOf(bytes)}.`,
    skippedLine(skipped),
    "Files arrive without the run permission.",
    cut && !machine ? `${plural(count, "item")} will be moved to the Trash from “${source}”.` : "",
    cut && machine ? `${plural(count, "item")} will be permanently deleted from “${showHidden(machine)}”.` : "",
  ];
  const what = `${verb} ${folder ? "the folder " : ""}“${showHidden(name)}”`;
  return {
    buttons: ["Cancel", verb],
    message: source === target ? `${what} within “${target}”?` : `${what} from “${source}” to “${target}”?`,
    detail: lines.filter(Boolean).join("\n"),
  };
}

module.exports = { transferBox };
