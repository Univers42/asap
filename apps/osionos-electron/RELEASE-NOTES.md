ASAP Local is the files edition of ASAP: your workspace is a folder of `.omd` files in
`Documents/ASAP`, with no server and no account. Nothing listens on the network unless you start a
Live Server, which answers only this computer. It includes a
terminal that runs your own shell in the bottom panel: open the panel's Terminal tab, or press
Ctrl+\` while the panel shows it. Opened from the menu or the tab, it ignores the keyboard for one
second.

Files and the Explorer take typing, paste, rename, delete and drag with no click first and no
"click in to edit": a file is read-only only when the system's permissions forbid writing it or
the folder was made read-only. When the launcher closes, a menu row runs, Escape closes a menu
or a dialog closes, typing goes back into the file or the Explorer you were in, with the caret
where it was. A tab follows its file after Cut and Paste. A link that points outside the folder
says so in the Explorer and opens no tab. **Hide Dot Files** on a folder's menu hides `.env`, `.github`
and every other dot name in both trees until **Show Dot Files**; nothing on disk changes. A right-click in
the Explorer or the terminal opens the menu at the pointer, over the whole window, never cut at the
panel's edge; on Linux and macOS a second right-click while a menu is open opens the next one where you clicked. On a Mac, the first start makes its workspace in
`~/ASAP`, so the system asks nothing about Documents until you open a folder there. Make
writable… also unlocks a file locked in Finder, and works on a read-only file of yours on a
machine; Make private… narrows a setgid or sticky team folder on a machine and keeps those bits. When
another account on this computer can change a folder on the way to an open file, its tab says so
in one quiet line, with Make private… when those folders are yours. Saves keep working either way.
The Problems panel lists the errors in open JSON, CSS and HTML files; TypeScript and JavaScript files
are checked too once **Check TypeScript and JavaScript files** is on in Settings, Editing. It is off
by default because each such tab uses more memory; a tab hidden for 30 s stops its checker and keeps
its problems marked "not re-checked" until you show it again.

The Second Brain (the graph of your pages and the links between them) and the whiteboard are
drawn by the app itself: nothing else has to run, and neither loads until you open it. A board is
a file in the workspace folder, under `.whiteboards`, and both views wear the app's theme and
palette. A shape keeps the colour it was drawn with, so one drawn on the light paper stays dark
on the dark one. An open Second Brain follows your pages: about 2.5 s after you stop editing, or
after another program writes a page into the folder, it reads the pages and links again, and it
redraws only when a page or a link was added, removed or renamed. Closing a board gives its page memory back. About 4 event listeners and a few
KiB per open remain (Univers42/hydrawn#36). After its first use a closed Second Brain keeps about
50 MiB and a closed whiteboard about 35 MiB (Univers42/asap#290). With 20 000 pages the app uses
about 740 MiB before any board opens; the first large board you open adds about 60 MiB, and later
opens add about 20 MiB while the board is open. Memory a board's engine took is kept for the next
board and returned when the app restarts. In a pane narrower than 600 px, as beside a split
editor, the board uses its phone layout: the tools sit in a dock at the bottom of the pane, with
the style controls in a strip above them when a shape or a drawing tool is selected; a wider pane
gets the top tool bar back. The gallery lists the boards of the workspace you are in, and
re-reads its list when you come back to it.

**Panes and tabs.** Where the dividers of a split cross, the pointer shows a move cursor and a
small dot: drag there and every pane that meets at that point resizes in one move, and the sizes
are saved once when you let go. When you drag a tab, the place where it will land is one rounded
shape that stretches the way you move and settles in the gap, glass under the Liquid Glass look;
the tab you drop swells into place and one light crosses it. Dropping a tab or a page on a pane
shows a card in the place it will take, naming what you carry (glass with a light under the
pointer under Liquid Glass); dropped on an edge, that card becomes the new pane. **Tab dragging:
Line** in Settings, Motion keeps the thin bar, and reduced motion turns the movement off.

**Apps.** Home has an Apps desktop: add a web app by its address (a site, a device on your
network, a port on this computer) or drop a link on it, and its tile says whether the address
answers from here. An app opens in a tab of its own with its own logins, and one opened in the
background keeps running until you show it. An app can also give a widget, a small page of its
own shown as a tile; only a public https page is shown that way, and anything else is a card
with **Open as app**. Type `/app widget` on a page to show the widget of one of your own apps
there; the page keeps a reference to the app, never its address. A widget, and a page embedded in one of your pages, is someone else's
page: it cannot reach this computer or your network, open a window on them, or ask anything of
the app itself. An embed that points at an address on your own network is shown as a card with
its link instead of inside the page.
The **On this computer** shelf lists the programs installed here, found where the system's own
menu finds them: `/Applications` and `~/Applications` on a Mac, the Start Menu on Windows, and
the desktop entries (Flatpak and Snap included) on Linux. A click starts the program. **This
computer** shows the folders searched, the way a command is found on a PATH: add a program or a
folder of your own and it joins the shelf; hide a program you never use. The list is kept on
disk and read again only for a folder that changed, so the shelf is there at once. Windows Store
apps are not listed yet.
The switch at the top of Apps also shows every app as a card of a database, grouped by where
it is (yours, your workspace's, this computer's, installed, public) or by the network it is on,
with its address and whether it answers. A card opens its app the way its tile does. The cards
cannot be edited, and the tiles stay the default: with a few hundred apps the cards take longer
to show than the tiles.

**Install with one command.** It finds the newest release, checks the download against
`SHA256SUMS.txt` and installs it:

- Windows 10/11 (x64), in PowerShell: `irm https://raw.githubusercontent.com/Univers42/asap/main/install.ps1 | iex`
- macOS (Apple silicon) and Linux (x64), in a terminal: `curl -fsSL https://raw.githubusercontent.com/Univers42/asap/main/install.sh | sh`

The command checks the SHA-256 only. It does not run the attestation check below, which is the
one that proves where a build came from; to run that check first, download the file by hand.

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
| Windows 10/11 (x64) | `osionos-Setup-<version>.exe` | SmartScreen shows "Windows protected your PC": **More info → Run anyway**. With Smart App Control on, see below. |
| Debian 12+, Ubuntu 22.04+ (x64) | `*.deb` | `sudo apt install ./osionos-desktop_<version>_amd64.deb` |
| Other Linux (x64, glibc 2.35 or newer) | `*.AppImage` | `chmod +x osionos-*.AppImage && ./osionos-*.AppImage` |

**Update from the app.** Once a version with it is installed, the **Update** button in the top
bar finds the newest release and asks before it does anything. It checks that this repository's
release workflow built the file (the same attestation as above, checked inside the app), installs
it and restarts. On Linux the `.deb` update needs PackageKit and asks for your password in a box
titled "Install untrusted local file"; an AppImage is replaced in place. On a Mac the new
version may ask again for its keychain item. On Windows the setup runs silently and starts the
app again; this works for the usual install "for me only" (what `install.ps1` does), not for one
made for all users. A copy from the Microsoft Store is updated by the Store.

**Windows 11 with Smart App Control on:** Smart App Control only runs apps signed with a
certificate Windows trusts, and it has no "run anyway". These builds are unsigned, so it blocks
the installer and the app. Until a signed build exists, ASAP Local runs on such a PC only while
Smart App Control is off (Windows Security → App & browser control → Smart App Control settings).

A file opens editable unless your system forbids writing it, as in VS Code. A file you may not
change (its permissions, its owner, a locked flag or an access rule) opens read-only and says
"Your system does not let you change this file."; change its permissions in a terminal and the open
tab unlocks. On macOS and Linux, a file you own whose permissions alone forbid writing also offers
**Make writable…**: ASAP asks in its own window, then gives your account, and only yours, the right
to write it. **Make file read-only** in a file's menu takes that right away again. Neither follows a
link or touches a file with a second name (a hard link); on Windows, change permissions in File
Explorer for now. On a machine you reach over ssh, a folder only your own private group can write
(Ubuntu's default) now takes your writes when that machine's /etc shows the group is yours alone; a
folder another account can change still refuses, and its notice offers **Make private…**: ASAP
asks in its own window, then takes the right to write away from the other accounts on the folders on
the way that are yours, and saves again. A folder of root's or of another account, or one set up for
sharing (setuid, setgid or sticky), stays as it is, and ASAP says why. You can switch to another
app and back, or let a notice pass over a file, and keep typing.

Under the Liquid Glass look, a profile made with this version has glass buttons and sliders that
bend the light at their edges. A profile that already existed keeps its painted buttons: choose
**Refracting** under Settings → Preferences → Style → Glass buttons to get them. On macOS the same
panel has **See-through window**, which lets a thin layer of the desktop show through. The terminal
follows the theme you pick. With **Refracting** on, the search field grows into its results as one
rounded piece of glass and comes back the same way; with reduced motion the results appear at once.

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

Reach another computer's folders from the Explorer with **Add a machine**, below "This computer"
(macOS and Linux). ASAP uses the `ssh` already on your computer and the keys it already has: it
reads no private key, asks for no password and opens no port. Give one address per way of reaching
the machine (Wi-Fi, LAN, VPN, tailnet) in the order to try them; ASAP shows the machine's key
fingerprint in its own box before anything is saved, and uses the first route that answers.

- Folders you add, on this computer or on a machine, are editable from the start: a save, rename
  or move needs no Allow edits box. Folders added before this release become editable too.
  Choose **Make read-only** from a folder's menu to stop changes; **Allow edits…** turns them back on.
- Drag a file's row from a folder tree, this computer's or a machine's, into a page and drop it
  where the line shows. Text becomes a code block, a picture an image, a page of the open workspace
  a link to it. One file at a time, never a folder; text up to 256 KiB and a picture up to 512 KiB,
  larger ones are refused with a message. The page does not scroll while you hold the file: scroll
  to the place first. Not on Windows.
- The machine must accept your SSH key already (`~/.ssh/authorized_keys` on it). Password and
  passphrase prompts, jump hosts and editing a machine's routes after adding it are not supported.
- Not on Windows yet.

An HTML file opens as a page in a web tab: choose **Open Preview to the Side** from its menu. The
page runs as if opened from disk, with no access to your other files or to ASAP. Its own style
sheets, classic scripts, images and the fonts it names with `@font-face` load. A file named like a
font that is not one does not load. Module scripts, workers and `fetch` of its local files do not
load.

A web tab you have not looked at for 15 minutes gives its memory back, and so does the one you
used longest ago when a fourth is opened. Coming back to it loads the page again by itself; its
scroll place and anything typed in it are lost, as before. A page that failed for a network reason
is asked once more, when the network returns or when you come back to it. A form you sent is never
sent again by the app.

A page that needs them can run in your own browser instead: choose **Start Live Server** from a
folder's menu. ASAP asks first every time, then serves that folder at a `http://127.0.0.1` address
only this computer can reach and opens it in your default browser. Pages there can read every file
in the folder except hidden ones and SSH or TLS key files, and can send what they read to the
internet, so serve a project's own folder: your home folder, Documents, Downloads and Desktop are
refused. The Run panel shows each server's address and its requests, with Open and Stop. A server
stops when you press Stop, when its folder leaves the Explorer, after 15 minutes without a
request, and when ASAP quits; four run at most. It does not reload the page when you save, and it
is not on Windows or on a machine's folders yet.

Not in this release: Intel Macs, sharing, signing in to an online workspace, and AI.
