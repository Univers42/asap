# ADR DRAFT: The web-tab right-click menu opens links and saves files without widening the owner's network

Status: Accepted with conditions (devil, 2026-12-17). Number assigned from origin/develop at commit time. Amends
ADR 0111 BD15 (every download refused) and line 126.
Deciders: devil. The owner approved D1 (saves started from the menu) and D2 (Inspect) on 2026-12-17, as relayed by
the coordinator agent.
Plan: /home/dlesieur/.claude/plans/elegant-scribbling-harbor.md §2–§4

## Context

- Code read in worktree fix/web-tab-right-click, cut from origin/develop 91b8b84da (`apps/osionos-electron/`).
- `context-menu` params (linkURL, srcURL, selectionText, frame) are controlled by the page.
- `openUrl` always calls `lane.admit(url)`, and the web lane's admit is `network.addOwnerHost`
  (`desktop-browser.js:182-200`). Nothing can open a URL without admitting it today.
- Window-open judges a move from the referrer (the frame that asked). Navigation judges it from the initiator
  frame (`desktop-browser-view.js`, `moveAllowed`/`startedFrom`). The plan judges from the committed URL of the top
  frame, which is weaker: a public iframe inside a LAN page passes the check.
- `shell.openExternal` is outside the session, so BM1 does not filter it. `mayLeave(url, trusted)` refuses private
  hosts unless the top frame named the URL (AO69/AO72, `desktop-navigation-guards.js`).
- Every download is refused in the web partition (`desktop-browser-partition.js` refuseEverything) and in the app
  partition (`desktop-app-health.js:49`).
- `isBrowsableUrl` accepts http(s) only, with a host and no credentials (`desktop-browser-url.js:24-28`).

## Decision

Proceed only with conditions WM1–WM12 in `.claude/agent-memory/devil/web-page-menu-verdict.md`.

## Alternatives

- Open the link through the existing `browser:open` route: refused, because it admits a page-supplied host to the
  owner's LAN allowance.
- Allow any download for 10 s after a menu click: refused, because the page's own download takes the slot.

## Consequences

A link from the menu can never add a host to the owner's network. A save is one-shot and started by main itself.
Inspect is limited to web tabs and the hardened edition.
