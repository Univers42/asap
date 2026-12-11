ASAP Local is the files edition of ASAP: your workspace is a folder of `.omd` files in
`Documents/ASAP`, with no server and no account. Nothing listens on the network. It includes a
terminal window (Ctrl+Shift+X) that runs your own shell.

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
| Debian, Ubuntu (x64) | `*.deb` | `sudo apt install ./osionos-desktop_<version>_amd64.deb` |
| Other Linux (x64) | `*.AppImage` | `chmod +x osionos-*.AppImage && ./osionos-*.AppImage` |

Attach your own databases with Ctrl+Shift+D (⌘⇧D on a Mac): PostgreSQL, MySQL/MariaDB,
SQL Server, MongoDB, Redis or a SQLite file, on every system. Each connection goes through
grobase's data-plane router, bundled in the app; you confirm each one, and its password is kept
in the system keychain. A SQL Server that signs its own certificate (the default of a local install)
is accepted only while every attached SQL Server is on this computer; on a computer shared with
other accounts, attach one only if you trust them.

Not in this release: Intel Macs, sharing, signing in to an online workspace, and AI.
