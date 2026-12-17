"use strict";
// PP7d (devil ruling S9): a program pane over ASAP would keep the keyboard while one of main's
// boxes asks the owner something. main takes Electron's dialog once, here, so every box it shows
// first hides the panes (a focused one hands the keyboard to ASAP) and brings them back after the
// answer. Nothing of the panes loads for this: the hook stays empty until they connect (ZF-12).
//
// Caveat: the Sync variants and showErrorBox block main's loop before an X round trip can hide a
// pane, so they pass through uncovered; main shows them only at launch and on a failed update.
// Caveat: a pane placed while a box is up from before the panes connected is not covered.

const COVERED = ["showMessageBox", "showOpenDialog", "showSaveDialog", "showCertificateTrustDialog"];

function createBoxCover(dialog) {
  let hook = null;
  async function covered(show) {
    const cover = hook;
    const uncover = cover ? await cover().catch(() => null) : null;
    try {
      return await show();
    } finally {
      await uncover?.().catch(() => undefined);
    }
  }
  const wrapped = Object.create(dialog);
  for (const name of COVERED) {
    if (typeof dialog[name] === "function") wrapped[name] = (...args) => covered(() => dialog[name](...args));
  }
  return {
    dialog: wrapped,
    coverWith(fn) {
      hook = fn;
      return () => { if (hook === fn) hook = null; };
    },
  };
}

module.exports = { createBoxCover };
