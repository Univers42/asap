ASAP Local is the files edition of ASAP: your workspace is a folder of `.omd` files in
`Documents/ASAP`, with no server and no account. Nothing listens on the network.

These builds are **not code-signed** by Apple or Microsoft. Check the download first:
compare the file with `SHA256SUMS.txt`, or run `gh attestation verify <file> -R Univers42/asap`.

| System | File | Install |
|---|---|---|
| macOS (Apple silicon) | `osionos-<version>-arm64.dmg` | Open the dmg and drag osionos to Applications. The first launch is refused: open System Settings → Privacy & Security → **Open Anyway**. Or run `xattr -dr com.apple.quarantine /Applications/osionos.app`. |
| macOS (Intel) | `osionos-<version>.dmg` | Same as above. |
| Windows 10/11 | `osionos Setup <version>.exe` | SmartScreen shows "Windows protected your PC": **More info → Run anyway**. |
| Debian, Ubuntu | `*.deb` | `sudo apt install ./osionos-desktop_<version>_amd64.deb` |
| Other Linux | `*.AppImage` | `chmod +x osionos-*.AppImage && ./osionos-*.AppImage` |

What it does not do yet: sharing, sign-in to an online workspace, and AI. Attaching an
outside database (Ctrl+Shift+D) ships in the Linux builds only.
