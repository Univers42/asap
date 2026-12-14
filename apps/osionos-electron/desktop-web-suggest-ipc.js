"use strict";
// The web suggestions' channels (ADR 0114 LS18, LS25, LS30). Started only where the web tab is
// on, so a remote profile and the web build have no suggestion path; every channel answers only
// the app's top frame (C12).

const fs = require("node:fs");
const { createSuggester } = require("./desktop-web-suggest");

// LS30's test-only request log: one line per request with the engine and the time, never the
// text (LS29), written only when the smoke sets OSIONOS_SUGGEST_REQUEST_LOG.
const requestLog = (file) => ({ engineId }) => {
  fs.appendFileSync(file, `${JSON.stringify({ engineId, at: Date.now() })}\n`);
};

function startWebSuggest({ ipcMain, allowed, env = process.env, fetch, now }) {
  const file = env.OSIONOS_SUGGEST_REQUEST_LOG;
  const suggester = createSuggester({ fetch, now, onRequest: file ? requestLog(file) : null });
  ipcMain.handle("suggest:query", (event, request) => (allowed(event) ? suggester.query(request) : { queryId: null, suggestions: [] }));
  ipcMain.on("suggest:cancel", (event) => { if (allowed(event)) suggester.cancel(); });
  return suggester;
}

module.exports = { startWebSuggest };
