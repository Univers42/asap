"use strict";
// Where a view laid over the main window goes (ADR 0111 BD10): the terminal and the web tab both
// take the page's rect, and one rule turns it into the view's bounds.

const isFiniteNumber = (n) => typeof n === "number" && Number.isFinite(n);

// The page's rect is CSS pixels relative to the content area; the view wants integer DIP. Edges are
// rounded, not sizes, so the view meets the panel's edges without a gap. Anything malformed, off
// the window or smaller than the caller's minimum is a hide (null).
function viewBounds(rect, zoom, content, min) {
  if (!rect || typeof rect !== "object" || Array.isArray(rect)) return null;
  const { x, y, width, height } = rect;
  if (![x, y, width, height, zoom].every(isFiniteNumber)) return null;
  if (x < 0 || y < 0 || width <= 0 || height <= 0 || zoom <= 0) return null;
  const x0 = Math.round(x * zoom);
  const y0 = Math.round(y * zoom);
  const x1 = Math.min(Math.round((x + width) * zoom), content.width);
  const y1 = Math.min(Math.round((y + height) * zoom), content.height);
  if (x1 - x0 < min.width || y1 - y0 < min.height) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

module.exports = { viewBounds };
