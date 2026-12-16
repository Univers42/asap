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
  // #264: a link in the root whose target is outside it.
  "link-outside": "PermissionDenied",
  // ADR 0117 HL14 HL15: Open in Browser on a file that is not an HTML page by its realpath, or the
  // owner's Cancel in its confirm.
  "not-html": "Unsupported",
  declined: "PermissionDenied",
  // ADR 0113 BF45: a second "Download a copy" while one is running in the same frame.
  busy: "Interrupted",
  // Source Control (ADR 0109 U3, ruling WB24-WB36): a folder that is not its own repository (no
  // `.git` directory, a gitfile, a symlink, another owner), no usable git, git's own failure, git past
  // its deadline, no committer identity, a write on a read-only platform, a side that is turned off.
  "not-a-repo": "Unsupported",
  "git-missing": "Unsupported",
  "git-failed": "Io",
  timeout: "Interrupted",
  "git-identity": "PermissionDenied",
  "read-only": "ReadOnly",
  "git-off": "Unsupported",
  // Ruling scm-row-menus SR5: a discard of a path a filter driver (Git LFS) covers.
  "git-filter": "Unsupported",
  // SR3: the file went to the Trash, then git did not restore it.
  "restore-failed": "Io",
  // Run panel (ADR 0109 U4, WB37 WB41): the list changed since it was shown, Windows, a side turned off.
  "task-changed": "Unsupported",
  platform: "Unsupported",
  "tasks-off": "Unsupported",
  // Live server (ADR 0122, HL28 HL30): a folder too broad to serve, a fifth server while four run.
  broad: "PermissionDenied",
  limit: "NoSpace",
  // #233: which end a refused drop or paste lost. The drag's token (ended, past 30 s, revoked or
  // already used), the entry that was dragged or copied, or the folder it was going to.
  "drag-ended": "NotFound",
  "source-gone": "NotFound",
  "target-gone": "NotFound",
});

/** The refusal for `why`, with the code the contract pairs it with; an unknown why is a bug here. */
export function refusedFor(why) {
  if (!Object.hasOwn(LOCAL_WHY, why)) throw new Error(`no such why: ${why}`);
  const error = new FsWireError(LOCAL_WHY[why]);
  error.why = why;
  return error;
}

/** A rejection handler that names a NotFound with `why` and passes every other refusal through. */
export const notFoundAs = (why) => (cause) => {
  throw fsFail(cause).wireCode === "NotFound" ? refusedFor(why) : cause;
};

/** The wire answer for any thrown refusal: `{error}`, plus `why` when one was named. */
export function refusalOf(cause) {
  const failed = fsFail(cause);
  return failed.why ? { error: failed.wireCode, why: failed.why } : { error: failed.wireCode };
}
