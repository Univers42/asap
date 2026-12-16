"use strict";
// Main's side of the live server (ADR 0122, ruling html-live-preview HL28-HL30): the box asked on
// every start, and the ops factory hostFsSessions takes, kept so quit can stop every server.
const { showHidden } = require("./desktop-mounts");

// HL29: Cancel is the first button, so it is the default and the Escape answer (askOwner).
const serveBox = ({ name }) => ({
  buttons: ["Cancel", "Start Live Server"],
  message: `Serve “${showHidden(name)}” at a local web address?`,
  detail: `Pages in ${showHidden(name)} can read every file in it and send it to the internet while the server runs.\n\n` +
    "Your browser opens the address. The server stops when you press Stop, after 15 minutes without a request, or when ASAP quits.",
});

/** `{ serve, stopAll }`: serve is the deps factory hostFsSessions takes; stopAll ends every server. */
async function serveSide({ load, home, confirmServe, openUrl }) {
  const { createServeOps } = await load("hostFsServe.mjs");
  let ops = null;
  return {
    serve: (deps) => (ops = createServeOps({ ...deps, home, confirmServe, openUrl })),
    stopAll: () => { if (ops) ops.stopAll(); },
  };
}

module.exports = { serveBox, serveSide };
