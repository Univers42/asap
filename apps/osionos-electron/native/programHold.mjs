// Holding a program's window in a container main's own X connection owns, and giving it back
// (devil ruling S9 PP5, PP7c2, PP4): the only code that reparents. A hold is all or nothing: any
// step that fails is undone, and the program is left mapped on the desktop.
//
// The container is a borderless root-level top-level kept above ASAP (WM_TRANSIENT_FOR), never a
// child of ASAP's window: a crash of ASAP destroys its window and everything inside it, while the
// save-set gives a container's program back to the desktop (kill -9 of ASAP, 2026-12-17: kate kept
// its unsaved text).

import { EVENT_MASK } from "./x11Wire.mjs";
import { WM_CLASS, WM_TRANSIENT_FOR } from "./programWindow.mjs";

const XA_WINDOW = 33;
const XA_CARDINAL = 6;
const XA_ATOM = 4;
const XA_STRING = 31;
const CONTAINER_CLASS = Buffer.from("asap-program\0ASAP\0", "latin1");
const clampExtent = (n) => (Number.isInteger(n) ? Math.min(Math.max(n, 0), 64) : 0);
const quietly = (p) => p.catch(() => undefined);

async function frameExtents(x11, atoms, window) {
  // An absent property reads as empty; an X error here means the window is gone, and fails the hold.
  const ext = (await x11.getProperty(window, atoms._GTK_FRAME_EXTENTS, XA_CARDINAL)).values;
  return { left: clampExtent(ext[0]), right: clampExtent(ext[1]), top: clampExtent(ext[2]), bottom: clampExtent(ext[3]) };
}

async function makeContainer(x11, atoms, { host, ownPid }) {
  const box = await x11.createWindow({ parent: x11.root, x: 0, y: 0, width: 1, height: 1, eventMask: EVENT_MASK.focus });
  try {
    await x11.changeProperty(box, WM_TRANSIENT_FOR, XA_WINDOW, [host]);
    await x11.changeProperty(box, atoms._MOTIF_WM_HINTS, atoms._MOTIF_WM_HINTS, [2, 0, 0, 0, 0]);
    // PP7e: KWin's switcher offers a dialog, and its second step activated the container (0/5 host on
    // kwin_x11, test/realwm pp7e); skip-switcher keeps it out. Not a utility: KWin hides a utility
    // 200 ms after its main window stops being active, which blanked the pane behind any other window.
    await x11.changeProperty(box, atoms._NET_WM_STATE, XA_ATOM, [
      atoms._NET_WM_STATE_SKIP_TASKBAR, atoms._NET_WM_STATE_SKIP_PAGER, atoms._KDE_NET_WM_STATE_SKIP_SWITCHER,
    ]);
    await x11.changeProperty(box, atoms._NET_WM_WINDOW_TYPE, XA_ATOM, [atoms._NET_WM_WINDOW_TYPE_DIALOG]);
    await x11.changeProperty(box, atoms._NET_WM_PID, XA_CARDINAL, [ownPid]);
    await x11.changeProperty(box, WM_CLASS, XA_STRING, CONTAINER_CLASS);
    // PP7c2: a time of 0 tells the window manager never to give the container the keyboard when it maps.
    await x11.changeProperty(box, atoms._NET_WM_USER_TIME, XA_CARDINAL, [0]);
    return box;
  } catch (error) {
    await quietly(x11.destroyWindow(box));
    throw error;
  }
}

/** Holds `window` in a new container; resolves `{ box, extents }`, or rejects with the program
 *  back where it was: mapped, outside any container, its events no longer watched. */
export async function holdWindow(x11, atoms, { window, host, ownPid }) {
  const done = { watched: false, saved: false, moved: false };
  let box = 0;
  let origin = { x: 0, y: 0 };
  try {
    // PP5: watched before the reparent, so a destroy during the hold is never missed.
    await x11.changeWindowAttributes(window, { eventMask: EVENT_MASK.structure });
    done.watched = true;
    const extents = await frameExtents(x11, atoms, window);
    box = await makeContainer(x11, atoms, { host, ownPid });
    origin = await x11.translateCoordinates(window, x11.root);
    // PP2: to the root, because a window manager frames the container and destroys that frame with it.
    await x11.changeSaveSet(window, true, { root: true });
    done.saved = true;
    await x11.reparentWindow(window, box, -extents.left, -extents.top);
    done.moved = true;
    await x11.mapWindow(window);
    return { box, extents };
  } catch (error) {
    if (done.moved) await quietly(x11.reparentWindow(window, x11.root, origin.x, origin.y));
    if (done.saved) await quietly(x11.changeSaveSet(window, false));
    if (done.watched) await quietly(x11.changeWindowAttributes(window, { eventMask: 0 }));
    if (box) await quietly(x11.destroyWindow(box));
    await quietly(x11.mapWindow(window));
    throw error;
  }
}

/** Gives the window back to the desktop where its container stands. A mapped window is reparented
 *  still mapped: the server unmaps it and maps it again at the root in that one request, so the
 *  window manager sees a map request and frames it again, and main dying between two requests never
 *  leaves it unmapped inside the container (KWin, which frames the container, destroyed such a
 *  window with the frame: kate gone 5 of 10, 2026-12-17). The window leaves the save-set only once
 *  mapped, or the server would not map it on a death after the reparent (PP2, 3 of 12 on KWin). */
export async function releaseWindow(x11, { window, box }) {
  const at = await x11.translateCoordinates(box, x11.root).catch(() => ({ x: 0, y: 0 }));
  await quietly(x11.changeWindowAttributes(window, { eventMask: 0 }));
  await quietly(x11.reparentWindow(window, x11.root, at.x, at.y));
  await quietly(x11.mapWindow(window));
  await quietly(x11.changeSaveSet(window, false));
  await quietly(x11.destroyWindow(box));
}
