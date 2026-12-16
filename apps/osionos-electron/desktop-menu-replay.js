"use strict";
// asap #241: on X11/GTK a right press made while a native menu is open only closes that menu. The page
// then gets the release alone. Measured with Electron 44.8.0 on Xvfb on 2026-12-16: menu-will-close,
// then a right mouseUp 2-6 ms later at the new point, with no mouseDown and no context-menu. So a
// second right-click needed a third. Replaying the press where it landed opens the next menu there,
// which is what macOS and VS Code do.
// Caveat: what triggers a replay is a right release, with no right press since the menu showed,
// arriving within REPLAY_MS after the close. A right button held outside the window and released
// inside it in that window would also open a menu. If a platform sends the release before the close,
// nothing is replayed and the old two-click behaviour stays. Windows is not measured (#250).
// A press over a cross-site files frame never reaches input-event (measured 2026-12-16): that frame
// gets the lone release and replays it itself (osionos nativeRowMenu.ts, replayLoneRightRelease).
const REPLAY_MS = 500;

/** The webContents a press on `win` can land in: its own and its child views'. */
function windowContents(win) {
  if (!win || win.isDestroyed()) return [];
  const views = win.contentView?.children ?? [];
  return [win.webContents, ...views.map((view) => view.webContents)].filter((wc) => wc && !wc.isDestroyed());
}

/** Arm `menu` before its popup(); `contents()` lists the webContents to watch while it is open. */
function replayClosingRightPress(menu, contents, { windowMs = REPLAY_MS, setTimer = setTimeout } = {}) {
  const watched = [];
  let pressed = false;
  let closed = false;
  const stop = () => {
    for (const [wc, listener] of watched.splice(0)) if (!wc.isDestroyed()) wc.off("input-event", listener);
  };
  const replay = (wc, { x, y }) => {
    stop();
    for (const type of ["mouseDown", "mouseUp"]) wc.sendInputEvent({ type, button: "right", x, y, clickCount: 1 });
  };
  menu.once("menu-will-show", () => {
    for (const wc of contents()) {
      const listener = (_event, input) => {
        if (input.button !== "right") return;
        if (input.type === "mouseDown") pressed = true;
        else if (input.type === "mouseUp" && closed && !pressed) replay(wc, input);
      };
      wc.on("input-event", listener);
      watched.push([wc, listener]);
    }
  });
  menu.once("menu-will-close", () => {
    closed = true;
    setTimer(stop, windowMs);
  });
}

module.exports = { replayClosingRightPress, windowContents, REPLAY_MS };
