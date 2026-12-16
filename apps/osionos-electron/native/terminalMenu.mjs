// Main draws the terminal view's right-click menu (ctxmenu fix 2026-12-15). VS Code's own menu is a DOM
// menu inside the view, cut at the view's edge; a native one opens at the pointer over the whole window.
// The view's page names VS Code command ids only, from this table: every label and key is main's, and
// the chosen id goes back to the page, which runs VS Code's own action for it. Choosing runs nothing here.
import { createMenuPopup, fieldsReader, templateFrom } from "./hostMenu.mjs";

const T = "workbench.action.terminal.";
// id -> [label, group, [key elsewhere, key on macOS]]: VS Code's titles and default keys. The page's
// desktopKeys.ts keeps Ctrl+Shift+` on New Terminal, so that is the key shown here.
const ROWS = new Map([
  [T + "new", ["New Terminal", 0, ["Ctrl+Shift+`", "Ctrl+Shift+`"]]],
  [T + "split", ["Split Terminal", 0, ["Ctrl+Shift+5", "Cmd+\\"]]],
  [T + "copySelection", ["Copy", 1, ["Ctrl+Shift+C", "Cmd+C"]]],
  [T + "copySelectionAsHtml", ["Copy as HTML", 1]],
  [T + "paste", ["Paste", 1, ["Ctrl+Shift+V", "Cmd+V"]]],
  [T + "selectAll", ["Select All", 1]],
  [T + "clear", ["Clear", 2]],
  [T + "sizeToContentWidth", ["Toggle Size to Content Width", 3, ["Alt+Z", "Alt+Z"]]],
  [T + "killViewOrEditor", ["Kill Terminal", 4]],
]);

export const readTerminalMenu = fieldsReader(ROWS);
export const terminalTemplate = templateFrom(ROWS);

/** `(fields) => Promise<answer>`: Invalid for a wire outside the table, else hostMenu's one-at-a-time popup. */
export function createTerminalMenu({ Menu, window, platform = process.platform, closeDelayMs = 100 }) {
  const pop = createMenuPopup({ Menu, window, platform, closeDelayMs, template: terminalTemplate });
  return (fields) => {
    const read = readTerminalMenu(fields);
    return read ? pop(read) : Promise.resolve({ error: "Invalid" });
  };
}
