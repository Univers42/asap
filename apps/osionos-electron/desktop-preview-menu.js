"use strict";
// The preview page's native menu (ADR 0112 HL11-HL13; the 2026-12-15 menu audit, item 4). Main builds
// it from the tab's own state: tabId -> binding -> the top frame's URL -> its LP4-checked file. What
// the page put under the pointer (linkURL, srcURL, the selection) is only ever copied (HL11).

const fs = require("node:fs");
const path = require("node:path");
const { pageFileOf } = require("./desktop-browser-preview-serve");
const { typeOf } = require("./desktop-browser-types");
const { replayClosingRightPress, windowContents } = require("./desktop-menu-replay");

const IMAGE_KINDS = new Set(["image", "svg"]);

/** ui holds Electron's Menu, clipboard and dialog, read at the click; reload is the live reload. */
function createPreviewMenu({ previews, ui, toPage, reload, win, fsp = fs.promises }) {
  const fileAction = (tab, rel, action) => () => toPage("browser:preview-file", { tabId: tab.id, rel, action });

  // Caveat: the file is checked when the menu opens and copied by path on the click; a swap of that
  // path in between copies what is there then, to a place the owner just chose.
  async function saveImage(wc, page) {
    const answer = await ui.dialog.showSaveDialog(win(), { defaultPath: path.basename(page.rel) });
    if (answer.canceled || !answer.filePath) return;
    if (page.buffer) await fsp.writeFile(answer.filePath, page.buffer);
    else if (page.real) await fsp.copyFile(page.real, answer.filePath);
  }

  function copyItems(wc, params) {
    const items = [];
    if (params.selectionText) items.push({ label: "Copy", click: () => wc.copy() });
    if (params.linkURL) items.push({ label: "Copy Link Address", click: () => ui.clipboard.writeText(String(params.linkURL)) });
    if (params.mediaType === "image") items.push({ label: "Copy Image", click: () => wc.copyImageAt(params.x, params.y) });
    return items;
  }

  /** The template for this right-click, or null when the tab is not on its own preview (HL12). */
  async function open(tab, wc, params) {
    const url = wc.getURL();
    if (!previews.isBoundTo(url, tab.id)) return null;
    const page = await pageFileOf(url, previews.entryOf, fsp);
    if (wc.getURL() !== url) return null;
    const items = copyItems(wc, params || {});
    const kind = page ? typeOf(page.rel).kind : null;
    if (page && IMAGE_KINDS.has(kind)) items.push({ label: "Save Image As…", click: () => saveImage(wc, page).catch(() => {}) });
    if (items.length > 0) items.push({ type: "separator" });
    items.push({ label: "Reload", click: () => reload(tab) });
    if (page) {
      items.push({ label: kind === "html" ? "Show Source" : "Open in Editor", click: fileAction(tab, page.rel, "source") });
      items.push({ label: "Reveal in Explorer", click: fileAction(tab, page.rel, "reveal") });
    }
    return items;
  }

  function attach(tab, wc) {
    wc.on("context-menu", (_event, params) => {
      open(tab, wc, params).then((template) => {
        if (!template) return;
        const menu = ui.Menu.buildFromTemplate(template);
        replayClosingRightPress(menu, () => windowContents(win()));
        menu.popup({ window: win() });
      }, () => {});
    });
  }

  return { open, attach };
}

module.exports = { createPreviewMenu };
