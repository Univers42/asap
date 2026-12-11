"use strict";
// node-pty starts every macOS shell through prebuilds/darwin-<arch>/spawn-helper, and its npm tarball
// ships that file with mode 0644. The builds install with --ignore-scripts, so nothing fixed the
// mode and every packaged terminal failed with "posix_spawnp failed." (measured on the Mac
// 2026-12-11, CI build 48806405175 and the installed 0.6.0). A missing helper fails the build:
// a package whose terminal cannot start must not ship.
const fs = require("node:fs/promises");
const path = require("node:path");

async function makeSpawnHelperExecutable(nodePtyDir, arch) {
  const architectures = arch === "universal" ? ["arm64", "x64"] : [arch];
  for (const architecture of architectures) {
    const helper = path.join(nodePtyDir, "prebuilds", `darwin-${architecture}`, "spawn-helper");
    try {
      const stat = await fs.stat(helper);
      if (!stat.isFile()) throw new Error("expected a regular file");
      await fs.chmod(helper, (stat.mode & 0o777) | 0o111);
    } catch (error) {
      throw new Error(`Cannot make the packaged node-pty spawn-helper executable for ${architecture} at ${helper}: ${error.message}`, { cause: error });
    }
  }
}

module.exports = makeSpawnHelperExecutable;
