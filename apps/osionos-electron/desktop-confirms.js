"use strict";
// The native boxes the page's requests wait on. Each is the owner's only way to say yes: Cancel is
// the default and the Escape answer, so a page script, a stray Enter or a closed box all say no.
// The texts live here together so one reading shows everything ASAP asks.

const yes = async (dialog, parent, box) => (await dialog.showMessageBox(...parent(), box)).response === 0;

/** The boxes, given Electron's dialog and the window they should sit on (null: none). */
function createConfirms({ dialog, window = () => null }) {
  const onWindow = () => { const win = window(); return win && !win.isDestroyed() ? [win] : []; };
  const free = () => [];
  return {
    // An attach asked for by the app's page: only the owner's click lets the router dial it.
    confirmAttach: ({ engine, name, where }) => yes(dialog, free, {
      type: "question", buttons: ["Attach", "Cancel"], defaultId: 1, cancelId: 1, title: "Attach a database",
      message: `Attach the ${engine} database "${name}"?`, detail: `ASAP will connect to ${where} with the credentials you entered.`,
    }),
    // An AI provider saved by the page (ADR 0094 L4): the host is the URL parser's punycode form, so a
    // look-alike Unicode name shows as xn--….
    confirmProvider: ({ host, loopback }) => yes(dialog, onWindow, {
      type: "question", buttons: ["Use this provider", "Cancel"], defaultId: 1, cancelId: 1, title: "Use an AI provider",
      message: `Send AI prompts to ${host}?`,
      detail: loopback ? `${host} is on this computer: prompts stay on this device.` : `Prompts and the text you ask about will leave this device for ${host}, with the key you entered.`,
    }),
    // A system named by the page (ruling systems-p1 S1): the name and host the owner is about to store.
    confirmSystem: ({ label, host }) => yes(dialog, onWindow, {
      type: "question", buttons: ["Save system", "Cancel"], defaultId: 1, cancelId: 1, title: "Save a system",
      message: `Save the system "${label}"?`, detail: `ASAP will remember ${host} under this name. It connects to nothing now.`,
    }),
  };
}

module.exports = { createConfirms };
