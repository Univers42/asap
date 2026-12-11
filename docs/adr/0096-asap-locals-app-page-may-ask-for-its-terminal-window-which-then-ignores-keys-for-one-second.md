# 0096. ASAP Local's app page may ask the main process to open its terminal window, which then ignores keys for one second

- Status: superseded by 0097 (2026-12-11): the terminal moved from its own window into the main window's panel. TO1, TO3, TO5 (the page has `showTerminal` and no `pty`), TO6 and the spirit of TO9 are kept. TO2 is carried as TP4, TO4 as TP7, TO7 as TP11 and TO8 as TP13. Was: accepted (2026-12-11). devil: PROCEED-WITH-CONDITIONS TO1–TO9. Amends F14 T3 (ADR 0092, the `ide`/`pty`/`fs` row); T1, T2, T4–T7 unchanged.
- Date: 2026-12-11
- Deciders: devil (ruling); owner of apps/osionos-electron (lives with it).

## Context

- Before this decision only a global key opened the terminal (`globalShortcut.register` in `apps/osionos-electron/main.js`). If another program holds the key, `register` fails and the terminal has no way in.
- `globalShortcut` covers the whole system. It shadows the editor's own ⌘⇧X strike chord (`apps/osionos/app/src/widgets/top-bar/model/usePalette.ts:79`).
- `open()` focuses a window that already exists (`desktop-terminal-window.js:14`). The shell has the owner's full rights and starts in their home folder (ADR 0092:26, `desktop-pty.js:125`).
- `senderAllowed` accepts only the main window's top frame on `app://osionos/` or `/index.html` (`desktop-guards.js:112-126`). Sub-frames, embeds and machine windows fail it.
- In FILES, the app page's CSP is enforced with `script-src 'self' 'wasm-unsafe-eval'` plus hashes (`desktop-guards.js:17-21,179-198`). Hostile `.omd` text therefore cannot run script. A compromised dependency in the renderer can.
- No desktop file sets `setPermissionRequestHandler` (rg returned nothing), so Electron's default grants clipboard writes to the page.
- Unknown when this was written: whether shells on Windows (PowerShell/cmd through ConPTY) honour bracketed paste. Whether VS Code's multi-line paste warning is active on `app://terminal`. Whether Linux window managers honour `focus()` the same way.

## Decision

A new `terminal:open` IPC calls the same `open()` as the shortcut, guarded by TO1–TO3. Every open or focus that this IPC causes starts a 1000 ms window in which the main process drops keyboard input to the terminal (TO4). The page still holds no pty and cannot read or type in the terminal.

The attack this blocks is keyjacking. A script in the page writes `cmd\n` to the clipboard, sees Ctrl go down, and raises the terminal. The V key and the paste then land in a shell that has the owner's full rights.

## Alternatives considered

- **Keep T3 (key only)**: there is no way in when the key is taken, and the key shadows strike (`usePalette.ts:79`).
- **User-gesture check**: IPC carries no user activation, and `before-input-event` is keyboard-only. A preload `navigator.userActivation` check passes on every keydown the owner types in the page, which is exactly when the paste attack happens. It looks like protection and stops nothing.
- **Rate limit**: TO3 already allows only one raise per return of the owner to the main window. A rate limit adds nothing beyond that.
- **`showInactive` (never give focus)**: a stronger fix, but its focus behaviour on Linux window managers is unverified and it costs a click. It is acceptable in place of TO4 only if a smoke proves `getFocusedWindow() === mainWindow` after the IPC on all three OSes.

## Consequences

Conditions (the acceptance criteria):

- **TO1**: the `terminal:open` listener is registered only when `terminalWindow` is non-null, which means FILES with no remote profile (`main.js:147-148`).
- **TO2**: the handler reads no argument and sends no reply. It calls `open()` only if `senderAllowed(event, mainWindow && mainWindow.webContents)` passes. Unit tests must cover sub-frame, child window, terminal window, remote origin and null mainWindow (all rejected) and the top frame (accepted).
- **TO3**: the handler acts only while `mainWindow.isFocused()` is true.
- **TO4**: for ≥1000 ms after an IPC-initiated open or focus, `before-input-event` on the terminal's webContents prevents every key event. The shortcut path does not start this window. A test with an injected clock checks +100 ms (dropped), +1100 ms (passes) and the shortcut at +0 (passes). The code carries a `Caveat:` line: a paste retried after the window still lands.
- **TO5**: `openTerminal` is exposed only under preload.js's `filesEdition` (`preload.js:44`), and `pty` stays absent.
- **TO6**: renderer call sites are limited to the Terminal menu and dock onClick handlers, pinned by a source test with an exact count. No message, URL, palette-text or `.omd` path reaches them.
- **TO7**: `test/terminal-window.test.js:56-61` is amended, not deleted, to require exactly two openers: the shortcut and the guarded handler.
- **TO8**: a packaged smoke on Linux, macOS and Windows opens the terminal through the bridge and gets an answer from the shell. `osionosDesktop.pty` is undefined, and `pty:create` from the main window is refused.
- **TO9**: the same commit updates ADR 0092:26, `desktop-terminal-window.js:1-3`, `desktop-pty.js:22-23`, `main.js:145-146,256` and `WorkbenchDock.tsx:92-93`.

Residual risk: a paste retried more than 1 s later still lands. So does a shell without bracketed paste (Windows, not verified).

## How the conditions are met

- **TO1–TO4, TO7**: `openFromAppHandler` and `createTerminalWindow` in `desktop-terminal-window.js`, registered in `main.js`; `test/terminal-window.test.js` covers the refused senders, the focus rule, the injected clock and the two openers.
- **TO5**: `preload.js` exposes `openTerminal` only under `filesEdition`.
- **TO6**: `apps/osionos/app/tests/canvas/terminal-window-openers.test.ts` counts the callers: the Terminal menu's "New Terminal" and the dock's "Open terminal" button.
- **TO8**: `test/smoke/files-smoke.mjs` asks through the bridge in the tour of each system, then `terminal-window-check.mjs` types a command and waits for the shell's answer; the same smoke asserts `osionosDesktop.pty` is undefined. The page has no way to send `pty:create` (no `ipcRenderer`, no `pty` on the bridge), so that clause is the unit test "T4: pty:create from the app's window is refused" in `test/terminal-window.test.js`, not a smoke.
- Measured on Linux (Xvfb, no window manager, 2026-12-11): the request opens `app://terminal/index.html` while the app's page has the focus. The smoke prints the page's focus state when the window does not open, because TO3 refuses an unfocused window and a runner may not give one.
