# 0106. ASAP Local reaches another computer's folders over the owner's own ssh, read-only, with routes tried in the owner's order

- Status: accepted
- Date: 2026-12-14
- Deciders: devil (ruling machines-ssh, 2026-12-13, PROCEED-WITH-CONDITIONS; conditions MS1–MS30,
  amended MS31–MS41, MS42–MS49 and MS50–MS57 on 2026-12-14); the desktop builder lives with it.
- Amends: ADR 0092 row T1 (line 26, "filesystem access from other machines stays a later ruling"); ADR 0098 LF11 (the frame's hello)
- Upholds: ADR 0098 E1 (the app page never reaches a file), systems-p1 F10 (the page never sees a host)

## Context

- The owner asked (2026-12-13) for "Add a machine" below "This computer" in the Explorer: reach another computer over Wi‑Fi, LAN, VPN or a tailnet, with fallback routes in a set order.
- The file frame's operations are an injectable set (`apps/osionos-electron/native/hostFsSessions.mjs`), and `systems.json` already stores the systems the owner names, sealed.
- A spike showed the system `ssh` carrying SFTP v3 over stdio to a Node parent: loopback connect 162 ms, list of 303 entries 6.8 ms, and a wrong pinned key refused under `HostKeyAlias`.
- Unknown when this was written: Windows OpenSSH with binary stdio (the entry stays hidden there until a runner test passes, MS27); a Finder-launched app's access to the agent on macOS (measured in MS28).

## Decision

A machine is a system of kind `ssh` in the sealed `systems.json`: a user, a port, up to six routes in priority order, and the one host key the owner compared. Main keeps one `ssh -s … sftp` child per machine and speaks SFTP v3 over its stdio with protocol code in this repo. The frame at `app://files` lists and reads the machine's folders through the same API as this computer's, dispatched by the kind of the folder.

- Every dial waits for a box drawn by main. Adding shows two: the routes to contact, then the key fingerprint to compare.
- One key is pinned to the machine under an alias, and ssh is offered that key type only, so every route verifies against the key whose fingerprint the owner saw. Pinning every scanned type while showing one fingerprint let an attacker on the path add a key of their own (security review, 2026-12-14).
- A route that answers with another key fails alone and is skipped for ten minutes; the other routes are still tried. The pin changes only when the owner forgets the machine and adds it again.
- Reading the list of machines never dials. A machine connects when it is added, when its section is open in the Explorer, or when the owner presses Connect.
- ASAP reads no private key and asks for no password: the owner's agent and identity files authenticate. Target, proxy, command, forwarding and session options are overridden on the command line.
- Routes are tried in stored order; a preferred route that answers within 1.5 s wins over a faster fallback.
- Phase 1 only reads: the client encodes no write operation.
- The app page sends hosts once and reads back labels, a state and route names. No host, user, key or remote path reaches it.

## Alternatives considered

- **ssh/sftp command lines and a local mirror** (the 2026-12-11 design). A mirror caps a folder at a few thousand files, keeps two copies, and needs remote shell commands (`find … cksum`), which is an injection class and POSIX only.
- **The `ssh2` library in process.** ASAP would parse the owner's keys and re-implement `~/.ssh/config`; it adds a security-critical dependency with native parts on three systems.
- **The Connector on the far machine.** It trusts production only (ADR 0042) and adds a process and a port on both sides for one user.
- **First answer wins among routes.** Faster to connect, but it ignores the order the owner set.

## Consequences

- A second kind of dialer exists in the files edition: the `ssh` child, next to the router child.
- Residuals, accepted: the owner's public key is offered to hosts they confirmed; first use trusts the fingerprint the owner compares; `Match exec` and `SetEnv` from the owner's ssh config still apply; a change that keeps a file's name, size and mtime second is missed by the 5 s poll; a link that fell back to a slower route stays on it until it drops or the owner reconnects.
- Not built here: saving to a machine's folder (ruled next, machines-writes MW1–MW34, on the owner's ask of 2026-12-14), a terminal on it, editing routes after the add, password or passphrase prompts, ProxyJump.
- Undo: forgetting a machine removes its record, its folders and its known_hosts file. Removing the capability hides the entry; the records on disk are inert without it.
