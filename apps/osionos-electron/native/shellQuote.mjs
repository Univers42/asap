// The one POSIX shell-quote primitive of the desktop tree (ruling WB39, lifted from osionos
// src/terminal-client/cdCommand.ts). Every text a line types into a shell goes through here.

// eslint-disable-next-line no-control-regex -- a control character typed into a shell is a command (osionos#341)
const CONTROL = /[\u0000-\u001f\u007f]/;

/** `text` as exactly one sh argv word in single quotes, or null for a non-string or a control character. */
export function shellWord(text) {
  if (typeof text !== "string" || CONTROL.test(text)) return null;
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

/** True when `text` holds a C0 control character or DEL. */
export function hasControl(text) {
  return CONTROL.test(text);
}
