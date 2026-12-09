"use strict";
// electron-builder afterPack hook: on Linux the packaged `osionos` becomes a small launcher and
// Electron moves to `osionos.bin`. Chromium chooses its sandbox before any JavaScript runs, so a
// helper that is not setuid root on a system that refuses unprivileged user namespaces (Ubuntu
// 24.04's default, any container) aborted every launch of the AppImage: main.js never ran, and
// its own no-sandbox fallback was dead (measured 2026-12-09 in the smoke container, 2/2). The
// launcher keeps the sandbox wherever one can start (setuid helper, as the .deb installs it, or
// working user namespaces) and passes --no-sandbox only where Chromium would abort.
// Caveat: "user namespaces work" is probed with `unshare --user --map-root-user true`; where unshare is missing
// (a minimal distro) the probe fails and the app runs without the sandbox, never the reverse.
const fs = require("node:fs");
const path = require("node:path");

const BIN_SUFFIX = ".bin";

function launcherScript(executableName) {
  return `#!/bin/sh
here=$(dirname "$(readlink -f "$0")")
helper="$here/chrome-sandbox"
if [ -u "$helper" ] && [ "$(stat -c %u "$helper" 2>/dev/null)" = 0 ]; then :
elif unshare --user --map-root-user true 2>/dev/null; then :
else set -- --no-sandbox "$@"; fi
exec "$here/${executableName}${BIN_SUFFIX}" "$@"
`;
}

function installLauncher(appOutDir, executableName) {
  const exe = path.join(appOutDir, executableName);
  fs.renameSync(exe, exe + BIN_SUFFIX);
  fs.writeFileSync(exe, launcherScript(executableName), { mode: 0o755 });
}

async function afterPack(context) {
  if (context.electronPlatformName !== "linux") return;
  installLauncher(context.appOutDir, context.packager.executableName);
}

module.exports = afterPack;
module.exports.default = afterPack;
module.exports.installLauncher = installLauncher;
