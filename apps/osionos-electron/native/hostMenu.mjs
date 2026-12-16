// Main draws the files frame's right-click menu (ctxmenu fix 2026-12-15). A menu drawn inside the tree
// frame is cut at the frame's edge; a native one opens at the pointer over the whole window, as VS Code's.
// The frame names item ids only: every label, group and reason is this table's, so a frame can never put
// words in main's menu. The chosen id goes back to the frame, which runs it through the same gated ops a
// click would; choosing writes nothing here. Measured (Electron 44.8, Xvfb, 2026-12-15): the frame keeps
// its focus while the menu is up, so LF31's arm gate is not dropped by it.
import menuReplay from "../desktop-menu-replay.js";

const REVEAL = { darwin: "Reveal in Finder", win32: "Reveal in File Explorer" };

// The frame's DesktopMenuItemId table (osionos desktopMenu.ts), label and group.
const ROWS = new Map([
  ["open", ["Open", 0]], ["preview", ["Open Preview to the Side", 0]], ["livePreview", ["Open Live Preview", 0]], ["openInBrowser", ["Open in Browser", 0]],
  ["previewFull", ["Open Preview Full Size", 0]], ["openToSide", ["Open to the Side", 0]], ["newFile", ["New file", 0]], ["newFolder", ["New folder", 0]],
  ["reveal", [null, 1]], ["openTerminal", ["Open in Integrated Terminal", 1]], ["serveStart", ["Start Live Server", 1]],
  ["cut", ["Cut", 2]], ["copy", ["Copy", 2]], ["paste", ["Paste", 2]], ["duplicate", ["Duplicate", 2]],
  ["copyPath", ["Copy Path", 3]], ["copyRelPath", ["Copy Relative Path", 3]],
  ["rename", ["Rename", 4]], ["delete", ["Delete", 4]],
  ["collapse", ["Collapse Folders in Explorer", 5]], ["hideDotFiles", ["Hide Dot Files", 5]], ["showDotFiles", ["Show Dot Files", 5]],
  ["allowEdits", ["Allow edits…", 5]], ["makeFileReadOnly", ["Make file read-only", 5]], ["makeReadOnly", ["Make read-only", 5]],
]);

/** Why the held items wait: the frame's HELD strings, named by key on the wire. */
export const MENU_HELD = Object.freeze({
  readOnly: "This folder is read-only. Choose Allow edits… to turn edits back on.",
});

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const keysAre = (value, keys) => Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

/**
 * A reader for one table: `{ items, held }` as the wire sent it, or null. Known ids, each once, and a
 * reason from `heldTable` or none.
 */
export function fieldsReader(rows, heldTable = {}) {
  const isItem = (value) => isObject(value) && keysAre(value, ["id", "disabled"]) && rows.has(value.id) && typeof value.disabled === "boolean";
  const isHeld = (value) => value === null || (typeof value === "string" && Object.hasOwn(heldTable, value));
  return (fields) => {
    if (!isObject(fields) || !keysAre(fields, ["items", "held"]) || !isHeld(fields.held)) return null;
    const { items } = fields;
    if (!Array.isArray(items) || items.length === 0 || items.length > rows.size || !items.every(isItem)) return null;
    if (new Set(items.map((entry) => entry.id)).size !== items.length) return null;
    return { items: items.map(({ id, disabled }) => ({ id, disabled })), held: fields.held };
  };
}

export const readMenuFields = fieldsReader(ROWS, MENU_HELD);

/**
 * A template builder for one table of id -> [label, group, accelerator?]: a line between groups, and the
 * held reason last when something waits on it. An accelerator is only shown, never registered.
 */
export function templateFrom(rows, labelOf = (id) => rows.get(id)[0], heldTable = {}) {
  return ({ items, held }, platform, choose) => {
    const template = [];
    items.forEach(({ id, disabled }, index) => {
      if (index > 0 && rows.get(items[index - 1].id)[1] !== rows.get(id)[1]) template.push({ type: "separator" });
      const row = { label: labelOf(id, platform), enabled: !disabled };
      const accelerator = rows.get(id)[2]?.[platform === "darwin" ? 1 : 0];
      if (accelerator) Object.assign(row, { accelerator, registerAccelerator: false });
      template.push(disabled ? row : { ...row, click: () => choose(id) });
    });
    if (held !== null && items.some((entry) => entry.disabled)) template.push({ type: "separator" }, { label: heldTable[held], enabled: false });
    return template;
  };
}

export const menuTemplate = templateFrom(ROWS, (id, platform) => ROWS.get(id)[0] ?? REVEAL[platform] ?? "Open Containing Folder", MENU_HELD);

/**
 * `(fields) => Promise<answer>`: one menu at a time over `window()`, only while it is focused.
 * The answer is the wire's: `{ ok, chosen: id | null }`, or Unsupported when nothing could pop, so
 * the frame draws its own menu instead of losing the right-click. ASAP_FRAME_MENUS=1 answers Unsupported
 * always: a desktop where native popups misbehave keeps the frames' own menus, and so do the smokes
 * that read a menu's items and held reason from the frame's DOM.
 */
export function createMenuPopup({ Menu, window, platform = process.platform, closeDelayMs = 100, template = menuTemplate, env = process.env }) {
  let open = null;
  const frameMenus = env.ASAP_FRAME_MENUS === "1";
  return (fields) => new Promise((resolve) => {
    const win = window();
    if (frameMenus || !win || win.isDestroyed() || !win.isFocused()) return resolve({ error: "Unsupported" });
    if (open) open.close();
    let settled = false;
    const settle = (id) => {
      if (settled) return;
      settled = true;
      if (open && open.settle === settle) open = null;
      resolve({ ok: true, chosen: id });
    };
    const menu = Menu.buildFromTemplate(template(fields, platform, settle));
    open = { settle, close: () => { menu.closePopup(win); settle(null); } };
    // asap #241: a right press that closes this menu opens the next one where it landed.
    menuReplay.replayClosingRightPress(menu, () => menuReplay.windowContents(win));
    // Caveat: on some platforms the close callback runs before the chosen item's click; the null waits
    // closeDelayMs for a click. A click later than that (a stalled main) is lost and reads as Escape.
    menu.popup({ window: win, callback: () => setTimeout(() => settle(null), closeDelayMs) });
  });
}
