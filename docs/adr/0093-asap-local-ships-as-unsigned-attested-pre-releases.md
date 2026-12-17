# 0093. ASAP Local ships as unsigned, attested GitHub pre-releases

- Status: accepted with conditions — devil 2026-12-11: PROCEED-WITH-CONDITIONS C1–C5, all met in `.github/workflows/osionos-desktop-release.yml`, `apps/osionos-electron/after-pack.js` and `RELEASE-NOTES.md`
- Date: 2026-12-11
- Deciders: the owner ("easily downloaded from github on mac, linux and windows", 2026-12-11); devil ruling below


**Verdict: PROCEED-WITH-CONDITIONS.** Unsigned is acceptable for this product; four gaps in the workflow and notes must close before the first `publish=true` run.

Steel-man: the owner asked for this directly. The files edition has no account and no network listener; with nothing attached the router is not started (files-db-smoke.mjs:3), and when it is attached it binds 127.0.0.1 with a key (routerChild.mjs:5). The packaged app passes the tour before anything is published, SHA256SUMS.txt is attested together with the installers, and there are no certificates to sign with.
Risk: blast 2, reversibility 4 (the worst axis, because a downloaded binary cannot be recalled), cost 3, confidence 2.

Answers.
1. ADR 0042 C-24 does not bind this release. Its scope is the Connector, a shell that a paired web account can drive, and that owner had rejected any extra steps. Here the owner asked for the extra steps. Its lookalike argument does carry over, which is condition 4.
2. Auto-update: there is none. `electron-updater` appears 0 times in package-lock.json, package.json has no `publish` key, the build runs with `--publish never`, and the upload globs (workflow.yml:181-185) exclude latest*.yml.
3. Secrets: the only token is `github.token`. Top-level permissions are `contents: read` and only the publish job gets write. Actions are pinned by SHA.
4. `version` is safe. Every `run:` reads it as a quoted `$VERSION`, and `${{ inputs.* }}` only reaches `concurrency`/`env` (:33,:40,:41). Because publish needs package and package needs renderer, the regex at :48 runs before every use.
5. `osionos_ref` is not validated. It is quoted (no shell injection), but a value starting with `-` is parsed as a `git fetch` option (:64). Only users with write access can dispatch, so this is bounded.

Conditions (each has a check that must pass):
- C1. Pin both inputs and record them. On publish, `osionos_ref` must be 40 hex characters (`^[0-9a-f]{40}$`, checked in the renderer job). The grobase router must be built from a recorded SHA, not the moving `origin/develop` (:72-75). Both SHAs and the asap SHA must be appended to the release body.
  Check: `gh release view asap-local-v<v> -R Univers42/asap --json body -q .body | grep -cE '[0-9a-f]{40}'` returns 3 or more.
- C2. The Intel macOS build never runs the tour: :163 launches only `mac-arm64`. Either run the tour on an x64 macOS runner (`macos-13`) or drop `--x64` and the Intel row from RELEASE-NOTES.md.
  Check: `grep -c 'mac/\|macos-13' .github/workflows/osionos-desktop-release.yml` ≥1, or `grep -c Intel apps/osionos-electron/RELEASE-NOTES.md` = 0.
- C3. Turn off the Electron fuses RunAsNode, EnableNodeOptionsEnvironmentVariable and EnableNodeCliInspectArguments in afterPack, before the ad-hoc signature is applied. Reason: on macOS the user grants ~/Documents access to this binary, and RunAsNode lets any same-uid process reuse that grant. electron-builder 25.1.8 has no `electronFuses` option, so this needs `@electron/fuses` (rung 6, Electron's own package; record it in the commit). Do not ship `--remote-debugging-port` in any launcher. The tour passes it on the command line, which is fine.
  Check: `npx @electron/fuses read --app <packaged binary>` on each OS shows all three Disabled, and the tour still passes.
- C4. Put verification before any bypass in RELEASE-NOTES.md. The `gh attestation verify` step goes first and must be phrased as "only after it passes". The notes must also state that the app includes a terminal window (`terminalWindowFor("files")`, desktop-pty.js:24). Replace the blanket `xattr -dr com.apple.quarantine` with "Open Anyway" only, because the quarantine strip teaches the habit that C-24 warned about.
  Check: `grep -n 'attestation verify\|Open Anyway\|xattr\|terminal' apps/osionos-electron/RELEASE-NOTES.md` shows verify above the table, 0 `xattr` lines and 1 terminal line.
- C5. Publish only from `refs/heads/main` or `refs/heads/develop`.
  Check: `grep -n "if: inputs.publish" .github/workflows/osionos-desktop-release.yml` shows a `github.ref` clause.

Residual risk, accepted: same-uid malware can already read ~/Documents/ASAP on Linux and Windows. SHA256SUMS on the same page does not protect against a fake page; the attestation does. Pulling a release does not recall copies already downloaded.
Reopen when: signing identities exist (then sign and notarize), or the files edition gains a network listener or an updater. A listener or an updater means this ruling falls back to C-24.
Reopened 2026-12-17 for the updater: ADR 0128 (devil ruling UP1–UP10) pins the release workflow's attestation in the app before any download is installed.
