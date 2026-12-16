"use strict";
// The guards on one web tab's view (ADR 0111). main.js's app-wide handlers are written for the
// app's own pages and skip this view, so everything a browsed page can try to leave by is
// answered here: window.open, every navigation and redirect, certificates, webviews, focus.

const { isBrowsableUrl } = require("./desktop-browser-url");
const { sameToken } = require("./desktop-browser-preview");
const { historyUrl } = require("./desktop-browsing-history");
const { isRetryable } = require("./desktop-browser-retry");

// about:srcdoc and data: frames have no origin of their own to reach the owner's network with,
// and BM1 still filters each request such a frame makes.
const INERT_FRAME = /^(?:about:blank|about:srcdoc|data:|blob:https?:)/iu;
const CHORDS = { KeyL: "address", KeyK: "launcher", KeyW: "close-tab" };
const ABORTED = -3;
// ERR_BLOCKED_BY_CLIENT: our own request filter cancelled the load and already said why.
const BLOCKED_BY_CLIENT = -20;
// Chromium's net error list keeps -200 to -299 for certificate errors. A refused certificate ends
// as a failed load, which would otherwise replace the reason the owner needs to read.
const isCertificateError = (code) => code <= -200 && code > -300;

const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
};

// BM2, by the partition's own-network predicate (desktop-browser-network.js), never by resolution:
// the navigation events are synchronous. Caveat: a public name that resolves to a private address
// passes here; BM1 then cancels that main frame and every subresource it asks of the LAN.
function moveAllowed(from, to, isOwnNetwork) {
  if (!isBrowsableUrl(to)) return false;
  return isOwnNetwork(hostOf(from)) || !isOwnNetwork(hostOf(to));
}

const subframeAllowed = (url) => isBrowsableUrl(url) || INERT_FRAME.test(url);
// LP18: Chromium's PDF viewer, only inside a page this tab may show; no other extension is admitted.
const PDF_VIEWER = "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/";

// LP15: a preview URL is admitted only from a page that already holds the same token, so an https
// page that learned the token can neither move to it nor frame it. The viewer nests its own plugin
// frame (chrome-extension://<viewer>/<uuid>), so the page judged is the first one above the viewer.
function frameAllowed(event, committed) {
  if (subframeAllowed(event.url) || sameToken(committed, event.url)) return true;
  if (!String(event.url).startsWith(PDF_VIEWER)) return false;
  try {
    let page = event.frame && event.frame.parent;
    while (page && String(page.url).startsWith(PDF_VIEWER)) page = page.parent;
    return Boolean(page) && (isBrowsableUrl(page.url) || sameToken(committed, page.url));
  } catch {
    return false;
  }
}

function chordOf(input, platform) {
  if (input.type !== "keyDown" || input.alt || input.shift) return null;
  const mac = platform === "darwin";
  const held = mac ? input.meta && !input.control : input.control && !input.meta;
  return held ? CHORDS[input.code] || null : null;
}

const refusal = (url) => ({ kind: "blocked", detail: isBrowsableUrl(url) ? "private-address" : "scheme" });

// The frame that asked for the move speaks for it, so a public frame inside a LAN page cannot move
// the tab there; a destroyed initiator is unknown, and unknown counts as public.
function startedFrom(event, chainUrl) {
  if (!event.initiator) return chainUrl();
  try {
    return event.initiator.url;
  } catch {
    return null;
  }
}

// mayMove(from, to) is an app's own rule for a move (desktop-app-network.js); the web tab's is BM2.
function guardNavigation(wc, { chainUrl, advanceChain, isOwnNetwork, load, report, mayMove = (from, to) => moveAllowed(from, to, isOwnNetwork) }) {
  const judge = (event, from) => {
    const committed = wc.getURL();
    const allowed = event.isMainFrame === false
      ? frameAllowed(event, committed)
      : mayMove(from, event.url) || sameToken(committed, event.url);
    if (allowed) return true;
    event.preventDefault();
    if (event.isMainFrame !== false) report({ title: "", problem: refusal(event.url) });
    return false;
  };
  const judgeStarted = (event) => { judge(event, startedFrom(event, chainUrl)); };
  // A redirect has no initiator of its own: each hop is judged from the last, so the chain moves.
  const judgeRedirect = (event) => {
    if (judge(event, chainUrl()) && event.isMainFrame !== false) advanceChain(event.url);
  };
  // Caveat: a page that strips its referrer (rel=noreferrer) reads as public, so a LAN page's own
  // noreferrer link to its LAN is refused; the owner can still type the address.
  wc.setWindowOpenHandler(({ url, referrer }) => {
    if (mayMove((referrer && referrer.url) || "", url)) load(url);
    return { action: "deny" };
  });
  wc.on("will-navigate", judgeStarted);
  wc.on("will-redirect", judgeRedirect);
  wc.on("will-frame-navigate", judgeStarted);
  wc.on("will-attach-webview", (event) => event.preventDefault());
  wc.on("certificate-error", (event, _url, error, _certificate, callback) => {
    event.preventDefault();
    callback(false);
    report({ problem: { kind: "certificate", detail: String(error) } });
  });
}

function guardKeyboard(wc, { isShown, mainContents, onChord, platform, later = setImmediate }) {
  const focusMain = () => {
    const main = mainContents();
    if (main && !main.isDestroyed()) main.focus();
  };
  // WHY (spike U1c): a hidden view whose page calls focus() takes the keyboard anyway. So does
  // every load of an attached view, and there the keyboard given back inside the event returns to
  // the view at once (Electron 44.8.0, test/smoke/app-quiet-smoke.cjs): it is given back again one
  // turn later, unless the owner showed the view meanwhile.
  wc.on("focus", () => {
    if (isShown()) return;
    focusMain();
    later(() => { if (!isShown() && !wc.isDestroyed() && wc.isFocused()) focusMain(); });
  });
  wc.on("before-input-event", (event, input) => {
    const chord = chordOf(input, platform);
    if (!chord) return;
    event.preventDefault();
    focusMain();
    onChord(chord);
  });
}

// ADR 0114 LS10: a visit is a committed top-frame load the site answered below 400. An error page
// arrives as did-fail-load, never as did-navigate; historyUrl refuses a preview or an app page and
// strips the query, so a fragment move stays one visit. current is false while the tab shows a
// page that is not a visit, so neither its title nor its in-page moves are recorded.
function recordVisits(wc, history) {
  let current = null;
  const visit = () => {
    current = historyUrl(wc.getURL());
    if (current) history.visit(current);
  };
  wc.on("did-navigate", (_event, _url, code) => { if (code >= 400) current = false; else visit(); });
  wc.on("did-navigate-in-page", (_event, _url, isMainFrame) => { if (isMainFrame && current !== false && historyUrl(wc.getURL()) !== current) visit(); });
  wc.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => { if (isMainFrame && code !== ABORTED && code !== BLOCKED_BY_CLIENT) current = false; });
  wc.on("page-title-updated", () => { if (current) history.retitle(current, wc.getTitle()); });
}

function trackState(wc, { report, onCrash, history = null }) {
  wc.on("did-start-loading", () => report({ loading: true, problem: null }));
  wc.on("did-stop-loading", () => report({ loading: false, url: wc.getURL() }));
  wc.on("did-navigate", () => report({ url: wc.getURL() }));
  wc.on("did-navigate-in-page", (_event, _url, isMainFrame) => { if (isMainFrame) report({ url: wc.getURL() }); });
  wc.on("page-title-updated", () => report({ title: wc.getTitle() }));
  if (history) recordVisits(wc, history);
  wc.on("did-fail-load", (_event, code, description, _url, isMainFrame) => {
    if (!isMainFrame || code === ABORTED || code === BLOCKED_BY_CLIENT) return;
    // The page the tab showed before is gone, so its title must not label the failure.
    const detail = String(description);
    report({ title: "", problem: isCertificateError(code) ? { kind: "certificate", detail } : { kind: "failed", detail, code, retryable: isRetryable(wc, code) } });
  });
  wc.on("render-process-gone", (_event, details) => {
    report({ problem: { kind: "crashed", detail: String(details && details.reason) } });
    onCrash();
  });
}

// BM7: a site never picks the owner's bluetooth device, and never holds the tab open with a
// "leave this page?" prompt the owner cannot see behind the app.
function refusePrompts(wc) {
  wc.on("select-bluetooth-device", (event, _devices, callback) => {
    event.preventDefault();
    callback("");
  });
  wc.on("will-prevent-unload", (event) => event.preventDefault());
}

// AO12: a dialog asked by a view the owner is not looking at is answered "no" and never drawn; a
// shown view's dialog stays Electron's own.
// Caveat: Electron routes a page's dialog through its private "-run-dialog" event (44.8.0). Where a
// later Electron has no such listener, or more than one, this guard does nothing and a hidden
// page's dialog draws again: rerun test/smoke/app-quiet-smoke.cjs when Electron moves.
function silenceHiddenDialogs(wc, isShown) {
  const drawn = wc.listeners("-run-dialog");
  if (drawn.length !== 1) return;
  wc.removeAllListeners("-run-dialog");
  wc.on("-run-dialog", (info, answer) => (isShown() ? drawn[0].call(wc, info, answer) : answer(false, "")));
}

/** Every guard on a fresh view's webContents; the hooks are the tab's, so this file holds no state. */
function guardView(wc, hooks) {
  // BM8: a page learns no LAN address from a WebRTC candidate; only proxied UDP leaves.
  wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  guardNavigation(wc, hooks);
  guardKeyboard(wc, hooks);
  trackState(wc, hooks);
  refusePrompts(wc);
  if (hooks.silentWhenHidden) silenceHiddenDialogs(wc, hooks.isShown);
}

module.exports = { guardView, moveAllowed, chordOf };
