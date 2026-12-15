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

// A slow machine lays the reloaded page out in several passes; a few seconds covers them.
const RESTORE_MS = 3000;

// Caveat: retries on each ResizeObserver tick for RESTORE_MS. A page that reaches its old length
// later than that (a slow image, a late script) lands short; a page that never grows that long
// stays at its new end. The reader's own wheel, key, pointer or touch ends the retries at once.
const RESTORE_SOURCE = `((x, y) => {
  const s = document.scrollingElement || document.documentElement;
  const put = () => { s.scrollLeft = x; s.scrollTop = y; return Math.abs(s.scrollTop - y) < 1 && Math.abs(s.scrollLeft - x) < 1; };
  if (put() || typeof ResizeObserver !== "function") return true;
  const inputs = ["wheel", "keydown", "pointerdown", "touchstart"];
  const end = () => { watcher.disconnect(); clearTimeout(stop); for (const name of inputs) removeEventListener(name, end, true); };
  const watcher = new ResizeObserver(() => { if (put()) end(); });
  const stop = setTimeout(end, ${RESTORE_MS});
  for (const name of inputs) addEventListener(name, end, { capture: true, passive: true });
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

// A view that closed or navigated mid-call rejects; that is reported and the position dropped.
async function captureScroll(wc, report = () => {}) {
  try {
    return scrollOf(await wc.executeJavaScriptInIsolatedWorld(SCROLL_WORLD, [{ code: CAPTURE_SOURCE }]));
  } catch (error) {
    report(error);
    return null;
  }
}

async function restoreScroll(wc, position, report = () => {}) {
  const at = scrollOf(position);
  if (!at) return;
  try {
    await wc.executeJavaScriptInIsolatedWorld(SCROLL_WORLD, [{ code: `${RESTORE_SOURCE}(${at.x},${at.y})` }]);
  } catch (error) {
    report(error);
  }
}

module.exports = { captureScroll, restoreScroll, SCROLL_WORLD, CAPTURE_SOURCE, RESTORE_SOURCE, RESTORE_MS };
