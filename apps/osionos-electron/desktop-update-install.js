"use strict";
// Puts a verified release file in place of the running install, one way per install kind, as the
// one-line installers do (install.sh, install.ps1), then hands the restart to the caller. Every
// step that fails leaves the old install where it was. Rulings UP6–UP8 (devil, 2026-12-17).

// macOS: runs detached after the app quit. Both moves are renames inside the bundle's own folder
// (UP7). The old bundle stays as .osionos.app.previous until the new version has started once.
// Exit 3: the app was still running after 60 s; the staged copy is removed, nothing else changes.
// Exit 4/5: a move failed and the old bundle is back. main spawns it only on its way out (app.exit
// follows at once), so one app run starts at most one. A kill between the two moves leaves only .osionos.app.previous: no data is in
// the bundle, and renaming it back restores the app.
const MAC_SWAP = `pid=$1 app=$2 new=$3 previous=$4 tries=\${5:-600}
n=0
while kill -0 "$pid" 2>/dev/null; do
  n=$((n + 1))
  [ "$n" -le "$tries" ] || { rm -rf "$(dirname "$new")"; exit 3; }
  sleep 0.1
done
rm -rf "$previous"
mv "$app" "$previous" || { open "$app"; exit 4; }
if ! mv "$new" "$app"; then
  rm -rf "$app"
  mv "$previous" "$app"
  open "$app"
  exit 5
fi
rm -rf "$(dirname "$new")"
open "$app"`;

// Waits for the child to start, so a refused spawn is reported before the app quits.
const started = (child) => new Promise((resolve, reject) => {
  child.once("spawn", resolve);
  child.once("error", reject);
});

// Windows (UP8): only a per-user install, which the setup updates without asking for elevation.
// /S --updated --force-run: silent, keeps the install folder and mode it finds in the registry,
// closes the running app, starts the new one (electron-builder 25 NSIS templates).
async function installNsis({ file, spawn }) {
  const child = spawn(file, ["/S", "--updated", "--force-run"], { detached: true, stdio: "ignore" });
  await started(child);
  child.unref();
  return { restart: "installer" };
}

const plistValue = async (execFile, plist, key) => (await execFile("plutil", ["-extract", key, "raw", "-o", "-", plist])).stdout.trim();

async function installMacZip({ file, version, bundle, fs, path, execFile, spawn, pid }) {
  const parent = path.dirname(bundle);
  const stage = await fs.promises.mkdtemp(path.join(parent, ".osionos-update-"));
  try {
    await execFile("ditto", ["-x", "-k", file, stage]);
    const fresh = path.join(stage, "osionos.app");
    const plist = path.join(fresh, "Contents", "Info.plist");
    const [id, own, shown] = await Promise.all([plistValue(execFile, plist, "CFBundleIdentifier"),
      plistValue(execFile, path.join(bundle, "Contents", "Info.plist"), "CFBundleIdentifier"), plistValue(execFile, plist, "CFBundleShortVersionString")]);
    if (id !== own || shown !== version) throw new Error(`the downloaded app is ${id} ${shown}, not ${own} ${version}`);
    const child = spawn("/bin/sh", ["-c", MAC_SWAP, "asap-update", String(pid), bundle, fresh, path.join(parent, ".osionos.app.previous")], { detached: true, stdio: "ignore" });
    await started(child);
    child.unref();
    return { restart: "swap" };
  } catch (e) {
    await fs.promises.rm(stage, { recursive: true, force: true });
    throw e;
  }
}

// Linux AppImage (UP6): the new image is written beside the old one, opened O_EXCL, and renamed
// over it; the running copy keeps its mounted image until it quits.
async function installAppImage({ file, target, fs, path, crypto }) {
  const temp = path.join(path.dirname(target), `.osionos-update-${crypto.randomUUID()}.AppImage`);
  try {
    await fs.promises.copyFile(file, temp, fs.constants.COPYFILE_EXCL);
    await fs.promises.chmod(temp, 0o755);
    await fs.promises.rename(temp, target);
  } catch (e) {
    await fs.promises.rm(temp, { force: true });
    throw e;
  }
  return { restart: "relaunch", execPath: target };
}

// Linux .deb through PackageKit (ruling UP4, re-ruled 2026-12-17): its own admin prompt, "Install
// untrusted local file", no shell, no helper. The package is read again right before, because the
// file sat in a folder of this user's while the confirm box was open.
// Caveat: another program running as this user can swap the file between this check and
// packagekitd reading it, or call pkcon itself; the admin password is the only gate against that.
async function installDeb({ file, version, digest, launcher, pkcon, execFile, fs, crypto }) {
  const fields = Object.fromEntries((await execFile("dpkg-deb", ["-f", file, "Package", "Version"])).stdout
    .split("\n").map((line) => line.split(": ")).filter((pair) => pair.length === 2));
  if (fields.Package !== "osionos-desktop" || fields.Version !== version) {
    throw new Error(`The downloaded package is ${fields.Package} ${fields.Version}, not osionos-desktop ${version}.`);
  }
  const again = crypto.createHash("sha256").update(await fs.promises.readFile(file)).digest("hex");
  if (again !== digest) throw new Error("The downloaded package changed after it was checked; nothing was installed.");
  try {
    await execFile(pkcon, ["install-local", "--allow-untrusted", "--noninteractive", file], { timeout: 15 * 60_000 });
  } catch (e) {
    const said = String(e.stdout || "").trim().split("\n").pop() || e.message;
    throw new Error(`The update was not installed: ${said}`);
  }
  return { restart: "relaunch", execPath: launcher };
}

module.exports = { MAC_SWAP, installNsis, installMacZip, installAppImage, installDeb };
