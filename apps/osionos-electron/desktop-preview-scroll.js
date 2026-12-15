"use strict";
// ADR 0112 HL10: a live preview keeps its scroll position across the reload. Both halves run in one
// isolated world, whose window and DOM wrappers the page's scripts cannot reach, so a page that
// redefines scrollTo or scrollY changes nothing here. The sources are constants; the only thing
// appended is two integers main validated, never a string the page produced.

// Not 0 (the page's own world) and not 999 (Electron's preload world).
const SCROLL_WORLD = 1071;
// No page is 10 million pixels long; the cap keeps the appended integers short.
const MAX_OFFSET = 1e7;

const CAPTURE_SOURCE = "(() => { const s = document.scrollingElement || document.documentElement; return { x: s.scrollLeft, y: s.scrollTop }; })()";

// Caveat: one retry, on the first ResizeObserver tick within 1 s. A page that grows later than that
// (a slow image, a late script) lands short of the old position.
const RESTORE_SOURCE = `((x, y) => {
  const s = document.scrollingElement || document.documentElement;
  const put = () => { s.scrollLeft = x; s.scrollTop = y; return Math.abs(s.scrollTop - y) < 1 && Math.abs(s.scrollLeft - x) < 1; };
  if (put() || typeof ResizeObserver !== "function") return true;
  const watcher = new ResizeObserver(() => { watcher.disconnect(); clearTimeout(stop); put(); });
  const stop = setTimeout(() => watcher.disconnect(), 1000);
  watcher.observe(document.documentElement);
  return false;
})`;

const offset = (value) => (typeof value === "number" && Number.isFinite(value) ? Math.min(MAX_OFFSET, Math.max(0, Math.round(value))) : null);

/** { x, y } in whole pixels, or null when the answer is not two finite numbers. */
function scrollOf(answer) {
  if (!answer || typeof answer !== "object") return null;
  const x = offset(answer.x);
  const y = offset(answer.y);
  return x === null || y === null ? null : { x, y };
}

async function captureScroll(wc) {
  try {
    return scrollOf(await wc.executeJavaScriptInIsolatedWorld(SCROLL_WORLD, [{ code: CAPTURE_SOURCE }]));
  } catch {
    // The view closed or navigated mid-call: there is nothing to keep.
    return null;
  }
}

async function restoreScroll(wc, position) {
  const at = scrollOf(position);
  if (!at) return;
  try {
    await wc.executeJavaScriptInIsolatedWorld(SCROLL_WORLD, [{ code: `${RESTORE_SOURCE}(${at.x},${at.y})` }]);
  } catch {
    // Same as capture: the page is gone, so the position has nowhere to go.
  }
}

module.exports = { captureScroll, restoreScroll, SCROLL_WORLD, CAPTURE_SOURCE, RESTORE_SOURCE };
