"use strict";
// The permission answer of every session (groot ruling native-views NV0). A session with no handler
// grants everything: on 0.6.105 the app page, the files frame and an https iframe in the app page each
// took a picture of the whole screen with no prompt. Everything is refused except the clipboard and
// the microphone, to the main frame of the app page or of the server the owner chose.

const CLIPBOARD = new Set(["clipboard-read", "clipboard-sanitized-write"]);

// The origin of a URL as Chromium writes it, for app:// too: Node gives every non-web scheme the
// origin "null", which would make two app:// hosts equal.
function originOf(url) {
  try {
    const at = new URL(url);
    return at.host ? `${at.protocol}//${at.host}` : null;
  } catch {
    return null;
  }
}

// Measured on Electron 44.8.0: getUserMedia({audio:true}) asks "media" with mediaTypes ["audio"]; a
// desktop or screen capture, with or without audio, asks with []. A desktop capture of audio alone
// never reaches a handler: Chromium ends the renderer first (bad IPC, reason 263).
// Caveat: "audio" is any audio input, so a trusted main frame that names a PulseAudio/PipeWire
// ".monitor" source by deviceId records what the speakers play. Electron has no device filter for
// getUserMedia; only the app page and the chosen server can ask. Unreproduced (no monitor input here).
const isMicrophoneOnly = (mediaTypes) => Array.isArray(mediaTypes) && mediaTypes.length === 1 && mediaTypes[0] === "audio";

function grants(allowed, { permission, isMainFrame, origin, media }) {
  if (isMainFrame !== true || !allowed.has(originOf(origin))) return false;
  return CLIPBOARD.has(permission) || (permission === "media" && media);
}

/** Sets the request, check and device answers of `ses`. With no `allowedOrigins` it refuses
 *  everything; display capture has no handler at all, so getDisplayMedia stays unsupported. */
function installPermissionDefault(ses, allowedOrigins = []) {
  const allowed = new Set(allowedOrigins.map(originOf).filter(Boolean));
  ses.setPermissionRequestHandler((_contents, permission, callback, details = {}) => {
    callback(grants(allowed, { permission, isMainFrame: details.isMainFrame, origin: details.requestingUrl, media: isMicrophoneOnly(details.mediaTypes) }));
  });
  ses.setPermissionCheckHandler((_contents, permission, requestingOrigin, details = {}) =>
    grants(allowed, { permission, isMainFrame: details.isMainFrame, origin: requestingOrigin, media: details.mediaType === "audio" }));
  ses.setDevicePermissionHandler(() => false);
}

/** Installs the default on every session Electron makes from now on, and on the default session at
 *  ready. Call it before ready: a session made earlier is not seen. */
function guardEverySession({ app, session }, allowedOrigins) {
  app.on("session-created", (ses) => installPermissionDefault(ses, allowedOrigins));
  return app.whenReady().then(() => installPermissionDefault(session.defaultSession, allowedOrigins));
}

module.exports = { installPermissionDefault, guardEverySession };
