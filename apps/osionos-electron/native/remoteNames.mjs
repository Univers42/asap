// The names a machine folder's writes may use (groot ruling machines-writes MW7, MW12, MW20). Our own
// temps carry no part of the user's name, so the one grammar below is all a listing or the poll hides:
// a user's `.notes.osionos-x.tmp` is theirs and stays shown.
import { randomBytes } from "node:crypto";

const OUR_TEMP = /^\.osionos-[0-9a-f]{32}\.(tmp|part)$/;
const MAX_NAME_BYTES = 255;

export const isOurTemp = (name) => OUR_TEMP.test(name);

export const tempName = (suffix = "tmp") => `.osionos-${randomBytes(16).toString("hex")}.${suffix}`;

// A name the server stores byte for byte: one that does not survive a UTF-8 round trip (a lone
// surrogate) would land under bytes the Explorer then cannot name, and over 255 bytes most file
// systems answer ENAMETOOLONG as a STATUS 4 the user cannot read (F10).
export function isWritableName(name) {
  if (typeof name !== "string" || name === "" || name === "." || name === "..") return false;
  if (name.includes("/") || name.includes("\0")) return false;
  const bytes = Buffer.from(name, "utf8");
  return bytes.length <= MAX_NAME_BYTES && bytes.toString("utf8") === name;
}
