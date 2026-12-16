"use strict";
// Which failed page loads the app may load again once by itself (ruling 2026-12-16, WR-10). Main
// decides, because only main sees the request: the page is told a yes or a no, never a reason to parse.
//
// Why a list and a method: a load that died of the network (no route, a lost name, a reset) reached
// nothing or says nothing about the page, so asking again is what the owner would do by hand. A form
// that was being sent is never asked again: a second POST can buy or delete twice. Refused
// connections, certificates, aborts and our own filter's cancels stay with the owner.
//
// Caveat: a GET can change state too (a sign-out link); the retry repeats it once. The method is the
// last main-frame request seen for the view, so a failure reported after a newer request started is
// judged by the newer one (under-reports when that one is a POST). An app's own partition filter that
// never calls noteMainFrameRequest gets no retry at all.

const RETRYABLE = new Set([
  -7, // TIMED_OUT
  -21, // NETWORK_CHANGED
  -101, // CONNECTION_RESET
  -105, // NAME_NOT_RESOLVED
  -106, // INTERNET_DISCONNECTED
  -109, // ADDRESS_UNREACHABLE
  -118, // CONNECTION_TIMED_OUT
  -137, // NAME_RESOLUTION_FAILED
  -324, // EMPTY_RESPONSE
]);

const methods = new WeakMap();

/** Remembers the method of a view's top-frame request, from the partition's onBeforeRequest. */
function noteMainFrameRequest(details) {
  if (details && details.resourceType === "mainFrame" && details.webContents) methods.set(details.webContents, String(details.method).toUpperCase());
}

/** Whether a top-frame load of `contents` that failed with net error `code` may be asked again. */
const isRetryable = (contents, code) => methods.get(contents) === "GET" && RETRYABLE.has(code);

module.exports = { RETRYABLE, noteMainFrameRequest, isRetryable };
