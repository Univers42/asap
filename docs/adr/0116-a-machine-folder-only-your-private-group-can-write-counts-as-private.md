# 0116. A machine folder writable only by our own private group counts as private when that machine's /etc proves it

- Status: accepted for A (2026-12-15); B (Make private…) accepted 2026-12-15 with one deviation from MC18 (below)
- Date: 2026-12-15
- Deciders: devil (ruling); the desktop builder of Machines over SSH, and the owner's Ubuntu and Mac links, live with it

## Context

- MW6 refuses a parent chain where any folder is group-writable (`native/remoteTrust.mjs:23`, `:35`, `:40-41`, `:56`).
- Ubuntu user private groups give umask 0002, so each new folder is 775 and owned by our own group. The owner's
  `~/Documents/groot` is 775 `dlesieur:dlesieur`, so every save under it is refused.
- `/etc/group` here: `dlesieur:x:1000:`, no members. nsswitch is `files systemd`. Every userdb drop-in folder is
  absent. `/run/systemd/userdb` holds only DynamicUser and Machine.
- Measured: a 755 folder with `setfacl -m u:nobody:rwx` stats as 775 (SFTP LSTAT gives 0o40775). A POSIX ACL
  write grant therefore shows only in the group bit, and SFTP v3 cannot read ACLs.
- Measured on OpenSSH 9.6p1 sftp-server:
  - OPEN(READ) on a directory returns a handle, and FSETSTAT on that handle changes the mode.
  - An OPENDIR handle refuses FSETSTAT with STATUS 4.
  - OPEN follows a link, and FSTAT then shows the target.
- macOS: every account is in `staff` (gid 20), there is no `/etc/nsswitch.conf`, and users are not in `/etc/passwd`.
- Unknown when written: Apple's sftp-server behaviour for OPEN(READ) and FSETSTAT on a folder; any Windows server.
- Full ruling and the measurements: `/mnt/storage/dlesieur/research/rulings/machine-chain-private-group.md`.

## Decision

- A g+w folder, o−w, whose gid is G counts as private when the link proves that G holds only us.
  - The proof reads `/etc/passwd`, `/etc/group` and `/etc/nsswitch.conf` over the link. Each must be root-owned
    and private.
  - nsswitch tokens must be `files` or `systemd` only. The userdb folders must be empty, and the MW5 temp file's
    gid must match G.
  - Any doubt leaves the rule as it is today.
- "Make private…" removes g+w and o+w on folders we own, through an OPEN(READ) handle and FSETSTAT. Each handle
  is checked against LSTAT and FSTAT first. Changing a mode by path is never allowed.

## Alternatives considered

- **SETSTAT or `lsetstat@openssh.com` by path**: a swap applies a mode computed from the old node to whatever the
  path names now. A 0600 key could become 0755. FC22 and MW31 forbid this.
- **The chain rule on This computer**: it would change every local save and refuse real 2775 shared projects.
  Nobody asked for it.
- **Trusting Windows attrs**: there is no Windows host to measure. U-W1 is still open.
- **Trusting `files` in nsswitch only**: the owner's own host lists `files systemd`, so it would stay blocked.

## Consequences

- The ACL hole is accepted and named in the Caveat. A folder with an ACL that lets another account write passes.
  The way out is "Make private…", because chmod g-w lowers the ACL mask (measured).
- Four MW41 fixtures change from own-gid 0o775 to 0o777, and each gets a twin that proves A (MC11).
- The conditions MC1–MC23 are the acceptance criteria. B starts only after A's smoke rows pass (they did on
  2026-12-15: a1–a4 from a Mac to Ubuntu, b1–b2 from Ubuntu to a Mac, `test/smoke/machine-chain-smoke.mjs`).
- B narrows a folder with setuid, setgid or sticky set and keeps those bits: 2775 becomes 2755 (ruling
  R262 on asap #262, 2026-12-16). Until then it left the folder as it was (`special`), because the wire
  encoder refused a mode above 0o777; only this repair now sends up to 0o7777.
- Reverse A on the day a host that passes the proof is shown to give G to another account through something the
  proof reads as clean.
