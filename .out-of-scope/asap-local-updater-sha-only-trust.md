# Updating ASAP Local on HTTPS plus same-release SHA256SUMS alone is out of scope

- Decided: 2026-12-17 · by devil (desktop updater ruling, UP1)
- Holds while: more than one workflow or person can create a release in Univers42/asap (`.github/workflows/baas-release.yml:198` holds `contents: write`), and no update-signing key exists.

## The concept

The in-app updater trusts the asset because GitHub serves it over HTTPS and its hash appears in SHA256SUMS.txt from the same release.

## Why not

Both files come from the same page. Anyone who can create an `asap-local-v*` release can make them agree: another workflow, a third-party action in it, or a collaborator token. The updater then offers that release to every installed copy, because it picks the highest version. ADR 0093:32 already says the attestation is what authenticates a release.

Reopen when the repo has exactly one identity able to create `asap-local-v*` releases (a tag ruleset plus a single `contents: write` workflow, both proven), or when the owner holds an update-signing key the app pins.
