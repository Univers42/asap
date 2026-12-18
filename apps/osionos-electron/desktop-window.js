"use strict";
// The main window's title bar: which buttons it has, their IPC, and the state it is told about.
// WHY the maximize toggle is ours: on macOS a frameless window's isMaximized() stays false after
// maximize() (measured on the Mac 2026-12-11, Electron 44.8, CI build 48806405175:
// the second click maximized again instead of restoring), so a window that fills its display's
// work area also counts as maximized, and it is restored to the bounds saved before maximizing.

const restoreBounds = new WeakMap();

function fillsWorkArea(bounds, area) {
  return bounds.x === area.x && bounds.y === area.y && bounds.width === area.width && bounds.height === area.height;
}

// Caveat: a window the user dragged to exactly the work area by hand reads as maximized, so the
// button restores it (to the saved bounds, or the default size centered) instead of doing nothing.
// WHY 0.9: on a display smaller than the default size the window opens filling the work area, and
// restoring to the default clamped to that area changed nothing (CI run 48815226564, 1024x768).
function toggleMaximize(win, workArea, defaultSize = { width: 1280, height: 832 }) {
  const bounds = win.getBounds();
  if (!win.isMaximized() && !fillsWorkArea(bounds, workArea)) {
    restoreBounds.set(win, bounds);
    win.maximize();
    return "maximized";
  }
  if (win.isMaximized()) win.unmaximize();
  if (fillsWorkArea(win.getBounds(), workArea)) {
    const width = Math.min(defaultSize.width, Math.round(workArea.width * 0.9));
    const height = Math.min(defaultSize.height, Math.round(workArea.height * 0.9));
    const centered = { x: workArea.x + Math.round((workArea.width - width) / 2), y: workArea.y + Math.round((workArea.height - height) / 2), width, height };
    win.setBounds(restoreBounds.get(win) || centered);
  }
  restoreBounds.delete(win);
  return "restored";
}

function isMaximizedLike(win, workArea) {
  return win.isMaximized() || win.isFullScreen() || fillsWorkArea(win.getBounds(), workArea);
}

// macOS keeps the system's own close / minimize / zoom buttons (the owner's ask, 2026-12-11), drawn
// over the app's 40 px top bar; the other systems have no such corner, so the bar draws its own.
// WHY x 12, y 12: the buttons are 16 px tall, 23 px apart (read through Accessibility on macOS 27.2.1,
// 2026-12-11), so y 12 centers them in the bar; x equals y, as in the system's own toolbar windows.
function titleBarOptions(platform) {
  return platform === "darwin" ? { titleBarStyle: "hidden", trafficLightPosition: { x: 12, y: 12 } } : { frame: false };
}
const hasNativeButtons = (platform) => titleBarOptions(platform).frame !== false;

// Where the system's buttons go for a bar barHeight points tall (CSS height × zoom): centered in
// it, since themes set the bar from 36 to 49 px and zoom scales it while the buttons never scale.
// null for a height the page could not have measured, so a bad message moves nothing.
const BUTTON_SIZE = 16;
function buttonPosition(barHeight) {
  if (typeof barHeight !== "number" || !Number.isFinite(barHeight) || barHeight <= 0 || barHeight > 400) return null;
  return { x: 12, y: Math.max(0, Math.round((barHeight - BUTTON_SIZE) / 2)) };
}

// Sends read() to the title bar on each change, and again after every page load (a reloaded page
// has forgotten it). Returns the unsubscribe function.
function reportState(win, events, read, send) {
  let last = null;
  const update = (force) => {
    if (win.isDestroyed()) return;
    const now = read();
    if (now === last && !force) return;
    last = now;
    send(now);
  };
  const onChange = () => update(false);
  const onLoad = () => update(true);
  for (const name of events) win.on(name, onChange);
  win.webContents.on("did-finish-load", onLoad);
  return () => {
    for (const name of events) win.removeListener(name, onChange);
    win.webContents.removeListener("did-finish-load", onLoad);
  };
}

// The maximized state is the toggle's own reading of it, so the button shows maximize or restore.
function reportMaximized(win, areaOf, send) {
  return reportState(win, ["maximize", "unmaximize", "resize", "enter-full-screen", "leave-full-screen"], () => isMaximizedLike(win, areaOf(win)), send);
}

// In full screen macOS hides its buttons, so the bar takes their corner back.
function reportFullScreen(win, send) {
  return reportState(win, ["enter-full-screen", "leave-full-screen"], () => win.isFullScreen(), send);
}

// The title bar's IPC, registered once so a second window cannot double-register. allowed(event)
// is the C12 sender check: only the main window's top frame drives the window. current() is the
// main window, or null once it is closed. glass, the see-through mode, is handed only that window.
function registerWindowIpc(ipcMain, { allowed, current, workAreaOf, glass }) {
  const guarded = (refused, act) => (event, ...args) => {
    const win = current();
    return win && allowed(event) ? act(win, ...args) : refused;
  };
  ipcMain.on("win:minimize", guarded(undefined, (win) => { win.minimize(); }));
  ipcMain.on("win:toggle-maximize", guarded(undefined, (win) => { toggleMaximize(win, workAreaOf(win)); }));
  ipcMain.on("win:close", guarded(undefined, (win) => { win.close(); }));
  ipcMain.handle("win:is-maximized", guarded(false, (win) => isMaximizedLike(win, workAreaOf(win))));
  ipcMain.handle("win:is-fullscreen", guarded(false, (win) => win.isFullScreen()));
  ipcMain.on("win:place-buttons", guarded(undefined, (win, barHeight) => {
    const at = buttonPosition(barHeight);
    if (at && typeof win.setWindowButtonPosition === "function") win.setWindowButtonPosition(at);
  }));
  ipcMain.handle("win:glass-get", guarded("off", () => glass.get()));
  ipcMain.handle("win:glass-set", guarded({ ok: false, mode: "off" }, (win, mode) => glass.set(win, mode)));
}

module.exports = { toggleMaximize, fillsWorkArea, isMaximizedLike, titleBarOptions, hasNativeButtons, buttonPosition, reportMaximized, reportFullScreen, registerWindowIpc };
