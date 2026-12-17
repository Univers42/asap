# 0128. The Update button installs the newest ASAP Local release that the release workflow signed

- Status: accepted. Devil verdict PROCEED-WITH-CONDITIONS, 2026-12-17: conditions UP1–UP10, with
  UP1 and UP4 re-ruled the same day (below).
- Date: 2026-12-17
- Amends: 0093 (its "Reopen when … an updater" clause)
- Deciders: the owner (request below); devil (ruling); builder

## Context

The owner, 2026-12-17: "when we click on it, the app do the auto update on all OS apple, windows,
linux and that it's working". In the desktop app the top bar's Update button only refetched the
page list. It looked for the dev rebuild daemon, `VITE_REBUILD_URL`, which is empty there. The
shell had no updater (ADR 0093: "Auto-update: there is none").

- The builds are unsigned (0093). On macOS the signature is ad-hoc, so Squirrel.Mac and
  electron-updater are out: Squirrel refuses a bundle whose signature does not satisfy the running
  app's designated requirement, and for an ad-hoc build that requirement is its own cdhash.
- Two workflows can create a release: `osionos-desktop-release.yml` and `baas-release.yml`, which
  hands `contents: write` to a third-party action. 0093 says that SHA256SUMS.txt on the same page
  authenticates nothing, and that the attestation does.
- Each release's build-provenance attestation is a Sigstore bundle. GitHub serves it without
  authentication at `api.github.com/repos/Univers42/asap/attestations/sha256:<digest>`. Its signed
  in-toto statement lists the SHA-256 of every file of the release. Measured on 0.6.105: 6 subjects,
  SAN `…/osionos-desktop-release.yml@refs/heads/develop`.

## Decision

The shell gains an updater: `desktop-update*.js`, wired in `main.js` and `preload.js`, files
edition only. The button calls it when the shell exposes `osionosDesktop.update`. In a browser it
keeps its rebuild route.

1. **Check.** The newest `asap-local-vX.Y.Z` comes from the release feed. Only a higher plain
   `x.y.z` counts. The answer is cached for 60 s. An empty feed answers "could not check" (UP2).
2. **Confirm.** A native box in main ("Update and restart" / "Cancel"). Nothing is fetched before
   the user answers it (UP3). The page cannot choose the version: main installs only the version
   its own check found.
3. **Verify (UP1).** Main downloads SHA256SUMS.txt and fetches the attestation for its digest
   (at most 10 entries are read). It checks the attestation with `node:crypto` only:
   - the leaf certificate chains to the pinned Fulcio intermediate (sha256 `15d79534…`, the same in
     sigstore/root-signing and in npm's `@sigstore/tuf` seeds, valid to 2031-10-05);
   - the certificate is for code signing;
   - its OIDC issuer is `https://token.actions.githubusercontent.com`;
   - it was valid at the bundle's `integratedTime`;
   - its SAN is the release workflow on `main` or `develop`;
   - the DSSE signature is valid.

   The file's digest is then taken from the signed statement, under its exact file name, which
   carries the version. The download must match that digest.
4. **Install, then restart.**
   - **macOS:** `ditto` into `<bundle's folder>/.osionos-update-*`. The bundle id and version
     string must match. A detached `sh` waits up to 60 s for the app to exit, then renames the
     old bundle to `.osionos.app.previous`, renames the new one into place, and `open`s it. A
     failed rename puts the old bundle back (UP7).
   - **Linux `.deb`:** `pkcon install-local --allow-untrusted --noninteractive` with an argv and
     no shell. `dpkg-deb -f` must give `osionos-desktop` at that version, and the file is hashed
     again just before the call. The admin prompt is PackageKit's own, "Install untrusted local
     file", and the confirm box names it (UP4).
   - **Linux AppImage:** the new image is copied, opened `O_EXCL`, beside `$APPIMAGE` and renamed
     over it. This happens only when the binary runs under `$APPDIR` and the image is the user's
     own file in a writable folder (UP6).
   - **Windows:** the setup runs detached with `/S --updated --force-run`, per-user installs only
     (UP8). The flags were proven on a running per-user install of the published 0.6.105 setup
     (probe run 50066480932); the release workflow's Windows step proves them again on every build.
   - **When:** only on the way out. After the download is verified, main calls `app.quit()` and
     installs inside `will-quit`, once every window closed and the before-quit holds are done.
     It then restarts and calls `app.exit(0)`; `app.relaunch()` restarts the app where nothing
     else does. If the page refuses to unload (changes it could not save), Electron cancels
     the quit without a word. `will-prevent-unload` reports it first: nothing is installed,
     and the button says to save, then click again. An install that fails on the way out
     shows an error box and starts the same copy again (`quitThen`, desktop-update-ipc.js).
5. Every error answers "nothing was installed" plus the one-line installer command for that OS.
   The leftovers of an earlier update are removed at the next start.

| Condition | Met by |
|---|---|
| UP1 attestation checked in the app, signer pinned (re-ruled: API source, issuer pin, time vs `integratedTime`, ≤ 10 entries, fail closed) | `desktop-update-attestation.js`, `trustedDigest`; tests `desktop-update-attestation.test.js`, flow test "real 0.6.105 attestation, in the API's reply shape" |
| UP2 empty feed = could not check | `createUpdater().check`; flow test "a feed with no ASAP Local release" |
| UP3 native confirm before any download | `confirmBox` (`askOwner`, Cancel first); flow test "cancelling the box fetches nothing more" |
| UP4 `.deb` via PackageKit, no shell, package/version/digest checked right before (re-ruled) | `installDeb`; install test ".deb: PackageKit installs only osionos-desktop…" |
| UP5 U1 measured 5/5 | Consequences below |
| UP6 AppImage only as the user's own file, O_EXCL beside it | `installOf`, `installAppImage`; tests "an AppImage is replaced only when…", "AppImage: the new image replaces…" |
| UP7 macOS same-folder renames, plist check, wait bound, `.previous` kept | `MAC_SWAP`, `installMacZip`, `clearLeftovers`; the four macOS script tests |
| UP8 Windows per-user only, off until proven | `installOf` (per-user path check); probe run 50066480932, then release workflow job "the setup updates a running install (Windows)" on every build, before publish |
| UP9 IPC refusals, one install at a time, 60 s cache | `registerUpdateIpc` (`senderAllowed`); flow tests for the four refused senders, "only one install at a time", the cache |
| UP10 ADR 0093 amended | 0093's "Reopened 2026-12-17" line; this ADR |

## Alternatives

- HTTPS plus SHA256SUMS only. Rejected because anyone who can create a release passes it
  (`.out-of-scope/asap-local-updater-sha-only-trust.md`).
- sigstore-js with TUF. Rejected: a new dependency tree, and the TUF CDN answers 403 from this
  network. Pinning in the standard library keeps the signer pin without either.
- A dedicated update-signing key. That is a release signing credential, and only the owner can
  create one. Deferred to the owner.
- A pkexec helper shipped in the `.deb` (the first UP4). Dropped: a process of the same user can
  call the helper itself, so the helper added only its prompt text, which PackageKit already
  gives. This machine also has no `pkexec`, and has PackageKit.

## Consequences

Measured:

- **UP5 / U1.** An isolated 0.6.103 from the `.deb` stayed alive while `apt-get` installed 0.6.105
  under it. It quit cleanly and relaunched as 0.6.105 with its top bar, 5 of 5 rounds
  (2026-12-17, Linux 6.17, Kubuntu 24.04). The script is `u1-measure.sh` in the session scratch.
- **UP8.** On a clean windows-latest runner the published 0.6.105 setup installed per-user with
  `/S /currentuser`, installed again over the running app, and with `/S --updated --force-run`
  over the running app exited 0 and started it again (probe run 50066480932, 2026-12-17). Run
  inside the package job after the tour, the first install crashed with 0xC0000005 twice (runs
  50061473199, 50067225361), so the release proves it in a job of its own on a fresh runner, with
  the setup it is about to publish, and publishes only after that job passes.
- **Tests.** The attestation tests run against the real 0.6.105 bundle offline, and against openssl
  lookalikes (self-made CA, no issuer, signed outside validity, another workflow, a flipped byte).
  Flow and IPC tests cover a subframe, the web tab, a remote profile and the terminal, all refused
  (UP9). The swap script itself runs under `sh` for the kill and failed-move cases.

Residual risk, accepted:

- A compromised maintainer account that pushes to develop and runs the release workflow still
  passes UP1.
- The Rekor log entry and the signing time are not verified.
- A process running as the same user can swap the `.deb` between the last check and packagekitd
  reading it; the admin password is the only gate there.
- A rotation of Fulcio's intermediate stops updates (they fail closed with the install command)
  until a build carrying the new pin is installed by hand.
- An installed build cannot be recalled.
- On macOS every new build asks again for the "osionos Safe Storage" keychain item (asap#293); the
  confirm box says so.

Not done:

- No downgrade.
- No Intel Mac build.
- No update of a Microsoft Store copy: the Store updates it.
- No update of an all-users Windows install.

## Amendment, 2026-12-17: the button shows a waiting release

The owner, 2026-12-17: "each time an update has been detected from GitHub, the button shines, and
when we click on it people can update to the new version automatically". The page now calls
`update:check` at start and every 30 minutes (`CHECK_EVERY_MS`, osionos
`src/widgets/top-bar/model/desktopUpdate.ts`). When the answer names a newer release, the button
fills with the update colour, a sheen crosses it, and it reads "Update to X.Y.Z". A failed or
unsupported check leaves it as it was and shows nothing.

This changes what is fetched, not what is installed. The check is the same feed read a click
already made, through the same IPC (UP9) and the same 60 s cache in main. Each half hour it sends
one request to github.com, which learns the address every 30 minutes while the app is open.
Installing still waits for a click and for the native box (UP3). Nothing is downloaded before then.

Caveat: a release published just after a check shows up to 30 minutes late; a click checks again
and finds it at once.

