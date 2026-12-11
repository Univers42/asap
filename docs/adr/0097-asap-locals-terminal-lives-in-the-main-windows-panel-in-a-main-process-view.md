# 0097. ASAP Local's terminal lives in the main window's panel, in a main-process view, and the app page still holds no pty

- Status: accepted (2026-12-11). devil: PROCEED-WITH-CONDITIONS TP1–TP16 (option C); option A BLOCK, option B BLOCK as worded. Supersedes ADR 0096. Amends ADR 0092:26.
- Date: 2026-12-11
- Deciders: devil (ruling); owner of apps/osionos-electron (lives with it).

## Context

- The owner wants the shell inside the main window's bottom panel, on the Terminal tab, with no separate window and no extra verification step.
- Under F14 T1 the FILES edition's page holds no pty. A compromised renderer dependency can read and write workspace files and attached-database rows, but it cannot run a command as the owner. Its only route to the shell is a keystroke race, and the 1000 ms key drop of ADR 0096 TO4 stops it.
- The FULL edition keeps the pty in the page (`preload.js` `localPtyApi`, `ptyPortRouter.ts`). It accepted that on 2026-10-31, before ADR 0094 sealed the database credentials and the AI key in the main process. Being consistent with FULL is not a safety argument.
- The page renders hostile input (markdown, mermaid, katex, SQL rows, AI output) in-process. The enforced CSP stops that input from running script. A compromised dependency can still run script.
- Electron 44.8.0 ships `WebContentsView`. No desktop file used it, `BrowserView`, or `nodeIntegrationInSubFrames` before this decision.

## Decision

A `WebContentsView` that the main process owns loads `app://terminal/index.html` with `terminal-preload.js` (`contextIsolation`, `sandbox`, no node integration). It sits over a placeholder in the panel. The page gains two channels, `terminal:place` (a rect, or `null` to hide) and `terminal:show`. Both are guarded by the main window's top-frame check, carry nothing the shell reads, and get no reply. The pty broker still accepts `pty:create` only from the view's own top frame on `app://terminal`. The separate terminal window, its global Ctrl/Cmd+Shift+X shortcut and `openFromAppHandler` are removed.

Focus enters the view in three ways only:

1. a native click on it;
2. Ctrl+\` handled in the main window's `before-input-event` (trusted input) while the view is shown;
3. `terminal:show` while the main window is focused.

For 1000 ms after a page-driven change (a show, a place that moves the view or makes it visible, an IPC-initiated focus), the main process drops every key sent to the view.

## Alternatives considered

- **A: the FULL pty API in the FILES page** (BLOCK). A renderer compromise would become silent, persistent code execution as the owner, plus a keylogger on every shell (including `sudo`/`ssh` passwords), plus a reader for the sealed secrets (ADR 0094:10,30). Every later page feature would be one `write()` away from the shell. Recorded in `.out-of-scope/pty-in-asap-local-app-page.md`.
- **B: an `app://terminal` iframe in the panel** (BLOCK as worded). Either the page routes the ports, which is A again, or `nodeIntegrationInSubFrames` runs the terminal preload in every embed sub-frame. The page can also call `iframe.focus()` without any main-process event, so the key hold has nothing to start from.
- **Keep the separate window** (ADR 0096). This is refused by the owner's requirement. It is not safer than C: C keeps every boundary the window had.

## Consequences

Conditions (the acceptance criteria; P = `node --test` without electron, S = packaged smoke per OS):

- **TP1 (P)**: the view exists only in FILES with no remote profile. FULL and remote profiles are unchanged.
- **TP2 (P)**: the view is a `WebContentsView` with `terminal-preload.js`, `contextIsolation`, `sandbox: true` and `nodeIntegration: false`. It loads only `app://terminal/index.html` under the top-level terminal CSP. Navigation is refused and window opens are denied.
- **TP3 (P)**: the broker keeps `senderAllowed(event, view.webContents, "terminal")`. `osionosDesktop.pty` is undefined in FILES. `pty:create`/`pty:kill` from the main window are refused.
- **TP4 (P)**: `terminal:place` and `terminal:show` are the page's only terminal channels. Both are guarded by `senderAllowed(event, mainWindow.webContents)` and both send no reply. A sub-frame, a child window, the view itself, a remote origin and a null main window are rejected.
- **TP5 (P)**: bounds are validated in main. They are converted to integer DIP, clamped inside `getContentBounds()`, and hidden below 120×60. NaN, negative, out-of-window and non-object values hide the view.
- **TP6 (P)**: focus has only the three paths above. A source test pins the `.focus(` call sites in the view module.
- **TP7 (P)**: the 1000 ms key hold covers every page-driven change. The trusted chord does not start it. A `Caveat:` names what it misses: a paste retried after 1 s, a mouse paste (including Linux middle-click PRIMARY), and cmd.exe without bracketed paste.
- **TP8 (P)**: the page sends no theme as code. Fields other than the rect are ignored.
- **TP9 (P)**: shells belong to the view's webContents. Its navigation, crash or destruction ends them. Closing the main window destroys the view. Reloading the app page does not end shells.
- **TP10 (P)**: no `globalShortcut` is registered for the terminal.
- **TP11 (P)**: the separate window, `openFromAppHandler` and `TerminalWindowHint` are removed.
- **TP12 (renderer)**: the dock renders a placeholder that reports its rect at most once per animation frame. It sends `null` when an overlay is open or the tab is inactive. A source test pins the `placeTerminal`/`showTerminal` call sites.
- **TP13 (S)**: clicking the Terminal tab gives a prompt in the panel with one window. A typed command is answered. `osionosDesktop.pty === undefined`. This replaces ADR 0096 TO8.
- **TP14 (S)**: page script alone cannot focus the view for 5 s unless it sent `terminal:show` while the main window was focused. Keys within 1000 ms of that show are dropped.
- **TP15 (S)**: an overlay screenshot pair. At 125 % zoom and on HiDPI, the view matches the placeholder within 1 DIP.
- **TP16**: this ADR, ADR 0096 superseded, the ADR 0092:26 row amended, and the out-of-scope record.

From ADR 0096: TO1, TO3, TO5 (the page has `showTerminal` and no `pty`), TO6 and the spirit of TO9 are kept. TO2 is carried as TP4, TO4 as TP7, TO7 as TP11 and TO8 as TP13.

Residual risk: a paste retried more than 1 s after a page-driven change still lands, and so does a mouse paste. Windows ConPTY bracketed paste is unverified (U6). Measured on Linux (spike, 2026-12-11): page script could not move focus into the view (U1, 20/20), and DOM overlays draw under the view (U4), so hiding on overlay is required. macOS focus behaviour is unmeasured, because the screen was locked. Windows is unmeasured.

## How the conditions are met

- **TP1, TP3, TP10, TP11**: `apps/osionos-electron/main.js` (`TERMINAL_VIEW`, broker `mainContents`, `terminal:place`/`terminal:show` registration) and `preload.js` (`placeTerminal`/`showTerminal` under `filesEdition`). Pinned by `test/terminal-window.test.js`.
- **TP2, TP4–TP9**: `apps/osionos-electron/desktop-terminal-view.js` (`createTerminalView`, `toViewBounds`, `KEY_HOLD_MS`). Covered by `test/terminal-view.test.js` with a fake view and an injected clock.
