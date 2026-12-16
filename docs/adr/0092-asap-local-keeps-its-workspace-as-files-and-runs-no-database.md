# 0092. ASAP Local keeps its workspace as files and runs no database of its own

- Status: accepted with conditions — devil 2026-12-09: PROCEED-WITH-CONDITIONS F1–F16 (spike now; product code after F1–F12; ship and the 0091 deletion after F13–F16). Supersedes ADR 0091's "the bridge runs unmodified" for Local only
- Date: 2026-12-09
- Deciders: the owner (direction 2026-12-09); devil ruling 2026-12-09

## Context

- ADR 0091 runs the hosted stack on one computer: embedded Postgres, GoTrue, PostgREST, a prefix proxy, the auth-gateway and the bridge. It works (656.9 MiB PSS signed in, `native-smoke.sh app`), but it hosts a cloud system inside a local app: accounts, tenancy, RLS and a login for a machine with one owner.
- The owner's direction: on Local, the filesystem is the store. Pages are `.omd` files the owner can open, move, sync and version with their own tools. Databases are only the owner's own raw-data databases, attached through the router (ADR 0091 L17–L20). Its router child, mounts store and facade were built for 0091 and are ported to the files edition by the F14 ruling D2; they are not "already built" for files. The web edition and hosted grobase do not change.
- The app reaches every server feature through one client and `VITE_API_URL` (`apps/osionos/app/src/shared/api/client.ts:40`). A census of the app source (`rg` over `apps/osionos/app/src`, tests excluded, 2026-12-09) finds 139 distinct `/api/*` paths in 56 groups. Optional features are already read from `GET /api/capabilities` (`shared/api/bridgeCapabilities.ts`).

## Decision

ASAP Local is the same app against a small local server whose store is a workspace folder. No Postgres, PostgREST, GoTrue, auth-gateway or bridge runs locally.

### What answers each call

| Group (census count) | Local answer |
|---|---|
| `pages` 38, `workspaces` 35, `comments` 4, `favorites` 3, `blocks`, `views`, `graph` 6, `pages/search` | **Files.** One `.omd` per page in the workspace folder |
| `object-databases` 6, `dbms` 22, `records` 2 | **Files.** One folder per in-app database: a database file for its schema and views, one `.omd` per row |
| `databases` 15, `connections` 7 | **Router** for the owner's attached databases (the existing `/query/v1` facade) |
| `auth` 3, `profile` 8, `preferences` 4, `account/settings`, `account/profile` | **Local session.** One owner, no password: the main process holds the session. Preferences and profile are a file in the app's own data folder |
| `media` 8, `app-connections` 5, `connector` 6, `imports` 3, `issues` 3, `whiteboard` 2, `tasks`, `automations`, `agent` 3, `personalization` 4, `embed` 2, `geocode` 2, `join-requests`/`access-requests` 5, `users` 2, `directory`, `settings` 2, `events`, `rtc`, `public`, `realtime` | **Undecided.** Each is classified in the F10 manifest before product code; the default is Not served |
| `ide` 15, `pty`, `fs` | **Local terminal** in the main window's panel, in a main-process view on `app://terminal`; the app's page holds no pty and can only place, show or hide it (ADR 0097; F14 ruling T1–T7, 2026-12-09, amends L16; ADR 0097 supersedes ADR 0096, which amended T3). The shell has the owner's full rights and starts in the home folder: it is not a sandbox. Filesystem access from other machines stays a later ruling |
| `chat` 23, `feed` 9, `social` 8, `communities` 5, `invites` 5, `people` 3, `collaboration` 8, `perms` 9, `marketplace` 9, `recs` 2, `push` 3, `notifications` 10, `machines`/`machine`/`node` 12, `admin` 4, the rest of `account` (2FA, keys, passkeys, sessions, emails, deletion, export) | **Not served.** They exist because the web has many users. Today the app does not hide them: capabilities know only `recs`, `publish`, `mediaSign` (`shared/api/bridgeCapabilities.ts:15`). F8 adds names, additively (a missing name means served, so the web is unchanged) |

The hosted bridge is not changed and not forked. The local server is new code in `apps/osionos-electron/native/` that answers the same request and response shapes for the rows marked Files and Local session.

### The workspace folder

The folder is the only source of truth. The app keeps a rebuildable cache in `<folder>/.asap/` (index, search); deleting it loses nothing, so nothing that must survive lives there. A deleted page goes to the OS trash (F4).

Rules that hold on Linux, macOS and Windows, in one tested library (`native/workspace-fs/`):

- **Identity is an `id` in the front matter.** A file name is a readable label. A page renamed or moved in Finder, Explorer or git keeps its links and comments.
- **Names are portable.** NFC-normalized; unique among siblings ignoring case; no `< > : " / \ | ? *`, control characters, trailing dot or space, or Windows reserved names (`CON`, `NUL`, `COM1`…); each path under 255 characters.
- **Writes are atomic.** Write a temp file in the same folder, then rename it over the target, retrying on Windows EBUSY/EPERM. Never edit in place.
- **Change events are hints.** On start, on focus and on each watcher event, reconcile by content hash. Never trust mtime alone (FAT has 2 s resolution; FSEvents coalesces; Windows drops events on overflow).
- **Read leniently, write strictly.** Accept CRLF and a BOM; write LF, UTF-8, no BOM.
- **Sync conflicts are surfaced.** A cloud "conflicted copy" with a known `id` becomes a visible conflict, never a silent second page.
- **Secrets never live in the folder.** Mount credentials stay in the OS keychain (ADR 0091 L18).

## Consequences

- Local drops five processes and the account system. ADR 0091's supervisor, migrations and auth path become deletable once this edition passes its gates; that deletion needs the owner's go.
- Comments, favorites and page history live in the files (front matter or a section), so they travel with the folder.
- Multi-user features are absent locally by design. A team runs grobase and uses a server profile (ADR 0091, phase 2).
- A second server answering the bridge's shapes can drift from it. Each Files route gets a contract test that replays the app's real request against both.
- Devil ruling 2026-12-09: PROCEED-WITH-CONDITIONS; blast 3, reversibility 3, cost on failure 5 (silent loss of the owner's only copy), confidence 4. Conditions F1–F16 (atomic durable writes, conflict-on-stale-save, duplicate ids kept, delete to trash, path containment, a per-launch secret on a loopback server, session minted over IPC, additive capabilities, a zero-404 tour on three OSes, an `/api` manifest in CI, replayed bridge answers, the web untouched, CSP kept, one running copy, watcher rescan) are in `apps/grobase/.claude/agent-memory/devil/asap-local-files-ruling-2026-12-09.md`.
- F13, 2026-12-09: a synced `.omd` is untrusted input. The renderer stays under the enforced CSP; a page file over 16 MiB is skipped; directory and block walks stop at 64 levels; `asap_content` is served only as a well-formed block tree, link fields cleaned (`test/untrusted-pages.test.js`). Accepted, not fixed: every page in the folder reads as the owner's, so a button program in a planted page runs as the owner's own once clicked (`runProgram.ts:196`; only `page.create` and `settings.open` skip the confirmation), and a remote image or frame in a page reveals the owner's IP when opened, as it does on the web.
- F6/F7 security review, 2026-12-09 (read-only, no CRITICAL/HIGH): the files edition serves its API through `protocol.handle("app")`, so the port and Host checks are replaced by host dispatch (`desktop-app-protocol.js`); Bearer on every data route, `timingSafeEqual`, foreign Origin and OPTIONS 403, non-JSON 415; sessions come only from the per-launch 32-byte handoff, which travels in the URL hash (read once, cleared, refused when framed) rather than IPC. Button programs are bounded (10k steps, 2 s). Open, defense in depth: the CSP keeps `connect-src`/`frame-src https:` because map tiles and embeds need them, so an injected script could exfiltrate; session tokens sit in localStorage; the dormant `html_block` raw-HTML case in notion-database-sys `markdown/renderers/react.tsx:165` has no importer.

## Spike (before any product code)

Kill criteria:

1. An edit made in an external editor appears in the open app within 2 s, on Linux, macOS and Windows CI.
2. Deleting `.asap/` and restarting rebuilds the workspace with no page, link or comment lost.
3. A page renamed outside the app keeps its identity; two pages whose names differ only in case or Unicode form never overwrite each other.
4. Pages, in-app databases and the attached-database views work in the app with only the local server running; the whole package stays under 800 MiB PSS.

## Open

- Whether row-per-file holds for a database with 100 000 rows. Measured 2026-12-09 before any change (`openWorkspace` on generated row pages, one process, Node 24, ext4 on SSD): it did not. Each `list()`/`get()` rescanned the tree and read every file: a warm `list()` took 206–284 ms at 10 000 rows and 2.4–3.0 s at 100 000, `get()` 705 ms at 100 000, `tasks()` 4.1 s at 10 000, and the store held 616 MiB RSS at 100 000.

  The ruling asap-local-rows-ruling-2026-12-09 (option A, RW1–RW12) made the store incremental: a pass stats every file and reads only those whose stat key changed, the cache keeps summaries and never content, a healthy watcher means no pass on the request path, and a patch over a change the watcher missed answers 409 (`test/store-incremental.test.js`). After, `node test/bench/rows-bench.mjs N` on the same machine:

  | rows | cold open | stat pass | list p50 / p95 | get p95 | tasks | store RSS |
  |---|---|---|---|---|---|---|
  | 10 000 | 243 ms | 45 ms | 0 / 54 ms | < 1 ms | 2 ms | 178 MiB |
  | 100 000 | 1 969 ms | 456 ms | 0 / 494 ms | < 1 ms | 33 ms | 552 MiB |

  Every RW6 time target holds. The store RSS target (300 MiB at 100 000) does not: the live heap after a collection is 131–156 MiB, but V8 keeps what the cold pass and the stat passes allocated, about 400 MiB at rest. Cold open is over RW7's 500 ms, so it runs before the window loads (`openStores`, `desktop-files-edition.js`); the 60 s backstop pass stays under it at 456 ms. The desktop tour records the rows bench on each OS and does not gate it. Run 48285954331 at 10 000 rows (cold / stat pass / list p95 / RSS): Ubuntu 806 / 89 / 103 ms / 177 MiB, macOS 1022 / 151 / 122 ms / 177 MiB, Windows 1679 / 163 / 176 ms / 149 MiB.

  RW8, the whole package in the real app with the rows listed (`native-smoke.sh rows`, PSS). First run: 730 MiB at 3 000 rows, 870 at 5 000, 1 147 at 10 000, 6 319 at 100 000, the renderer most of it. Its sidebar tree kept every line mounted (5 001 lines, 55 006 elements at 5 000 rows); osionos 553909096 virtualizes it against the sidebar's one scroll surface. After: 524 MiB at 5 000, 609 at 10 000, 725 at 20 000, 802 at 25 000, 827 at 30 000, 1 302 at 100 000, with 34 tree lines mounted at every size (the smoke's `tree-virtualized` check). Each further row costs about 4.5 KiB in the renderer, which still holds every page (`hydratePages.ts`), and about 3.3 KiB in the main process. So the files edition claims **20 000 pages and rows per workspace** within the 800 MiB budget. Past that, the remedy is to load a database's rows when its view opens, not at boot, in the renderer and in the store alike. From 2026-12-16 (asap #291) the smoke judges the budget after a 30 s rest with no forced GC, because 5 s after the list main and the renderer still held garbage V8 frees on its own: 801–819 MiB at 5 s, 593 MiB after the rest, 591–593 after forced GC, at 20 000 rows.
- Filesystem access from other machines (ADR 0037 pairing) is a separate ruling.
