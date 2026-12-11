"use strict";
// electron-builder afterPack hook, every OS: turn off the Electron fuses that let another program
// run as this user borrow the app's binary (devil ruling DRAFT-asap-local-release-ruling C3). On
// macOS the user grants this app Documents access, and RunAsNode, NODE_OPTIONS or --inspect would
// let any local process reuse that grant. The terminal runs in a utilityProcess, which needs
// none of them. Then the Linux launcher (linux-launcher.js).
const path = require("node:path");
const { flipFuses, FuseVersion, FuseV1Options } = require("@electron/fuses");
const linuxLauncher = require("./linux-launcher.js");

function electronBinary({ appOutDir, electronPlatformName, packager }) {
  const name = packager.appInfo.productFilename;
  if (electronPlatformName === "darwin" || electronPlatformName === "mas") return path.join(appOutDir, `${name}.app`);
  if (electronPlatformName === "win32") return path.join(appOutDir, `${name}.exe`);
  return path.join(appOutDir, packager.executableName);
}

async function afterPack(context) {
  await flipFuses(electronBinary(context), {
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
