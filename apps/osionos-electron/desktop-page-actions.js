"use strict";
// What a page-menu click may do, and doing it (the devil's ruling of 2026-12-17, WM1-WM11). Every
// URL here came from the page (Electron's context-menu params), so it is judged like Firefox's
// urlSecurityCheck before anything opens or saves it: by the web tab's own BM2 rule, from the frame
// that was clicked and from the top frame, so a public frame inside a LAN page reaches no LAN link.

const path = require("node:path");
const { isBrowsableUrl } = require("./desktop-browser-url");
const { moveAllowed } = require("./desktop-browser-view");
const { isExternalHttpUrl, createExternalOpenThrottle } = require("./desktop-guards");

const EDIT_COMMANDS = new Set(["undo", "redo", "cut", "copy", "paste", "pasteAndMatchStyle", "delete", "selectAll"]);
const MEDIA_COMMANDS = {
  play: "el.play().catch(() => {})",
  pause: "el.pause()",
  mute: "el.muted = true",
  unmute: "el.muted = false",
  loop: "el.loop = !el.loop",
  controls: "el.controls = !el.controls",
  pip: "(document.pictureInPictureElement === el ? document.exitPictureInPicture() : el.requestPictureInPicture()).catch(() => {})",
  ...Object.fromEntries(["0.5", "0.75", "1", "1.25", "1.5", "2"].map((speed) => [`rate-${speed}`, `el.playbackRate = ${speed}`])),
};

const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
};

// A frame gone since the right-click has no URL to vouch for it: it counts as public (WM2).
const frameUrlOf = (frame) => {
  try {
    return frame && !frame.isDestroyed() ? String(frame.url) : "";
  } catch {
    return "";
  }
};

/** The fixed script for one media command: srcURL and the point enter only as JSON literals (WM8). */
function mediaScript(command, srcURL, point) {
  const action = MEDIA_COMMANDS[command];
  if (!action) return null;
  const byPoint = point ? `|| document.elementFromPoint(${JSON.stringify(Number(point.x))}, ${JSON.stringify(Number(point.y))})?.closest("video, audio")` : "";
  return `(() => { const el = [...document.querySelectorAll("video, audio")].find((m) => m.currentSrc === ${JSON.stringify(String(srcURL || ""))}) ${byPoint}; if (el) { ${action}; } })()`;
}

/** A save dialog's default name: the last path segment only, never a path the page wrote (WM7). */
const safeFileName = (name, fallback) => path.basename(String(name || "").replace(/[\\/]+/gu, "/")).replace(/^\.+/u, "") || fallback;

/**
 * deps: { ui: { clipboard, dialog }, shell, toPage, reload(tab), win(), isOwnNetwork(host), saves, links, throttle }.
 * saves and links are one-shot grants (desktop-one-shot.js); isWebLane says whether the tab is a web tab, not an app's view.
 */
function createPageActions({ ui, shell, toPage, reload, win, isOwnNetwork, saves, links, throttle = createExternalOpenThrottle() }) {
  function checks(tab, wc, params, isWebLane) {
    const topUrl = wc.getURL();
    const frameUrl = params.frame === undefined ? topUrl : frameUrlOf(params.frame);
    const open = (url) => isBrowsableUrl(url) && moveAllowed(frameUrl, url, isOwnNetwork) && moveAllowed(topUrl, url, isOwnNetwork);
    const history = wc.navigationHistory;
    const isSubframe = Boolean(params.frame) && params.frame !== wc.mainFrame && frameUrl !== "";
    return {
      frameUrl: isSubframe ? frameUrl : null,
      loading: typeof wc.isLoading === "function" && wc.isLoading(),
      open,
      external: (url) => isExternalHttpUrl(url) && !isOwnNetwork(hostOf(url)),
      // WM11: an app's view keeps refusing every download; only a web tab saves.
      save: (url) => isWebLane && open(url),
      savePage: isWebLane && isBrowsableUrl(topUrl),
      search: true,
      back: Boolean(history?.canGoBack()),
      forward: Boolean(history?.canGoForward()),
      pictureInPicture: true,
      inspect: isWebLane,
    };
  }

  async function savePage(wc) {
    const answer = await ui.dialog.showSaveDialog(win(), { defaultPath: `${safeFileName(wc.getTitle(), "page")}.html` });
    if (!answer.canceled && answer.filePath) await wc.savePage(answer.filePath, "HTMLComplete");
  }

  // The checks run again at the click: the page may have moved while the menu was open.
  function performer(tab, wc, params, isWebLane) {
    const can = () => checks(tab, wc, params, isWebLane);
    const handlers = {
      "copy-text": (text) => ui.clipboard.writeText(String(text)),
      "copy-image": ({ x, y }) => wc.copyImageAt(x, y),
      "edit": (command) => { if (EDIT_COMMANDS.has(command)) wc[command](); },
      "open-tab": (url) => {
        if (!can().open(url)) return;
        links.grant(tab.id, url);
        toPage("browser:menu-open", { fromTabId: tab.id, url });
      },
      "open-external": (url) => { if (can().external(url) && throttle.allow()) shell.openExternal(url); },
      "save": (url) => {
        if (!can().save(url)) return;
        saves.grant(wc, url);
        wc.downloadURL(url);
      },
      "save-page": () => { if (can().savePage) savePage(wc).catch(() => {}); },
      "media": (command) => {
        const frame = params.frame;
        const isTop = !frame || frame === wc.mainFrame;
        const script = mediaScript(command, params.srcURL, isTop ? { x: params.x, y: params.y } : null);
        const target = frame && !frame.isDestroyed() ? frame : wc;
        // No user gesture: the right-click already gave the page its activation (spike, Electron 44.8.0).
        if (script) target.executeJavaScript(script, false).catch(() => {});
      },
      "search": (text) => toPage("browser:menu-open", { fromTabId: tab.id, search: String(text) }),
      "back": () => { if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); },
      "forward": () => { if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); },
      "reload": () => reload(tab),
      "stop": () => wc.stop(),
      "print": () => { if (can().savePage) wc.print({}, () => {}); },
      "reload-frame": () => { if (params.frame && !params.frame.isDestroyed()) params.frame.reload(); },
      "inspect": ({ x, y }) => { if (isWebLane) wc.inspectElement(x, y); },
    };
    return (name, value) => {
      if (!wc.isDestroyed() && handlers[name]) handlers[name](value);
    };
  }

  return { checks, performer };
}

module.exports = { createPageActions, mediaScript, safeFileName };
