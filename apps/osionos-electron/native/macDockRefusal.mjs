// MD14: the host states where docking is off and the program stays in its own window with a line
// saying why. Another Space is not read here: the order list answers it (host not on screen,
// macSettleWatch.mjs host_away). Each state is detected on the Mac before gate-on (test/macdock).

import { execFile } from "node:child_process";

const DEFAULTS_TIMEOUT_MS = 1000;

const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * The reason docking is off for this host, or null. host: { fullScreen, bounds }, displays: the
 * bounds of every display, stageManager: boolean.
 */
export function dockRefusal({ fullScreen, bounds, displays, stageManager }) {
  if (fullScreen) return "fullscreen";
  if (stageManager) return "stage_manager";
  if (displays.filter((display) => overlaps(bounds, display)).length > 1) return "two_displays";
  return null;
}

// Caveat: the preference is what System Settings wrote; a Stage Manager turned on from Control
// Centre a moment ago may not be in it yet (the read is made at each open, so the next open sees
// it). A missing key is the default, off: older macOS says "does not exist", macOS 27 "Could not
// find key" (measured 2026-12-18 on a Mac never switched). Any other failure reads as on — docking
// refused, never docked under Stage Manager; a future wording of "missing" refuses too.
export function readStageManager(exec = execFile) {
  return new Promise((resolve) => {
    exec("/usr/bin/defaults", ["read", "com.apple.WindowManager", "GloballyEnabled"], { timeout: DEFAULTS_TIMEOUT_MS }, (error, out) => {
      if (error) resolve(!/does not exist|Could not find key/.test(String(error.message)));
      else resolve(String(out).trim() === "1");
    });
  });
}
