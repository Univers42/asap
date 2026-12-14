// The `why` a refusal carries beside its code (research/asap-machines/WRITES-CONTRACT.md "why"). The
// set is closed and each why travels with one code, so the frame can word a refusal without main ever
// sending free text. Only the local whys and the host actions' whys live here.
import { FsWireError, fsFail } from "./.generated/hostfs/fs-errors.mjs";

const LOCAL_WHY = Object.freeze({
  "no-trash": "Io",
  link: "Unsupported",
  git: "PermissionDenied",
  page: "ReadOnly",
  "too-large": "TooLarge",
  "name-clash": "AlreadyExists",
  // ADR 0109: a path with a control character, a host action on a machine root, a terminal ticket that
  // does not resolve, a window already at its terminal cap.
  "unsafe-name": "PermissionDenied",
  machine: "Unsupported",
  ticket: "PermissionDenied",
  "terminal-full": "NoSpace",
  // ADR 0112: a preview of another type or of a folder, on a machine root, in a build with no web tab.
  "not-previewable": "Unsupported",
  "machine-root": "Unsupported",
  "no-web-tab": "Unsupported",
  // ADR 0113 BF12: main's own bookkeeping or the engine logins, refused by name before any mint.
  private: "PermissionDenied",
  // ADR 0113 BF45: a second "Download a copy" while one is running in the same frame.
  busy: "Interrupted",
});

/** The refusal for `why`, with the code the contract pairs it with; an unknown why is a bug here. */
export function refusedFor(why) {
  if (!Object.hasOwn(LOCAL_WHY, why)) throw new Error(`no such why: ${why}`);
  const error = new FsWireError(LOCAL_WHY[why]);
  error.why = why;
  return error;
}

/** The wire answer for any thrown refusal: `{error}`, plus `why` when one was named. */
export function refusalOf(cause) {
  const failed = fsFail(cause);
  return failed.why ? { error: failed.wireCode, why: failed.why } : { error: failed.wireCode };
}
