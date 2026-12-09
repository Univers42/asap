"use strict";
// main's own shortcuts: reload, back to the app home, zoom. ADR 0039 (T9): when the terminal
// frame has focus they belong to the shell (Ctrl+R is bash's reverse search, Ctrl+_ readline's
// undo, and a reload would kill every shell). Pure, so `node --test` runs it without Electron.

// Node's URL gives a custom scheme the origin "null", so the origin is compared by its parts.
function isTerminalFrameUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === "app:" && u.host === "terminal";
  } catch {
    return false;
  }
}

function appKeyAction(input, focusedFrameUrl) {
  if (input.type !== "keyDown" || isTerminalFrameUrl(focusedFrameUrl)) return null;
  const withModifier = input.control || input.meta;
  if (input.key === "F5" || (withModifier && /^r$/i.test(input.key))) return "reload";
  if (withModifier && input.shift && /^h$/i.test(input.key)) return "home";
  if (!withModifier) return null;
  if (input.key === "=" || input.key === "+" || input.code === "Equal" || input.code === "NumpadAdd") return "zoomIn";
  if (input.key === "-" || input.key === "_" || input.code === "Minus" || input.code === "NumpadSubtract") return "zoomOut";
  if (input.key === "0") return "zoomReset";
  return null;
}

// Wires the app keys and Ctrl + wheel zoom on one window; home() is the URL Ctrl/Cmd+Shift+H loads.
function wireWindowKeys(wc, home) {
  // Zoom — wired explicitly (Tauri's zoomHotkeysEnabled has no Electron equivalent).
  const clamp = (z) => Math.max(-3, Math.min(6, z));
  // Reload (F5, Ctrl/Cmd+R), back to home (Ctrl/Cmd+Shift+H) and zoom (Ctrl/Cmd + = - 0), except
  // while the terminal frame has focus: those keys are the shell's (ADR 0039, T9).
  const keyActions = {
    reload: () => wc.reload(),
    home: () => wc.loadURL(home()),
    zoomIn: () => wc.setZoomLevel(clamp(wc.getZoomLevel() + 0.5)),
    zoomOut: () => wc.setZoomLevel(clamp(wc.getZoomLevel() - 0.5)),
    zoomReset: () => wc.setZoomLevel(0),
  };
  wc.on("before-input-event", (event, input) => {
    const action = appKeyAction(input, wc.focusedFrame && wc.focusedFrame.url);
    if (!action) return;
    keyActions[action]();
    event.preventDefault();
  });
  // Ctrl + mouse-wheel: Chromium emits zoom-changed (no custom wheel listener,
  // so this can't slow scrolling back down).
  wc.on("zoom-changed", (_event, dir) => {
    wc.setZoomLevel(clamp(wc.getZoomLevel() + (dir === "in" ? 0.5 : -0.5)));
  });
}

module.exports = { appKeyAction, wireWindowKeys };
