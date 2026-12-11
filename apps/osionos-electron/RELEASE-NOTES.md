ASAP Local is the files edition of ASAP: your workspace is a folder of `.omd` files in
`Documents/ASAP`, with no server and no account. Nothing listens on the network. It includes a
terminal window that runs your own shell: open it from the Terminal menu, from the dock's Terminal
tab, or with Ctrl+Shift+X (⌘⇧X on a Mac). Opened from the menu or the dock, it ignores the
keyboard for one second.

These builds are **not code-signed** by Apple or Microsoft, so your system warns before the
first launch. **Verify the file first, and bypass the warning only after the check passes:**

```sh
gh attestation verify <downloaded file> -R Univers42/asap
```

It must report that the file was built by this repository's `osionos desktop release`
workflow. `SHA256SUMS.txt` lists each file's checksum, but it only proves the download was not
corrupted, not where it came from.

| System | File | Install, after the check passes |
|---|---|---|
| macOS (Apple silicon) | `osionos-<version>-arm64.dmg` | Open the dmg and drag osionos to Applications. The first launch is refused: open System Settings → Privacy & Security → **Open Anyway**. |
| Windows 10/11 (x64) | `osionos-Setup-<version>.exe` | SmartScreen shows "Windows protected your PC": **More info → Run anyway**. |
| Debian 12+, Ubuntu 22.04+ (x64) | `*.deb` | `sudo apt install ./osionos-desktop_<version>_amd64.deb` |
| Other Linux (x64, glibc 2.35 or newer) | `*.AppImage` | `chmod +x osionos-*.AppImage && ./osionos-*.AppImage` |

Attach your own databases with Ctrl+Shift+D (⌘⇧D on a Mac): PostgreSQL, MySQL/MariaDB,
SQL Server, MongoDB or a SQLite file, on every system. Engines that speak one of those protocols
attach under its name: CockroachDB as PostgreSQL, TiDB as MySQL, FerretDB as MongoDB. Each
connection goes through grobase's data-plane router, bundled in the app, and its password is kept
in the system keychain. Checked on 2026-12-11 with a 5 400-row dataset per engine
(`apps/osionos-electron/test/datasets`): every table lists, and an edited row reads back.

- A SQL Server that signs its own certificate (the default of a local install) is accepted only
  while every attached SQL Server is on this computer; on a computer shared with other accounts,
  attach one only if you trust them.
- A MongoDB login kept in the `admin` database is found without being asked for.
- Known gaps: Redis and Valkey do not attach yet (the router cannot list their contents); a SQL
  Server `date` column shows as unsupported; a MongoDB document whose `_id` is a number can be
  read but not edited.

Not in this release: Intel Macs, sharing, signing in to an online workspace, and AI.
