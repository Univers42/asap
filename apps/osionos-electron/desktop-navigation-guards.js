"use strict";
// desktop-navigation-guards.js: what a page in the app may open, and where it may go.
// WHY: a window-open request does not say which frame asked (Electron 44 gives url, frameName,
// features, disposition, referrer and postBody), so a page of someone else's framed inside the
// app could open this machine's IDE page as a window, or send a private address to the system
// browser, exactly as the app's own page does (measured 2026-12-16,
// test/smoke/widget-frames-smoke.cjs). The app's own top frame therefore says what it is about
// to open, over IPC, and only what it named gets what a framed page must not have (ruling
// apps-os AO69 to AO72).
const { isMachineWindowUrl, isExternalHttpUrl, isAppPageUrl, isAllowedSubframeUrl, createExternalOpenThrottle, openedByTopFrame } = require("./desktop-guards");

// A machine window (/machine, C23) is this machine's own IDE page, opened as a child window so
// the app can hand it a session through window.opener. Its inherited preload is inert there:
// win:* is accepted from the main window's top frame alone (C12).
const MACHINE_WINDOW = { width: 1400, height: 900, frame: true, autoHideMenuBar: true, backgroundColor: "#ffffff" };
const OPEN_INTENTS = Object.freeze({ ms: 5000, limit: 32, urlLength: 4096 });
const DENY = Object.freeze({ action: "deny" });

/**
 * What the app's top frame said it is about to open: each URL once, for a few seconds.
 * Caveat: inside those seconds a framed page that asks for the very same URL takes the turn.
 * It gains nothing: a machine window it opens is closed (it is not the top frame's, see
 * desktop-widget-frames.js) and an outside link is the one the owner was opening; the owner's
 * own click then does nothing and has to be made again.
 */
function createOpenIntents({ now = Date.now, ms = OPEN_INTENTS.ms, limit = OPEN_INTENTS.limit } = {}) {
  const until = new Map();
  return {
    grant(url) {
      for (const [known, end] of until) if (end <= now()) until.delete(known);
      until.delete(url);
      if (until.size >= limit) until.delete(until.keys().next().value);
      until.set(url, now() + ms);
    },
    take(url) {
      const end = until.get(url);
      until.delete(url);
      return end !== undefined && end > now();
    },
  };
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch { return ""; }
}

/** True when the frame that started a navigation is the top frame of the contents it happens in. */
function startedByOwnTop(event, contents) {
  try {
    return event.initiator != null && event.initiator.frameTreeNodeId === contents.mainFrame.frameTreeNodeId;
  } catch {
    return false;
  }
}

/**
 * One contents' guards. world: { shell, intents, mainContents(), remoteOrigin (null in the app's
 * own window), isSameOrigin, filesFrame, isPrivateHost(host) }.
 * - A window opens only for a machine page the top frame named. A form's POST opens nothing.
 * - An outside link goes to the system browser; one to a private address only when the top
 *   frame named it, or from a machine window, which is the owner's own IDE.
 * - The main frame never leaves its own pages: the Mail and Calendar buttons set location.href
 *   to an outside URL, which would strand the owner on a page with no titlebar.
 */
function guardContents(contents, world) {
  const { shell, intents, mainContents, remoteOrigin, isSameOrigin, filesFrame, isPrivateHost } = world;
  const remote = remoteOrigin !== null;
  const throttle = createExternalOpenThrottle();
  const isMachineWindow = () => !remote && openedByTopFrame(contents, mainContents());
  // The main window and a machine window hold the owner's own pages; any other window does not.
  const isOwnersWindow = () => contents === mainContents() || isMachineWindow();
  const isOwnPage = (url) => (remote ? isSameOrigin(url, remoteOrigin) : isAppPageUrl(url) || (isMachineWindow() && isMachineWindowUrl(url)));
  const mayLeave = (url, trusted) => isExternalHttpUrl(url) && (trusted || !isPrivateHost(hostOf(url)));
  contents.setWindowOpenHandler(({ url, postBody }) => {
    if (postBody) return DENY;
    const named = intents.take(url);
    if (!remote && named && isMachineWindowUrl(url)) return { action: "allow", overrideBrowserWindowOptions: MACHINE_WINDOW };
    if (mayLeave(url, named || isMachineWindow())) {
      if (throttle.allow()) shell.openExternal(url);
      else console.warn("window.open throttled for host " + hostOf(url));
    }
    return DENY;
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("will-navigate", (event, url) => {
    if (isOwnPage(url)) return;
    event.preventDefault();
    if (mayLeave(url, isOwnersWindow() && startedByOwnTop(event, contents))) shell.openExternal(url);
  });
  contents.on("will-frame-navigate", (details) => {
    const allowed = details.isMainFrame ? isOwnPage(details.url)
      : isAllowedSubframeUrl(details.url, { filesFrame: filesFrame && !remote }) || (remote && isSameOrigin(details.url, remoteOrigin));
    if (!allowed) details.preventDefault();
  });
}

/**
 * Guards every contents the app creates (per-window wiring missed child windows) and takes the
 * top frame's word for what it opens. deps: { app, ipcMain, shell, allowed(event) (the main
 * window's top frame, C12), skip(contents) (a lane with guards of its own), remoteOriginOf(contents),
 * mainContents(), isSameOrigin, filesFrame, isPrivateHost }.
 */
function guardEveryContents({ app, ipcMain, allowed, skip, remoteOriginOf, ...world }) {
  const intents = createOpenIntents();
  // Synchronous on purpose: the page opens right after asking, and only a reply that has come
  // back proves the word arrived before the window-open request does.
  ipcMain.on("win:will-open", (event, url) => {
    const named = allowed(event) && typeof url === "string" && url.length <= OPEN_INTENTS.urlLength && isExternalHttpUrl(url);
    if (named) intents.grant(url);
    event.returnValue = named;
  });
  app.on("web-contents-created", (_event, contents) => {
    if (!skip(contents)) guardContents(contents, { ...world, intents, remoteOrigin: remoteOriginOf(contents) });
  });
  return intents;
}

module.exports = { guardEveryContents, guardContents, createOpenIntents, OPEN_INTENTS, MACHINE_WINDOW };
