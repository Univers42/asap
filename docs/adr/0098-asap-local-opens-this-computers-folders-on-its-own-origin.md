# 0098. ASAP Local opens this computer's folders on its own origin, with no Connector

- Status: accepted (devil ruling 2026-12-11, PROCEED-WITH-CONDITIONS LF1–LF27)
- Amends: ADR 0092 row T1 (line 26: `ide`/`pty`/`fs`), editor-on-disk verdict 2026-11-01 F16
- Upholds: that verdict's F1, F2, E1

## Context
The FILES edition's Explorer hid "This computer" (ExplorerSources.tsx:23), and the
2026-11-01 verdict F16 held the desktop app to "no Open a folder on this computer until
it is ruled". Pairing the app with a Connector on the same machine adds a process and a
port and protects nothing. That verdict's principle stands: the app page, which renders
user, shared and AI content, never reaches a file (E1).

## Decision
In the FILES edition only, a third origin `app://files` (its own renderer process, served
from the signed bundle) hosts the editor client (F2 bans) in a frame of the main window.
It reaches files through `POST app://files/api/fs`, answered in the main process by the
Connector's fs modules, bundled byte-identical. Folders are granted only through the native
folder dialog drawn by main. Each grant is read-only unless "Allow edits in this folder" is
ticked. Destructive steps confirm in a native dialog. `.git` is never written. The app page
can send the frame only theme/title/open-by-opaque-key/pick messages. It never sees a path
or a byte of file content.

ADR 0092 T1 now reads, for `fs`: "Folders of this computer on `app://files`, granted by the
native dialog in main (ADR 0098). The app's page holds no file capability."
F16 now reads: "The desktop FILES edition offers Open a folder on this computer on
`app://files` under ADR 0098. FULL and NATIVE do not."

## Consequences
- E1 is a measured fact, not a claim: packaged smoke LF1–LF2 shows every cross-origin
  request path from app://osionos refused (Origin is absent on same-origin requests in
  Electron 44, so the gate is CSP + JSON preflight + a session bound to the frame).
- Residuals, accepted: a compromised files frame has read and write on granted folders
  (as the Connector page does). The page can type into an open buffer if it steals focus
  (a save is CAS, and destructive steps are native). Base names are visible to the page.
  Hard links out of a root are followed. Uninstall leaves the grants file.
- Windows is off until LF23 passes.
- Rejected: app://osionos as principal (out of scope, see .out-of-scope/app-origin-file-principal.md);
  embedding the Connector (a second process and port for one user); whole-home access;
  nodeIntegrationInSubFrames (a preload in every http(s) embed).
- Undo: the edition switch removes the host and the panel entry. Grants on disk are inert without it.
