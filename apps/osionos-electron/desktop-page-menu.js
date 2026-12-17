"use strict";
// Every web view's native menu: web tab, app view and preview. Electron draws none of its own, so a
// page that does not draw its own menu had none until main built this one (a site's own menu still
// wins: Electron emits no context-menu when the page prevents it). Firefox's split, kept: the page
// reports the context, main picks the items (desktop-page-menu-sections.js) and runs every click
// through its own checks (desktop-page-actions.js). A preview adds its file items, found from the
// tab's own state: tabId -> binding -> the top frame's URL -> its LP4-checked file (ADR 0112
// HL11-HL13). What the page put under the pointer is copied, or opened and saved only after those
// checks; it never names a file of the owner's.

const fs = require("node:fs");
const path = require("node:path");
const { pageFileOf } = require("./desktop-browser-preview-serve");
const { typeOf } = require("./desktop-browser-types");
const { replayClosingRightPress, windowContents } = require("./desktop-menu-replay");
const { menuSections } = require("./desktop-page-menu-sections");
const { createPageActions } = require("./desktop-page-actions");

const IMAGE_KINDS = new Set(["image", "svg"]);

/**
 * ui holds Electron's Menu, clipboard and dialog, read at the click; reload is the live reload;
 * isWebLane(tab) is false for an app's view. The rest is createPageActions' (desktop-page-actions.js).
 */
function createPageMenu({ previews, ui, toPage, reload, win, isWebLane = () => true, fsp = fs.promises, ...actionDeps }) {
  const actions = createPageActions({ ui, toPage, reload, win, ...actionDeps });
  const fileAction = (tab, rel, action) => () => toPage("browser:preview-file", { tabId: tab.id, rel, action });

  // Caveat: the file is checked when the menu opens and copied by path on the click; a swap of that
  // path in between copies what is there then, to a place the owner just chose.
  async function saveImage(page) {
    const answer = await ui.dialog.showSaveDialog(win(), { defaultPath: path.basename(page.rel) });
    if (answer.canceled || !answer.filePath) return;
    if (page.buffer) await fsp.writeFile(answer.filePath, page.buffer);
    else if (page.real) await fsp.copyFile(page.real, answer.filePath);
  }

  function fileItems(tab, page) {
    const kind = typeOf(page.rel).kind;
    return [
      { label: kind === "html" ? "Show Source" : "Open in Editor", click: fileAction(tab, page.rel, "source") },
      { label: "Reveal in Explorer", click: fileAction(tab, page.rel, "reveal") },
    ];
  }

  /** The template for this right-click; null when the page moved while it was being built. */
  async function open(tab, wc, params = {}) {
    const url = wc.getURL();
    // HL12: only the tab that owns the token, on its own preview, learns which file it shows.
    const isPreview = previews.isBoundTo(url, tab.id);
    const page = isPreview ? await pageFileOf(url, previews.entryOf, fsp) : null;
    if (wc.getURL() !== url) return null;
    const act = actions.performer(tab, wc, params, isWebLane(tab));
    const can = {
      ...actions.checks(tab, wc, params, isWebLane(tab)),
      isPreview,
      fileItems: page ? fileItems(tab, page) : [],
      savePreviewImage: Boolean(page && IMAGE_KINDS.has(typeOf(page.rel).kind)),
    };
    return menuSections(params, can, (name, value) => (name === "save-preview-image" ? saveImage(page).catch(() => {}) : act(name, value)));
  }

  function attach(tab, wc) {
    wc.on("context-menu", (_event, params) => {
      open(tab, wc, params || {}).then((template) => {
        if (!template || template.length === 0) return;
        const menu = ui.Menu.buildFromTemplate(template);
        replayClosingRightPress(menu, () => windowContents(win()));
        menu.popup({ window: win() });
      }, () => {});
    });
  }

  return { open, attach };
}

module.exports = { createPageMenu };
