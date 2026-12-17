# 0129. Every web page gets a right-click menu that main builds and checks, as Firefox does

- Status: accepted (2026-12-17). devil: PROCEED-WITH-CONDITIONS WM1–WM12 (2026-12-17, `DRAFT-web-page-menu-ruling.md`).
- Amends 0111: BD15 (every download refused) and "what it does not do: downloads". A save the owner chooses in the menu is now admitted, once.
- Date: 2026-12-17
- Deciders: devil (ruling); the owner approved D1 (saves started from the menu) and D2 (Inspect) on 2026-12-17.

## Context

The owner right-clicked an image, a video, a link or text in a web tab and nothing happened.

Reproduced on the installed 0.6.105 with real X11 right-clicks on an isolated display:
- A page that draws its own menu works: its `contextmenu` fires, and when it calls `preventDefault` Electron sends main nothing.
- Every other right-click reaches main as `context-menu`.

Electron draws no menu of its own. The only `context-menu` handler on a web view was the preview menu from 0112. It was attached to every lane (web tab, app view, preview) and returned nothing for a page that was not the tab's own preview, so the web tab and the app views had no menu at all.

Measured 2026-12-17 on Electron 44.8.0 under xvfb, in a partition hardened like the web tab's (every permission refused). Spike: `scratchpad/spike/main.js`, reproduced as `test/smoke/page-menu-smoke.cjs`.

| Question | Result |
| --- | --- |
| Does a right-click give the page user activation? | Yes: `navigator.userActivation.isActive` in its `contextmenu` handler. |
| `frame.executeJavaScript(script, false)`: does `play()` run without a granted gesture? | Yes, `paused` becomes false. |
| `requestPictureInPicture()` with no granted gesture | Resolves; the next right-click reports `isShowingPictureInPicture: true`. |
| `getURLChain()[0]` after `wc.downloadURL(url)`, through a 302 | Equals `url`. |
| A page's own download of the same URL after the grant was spent | Refused. |
| `savePage(path, "HTMLComplete")` | Writes the page and its `_files` folder. |
| `inspectElement(x, y)` | DevTools opens on that view only. |
| An isolated world for a subframe | Not available: `WebFrameMain` has only `executeJavaScript(code, userGesture)`. |

## Decision

The menu follows Firefox's split (`nsContextMenu`):
- the page reports the context (Electron's `context-menu` params);
- main picks the items in Firefox's section order (`desktop-page-menu-sections.js`);
- every click runs main's own checks again (`desktop-page-actions.js`), as Firefox runs `urlSecurityCheck` before it opens or saves a page-supplied URL.

| Context | Items |
| --- | --- |
| link | Open Link in New Tab, Open Link in System Browser, Save Link As…, Copy Link Address, Copy Link Text |
| mailto: / tel: link | Copy Email Address / Copy Phone Number (nothing opens) |
| image | Open Image in New Tab, Save Image As…, Copy Image, Copy Image Address |
| video / audio | Play/Pause, Mute/Unmute, Loop, Show Controls, Picture-in-Picture, Playback Speed (0.5×–2×); Open … in New Tab, Save … As…, Copy … Address |
| editable | Undo, Redo, Cut, Copy, Paste, Paste as Plain Text, Delete, Select All |
| selection | Open Link in New Tab when the text is one http(s) address; Copy, Search the Web for "…" (the owner's own engine) |
| page | Back, Forward, Reload (Stop while loading), Save Page As…, Print…, Select All |
| inside a frame | This Frame: Reload Frame, Open Frame in New Tab, Copy Frame Address |
| web tab | Inspect |
| preview (0112) | its file items, as before (HL12) |

A site's own menu still wins.

The devil's conditions, each with the test that holds it:

| | Condition | Held by |
| --- | --- | --- |
| WM1 | `browser:open-link` sits behind C12. Main opens only a link it offered itself (a one-shot grant per source tab), so a forged call or a replay is refused. | `browser-page-menu-wiring.test.js`, `page-actions.test.js` |
| WM2 | A URL opens or saves only if BM2 `moveAllowed` passes from the clicked frame and from the top frame. A destroyed frame counts as public. | `page-actions.test.js` |
| WM3 | The opened link never joins the owner's network (`openUrl(…, admit = false)`). | `browser-page-menu-wiring.test.js` |
| WM4 | Only http(s) opens or saves. `javascript:`, `data:`, `file:`, `blob:`, `chrome-extension:` and the preview schemes are copy-only (and LP15 holds). | `page-actions.test.js` |
| WM5 | System Browser takes public http(s) only, through the external-open throttle. | `page-actions.test.js`, `host-fs-actions.test.js` (WB6) |
| WM6 | The one download admitted is the menu's own save: that view, the URL main asked for (the first of the chain), once, within 10 s. | `browser-page-menu-wiring.test.js`, `one-shot.test.js` |
| WM7 | The save dialog's default name is a bare file name. | `page-actions.test.js`, `browser-page-menu-wiring.test.js` |
| WM8 | The media command is a fixed script; `srcURL` enters only as a JSON literal; no gesture is granted; the result is ignored. | `page-actions.test.js` |
| WM9 | Save Page As writes only where the dialog said; a cancel writes nothing. | `page-menu.test.js` |
| WM10 | Inspect is on web tabs only; the web tab exists only in the hardened editions with the sandbox on (BD6). | `page-menu.test.js` |
| WM11 | An app's view saves nothing: its partition still refuses every download. | `page-menu.test.js` |
| WM12 | This ADR; every file at most 300 lines; `devil quality` green. | — |

**WM8 deviates from the ruling's "isolated world".** Electron 44 offers no isolated world for a subframe, so the script runs in the page's world. It carries nothing the page does not already hold, and main reads nothing back.

## Consequences

- The web tab gets the right-click menu a browser has, and so does every app view (without saves or Inspect).
- A page can still never add a host to the owner's network, start a download of its own, or choose where a file goes.

Caveats:
- A page that downloads the very URL the owner just chose to save, within 10 s, uses the owner's grant. The owner's own save is then refused, and the file still goes where the owner picks.
- A save shows no progress: a large video saves silently until it is done.
- A media element inside a shadow root, or with no source, is not found and the command does nothing. A site that draws its own player menu (most video sites) never reaches this menu anyway.

## What it does not do

No spelling suggestions (BD/BM keep spellcheck off). No bookmarks, translate, send, set-as-background, view-source or print. No Open in New Window: the app has no detached windows (0111).
