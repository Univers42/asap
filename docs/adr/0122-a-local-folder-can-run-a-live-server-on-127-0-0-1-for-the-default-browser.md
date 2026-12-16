# 0122. A local folder can run a live server on 127.0.0.1 for the default browser

- Status: accepted with conditions (2026-12-16). devil: PROCEED-WITH-CONDITIONS HL19–HL34 (2026-12-16). ADR 0117 phase 2.
- Date: 2026-12-16
- Deciders: devil (ruling); asap #244; the desktop builder (apps/osionos-electron) and the files frame (apps/osionos/app) live with it.
- Id note: cite these as "ADR 0122 HLn". Full conditions and the S1 numbers: /mnt/storage/dlesieur/research/rulings/html-live-preview.md.

## Context

- The in-app preview (ADR 0112, 0117) gives a page an opaque origin. A page that fetches local JSON,
  loads ES modules or needs the browser's own devtools does not work there, by design (LP23, HL3).
- Open in Browser (ADR 0117 HL14) hands the browser a `file://` URL. Chrome and Firefox refuse
  `fetch` and modules from `file://` too.
- VS Code's Live Server answers both with a local HTTP server. A server on a port is reachable by
  every local process and by every web page through the browser, so its exposure needed measuring first.
- S1 (HL20, 2026-12-16) measured Chrome 154 and Firefox 161 on Linux, Chrome 159 and Firefox 162 on
  the Mac, and WebKitGTK 2.52.6. Each one:
  - sends `Sec-Fetch-Site`;
  - honours `Cross-Origin-Resource-Policy: same-origin` against a cross-site include;
  - honours `Clear-Site-Data: "storage", "cache"`.
  Safari 27.2 itself is unmeasured.

## Decision

1. A Live Server starts from a local folder's menu. Each start asks in main's own box, with Cancel
   as the default and these words: "Pages in <folder> can read every file in it and send it to the
   internet while the server runs" (HL29). After the yes, main opens the server's address in the
   default browser.
2. The server listens on `127.0.0.1` port 0 and asserts the address (HL21). It answers only a Host of
   `127.0.0.1:<port>` or `localhost:<port>`; any other Host, or none, gets 421 (HL22, DNS rebinding).
3. Every path sits under a fresh 130-bit `/p<base32>/` token from the preview generator. A missing
   or wrong token gets 404 before any filesystem access (HL23).
4. A request whose `Sec-Fetch-Site` is anything but `same-origin` or `none` gets 403. Methods other
   than GET and HEAD get 405.
5. Every answer carries `Cross-Origin-Resource-Policy: same-origin`, `Referrer-Policy: no-referrer`,
   `nosniff`, `no-store` and a type-table Content-Type, and never carries ACAO (HL24).
6. Confinement reuses serve's `resolveFile` and `openChecked`. Hidden names, private names
   (`.git`, `.asap`, engine logins) and key names (`id_rsa`, `*.pem`, `*.key`, `*.p12`, `*.pfx`) get
   404, by the asked path and by the realpath (HL26).
7. A folder answers with its `index.html` and is never listed (HL27).
8. HL28 refuses the filesystem root, the home folder and every folder above it, and `~/Documents`,
   `~/Downloads` and `~/Desktop`. These are refused with `broad`, before any box.
9. A server stops on Stop, when its root is removed from the Explorer, when its root is gone, after
   15 minutes without a request, and when the app quits. At most 4 run at once; a fifth is refused
   with `limit` (HL30).
10. The first answer of each start carries `Clear-Site-Data: "storage", "cache"` (HL31).
11. Headers time out at 10 s and requests at 30 s, with at most 64 connections. Files stream from
    the checked fd, HEAD sends no body, and bytes are never modified (HL32, HL33).
12. The frame names a server by root and id, never by path or URL. `serves` lists the root's servers
    with their address and a log of the last 100 paths and statuses. One `serves` event per 250 ms
    burst tells the frames to read it again (HL34).
13. `openServed` is the sixth `shell.openExternal` site in the census, and opens only the
    `http://127.0.0.1:<port>/p<token>/` shape.

## Consequences

- A page served this way runs with a real origin, so `fetch`, modules, `localStorage` and the
  browser's devtools work. It can read every non-hidden file in its folder, and it can send what it
  reads to the internet. The box says so on every start.
- Other local processes can reach the port, but they need the token, which only main and the
  browser tab hold. A token left in browser history is dead once its server stops (HL25).
- It does not:
  - reload the page on save (HL33: an injected script needs its own ruling);
  - answer Range requests (media seeking restarts from byte 0);
  - serve a machine folder (`machine` refusal);
  - remember servers across restarts.
- Caveat: the idle clock counts requests, not open tabs. A page that polls keeps its server alive
  until Stop or quit.
- Caveat: the key-name rule is a list, so a secret under another name inside the folder is served.
  That is why the box warns on every start and broad roots are refused.
- Caveat: the broad-root test compares paths case-folded off Linux, so on a case-sensitive Mac volume
  `~/documents` is refused too.
