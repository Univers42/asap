"use strict";
// electron-builder afterPack hook, every OS: turn off the Electron fuses that let another program
// run as this user borrow the app's binary (devil ruling DRAFT-asap-local-release-ruling C3). On
// macOS the user grants this app Documents access, and RunAsNode, NODE_OPTIONS or --inspect would
// let any local process reuse that grant. The terminal runs in a utilityProcess, which needs
// none of them. Then the Linux launcher (linux-launcher.js).
const path = require("node:path");
const { flipFuses, FuseVersion, FuseV1Options } = require("@electron/fuses");
const { Arch } = require("electron-builder");
const linuxLauncher = require("./linux-launcher.js");
const makeSpawnHelperExecutable = require("./make-spawn-helper-executable.js");

function electronBinary({ appOutDir, electronPlatformName, packager }) {
  const name = packager.appInfo.productFilename;
  if (electronPlatformName === "darwin" || electronPlatformName === "mas") return path.join(appOutDir, `${name}.app`);
  if (electronPlatformName === "win32") return path.join(appOutDir, `${name}.exe`);
  return path.join(appOutDir, packager.executableName);
}

async function afterPack(context) {
  const binary = electronBinary(context);
  if (context.electronPlatformName === "darwin") {
    // With install scripts skipped, the tarball's non-executable mode survives into the bundle.
    await makeSpawnHelperExecutable(
      path.join(binary, "Contents", "Resources", "app.asar.unpacked", "node_modules", "node-pty"),
      Arch[context.arch],
    );
  }
  await flipFuses(binary, {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: context.electronPlatformName === "darwin",
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
  });
  await linuxLauncher(context);
}

module.exports = afterPack;
module.exports.default = afterPack;
