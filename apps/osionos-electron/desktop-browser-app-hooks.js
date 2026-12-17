"use strict";
// What the web tab's pool asks of the Electron app itself, once per main: a failed partition
// retries, and a second listener would answer twice.

/** BM4 and LP9 on `app`; the returned function hooks them the first time it runs and never again. */
function appHooksOnce({ app, ownsContents, killPreviews }) {
  let hooked = false;
  return () => {
    if (hooked) return;
    hooked = true;
    const electronApp = app || require("electron").app;
    // BM4: with no handler Electron hands a site the first client certificate the owner holds. The
    // web tab answers with none; every other window's prompt stays the app's.
    electronApp.on("select-client-certificate", (event, contents, _url, _list, callback) => {
      if (!ownsContents(contents)) return;
      event.preventDefault();
      callback();
    });
    // LP9. Caveat: a crash or a kill skips before-quit; the tokens die with the process, but what a
    // preview left in its origin's storage stays on disk until the partition is next cleared.
    electronApp.on("before-quit", killPreviews);
  };
}

module.exports = { appHooksOnce };
