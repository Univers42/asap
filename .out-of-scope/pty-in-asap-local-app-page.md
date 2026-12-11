# A pty in ASAP Local's app page is out of scope

- Decided: 2026-12-11 · by devil (ADR 0097)
- Holds while: the files edition's page renders owner files, database rows and AI output, and the main process holds secrets the page must not read

## The concept

Give app://osionos in the files edition the same `osionosDesktop.pty` the FULL edition has, so the panel's terminal is the existing component.

## Why not

- With the pty in the page, a compromised renderer dependency becomes silent code execution as the owner, and every page feature is one write() from the shell. Today it is a keystroke race that a 1 s hold defeats (desktop-terminal-window.js:58-66).
- A shell reads the sealed DB credentials and AI key the page is denied (ADR 0094:10,30).
- A main-process WebContentsView gives the same UX with no pty in the page (ADR 0097).

## Reopen when

The renderer no longer renders untrusted content in-process (it is moved to isolated webviews), or the sealed secrets leave this machine's user account.
