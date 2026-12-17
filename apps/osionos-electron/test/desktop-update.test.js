"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { parseVersion, isNewer, newestInFeed, listedSha256, releaseUrl, installOf } = require("../desktop-update");

test("versions are plain x.y.z, compared by number", () => {
  assert.deepEqual(parseVersion("0.6.105"), [0, 6, 105]);
  for (const bad of ["0.6", "0.6.1-rc1", "v0.6.1", "0.6.1/../x", "", null, undefined, 6]) assert.equal(parseVersion(bad), null);
  assert.equal(isNewer("0.6.105", "0.6.99"), true);
  assert.equal(isNewer("0.6.99", "0.6.105"), false);
  assert.equal(isNewer("1.0.0", "0.99.99"), true);
  assert.equal(isNewer("0.6.105", "0.6.105"), false, "the same version is not an update");
  assert.equal(isNewer("0.6.106", "0.5.4-ci"), false, "a CI build's version is not compared");
});

test("the feed's newest asap-local release, never another product's tag", () => {
  const atom = [
    '<link rel="alternate" type="text/html" href="https://github.com/Univers42/asap/releases/tag/asap-local-v0.6.99"/>',
    '<link rel="alternate" type="text/html" href="https://github.com/Univers42/asap/releases/tag/asap-local-v0.6.105"/>',
    '<link rel="alternate" type="text/html" href="https://github.com/Univers42/asap/releases/tag/asap-local-v0.6.103"/>',
    '<link rel="alternate" type="text/html" href="https://github.com/Univers42/asap/releases/tag/other-v9.9.9"/>',
    '<link rel="alternate" type="text/html" href="https://github.com/Univers42/asap/releases/tag/asap-local-v1.0.0-rc1"/>',
  ].join("\n");
  assert.equal(newestInFeed(atom), "0.6.105");
  assert.equal(newestInFeed("<feed></feed>"), null);
});

test("SHA256SUMS.txt is matched on the file name, not on letters inside a hash", () => {
  const zip = "ef9a6fcd981f96102b4db4debe52c1c8816a6b2ff6603bd5c68e57aa9d229402";
  const deb = "ce1dbb21e7a91ec588e39dfc141fbd8e51f92856cd41c44be16efa09f4021c66";
  const sums = `${zip}  osionos-0.6.105-arm64-mac.zip\r\n${deb}  osionos-desktop_0.6.105_amd64.deb\n`;
  assert.equal(listedSha256(sums, "osionos-desktop_0.6.105_amd64.deb"), deb);
  assert.equal(listedSha256(sums, "osionos-0.6.105-arm64-mac.zip"), zip);
  assert.equal(listedSha256(sums, "deb"), null);
  assert.equal(listedSha256("nothex  a.deb", "a.deb"), null);
});

test("downloads only come from this repository's release of that version", () => {
  assert.equal(releaseUrl("0.6.106", "SHA256SUMS.txt"), "https://github.com/Univers42/asap/releases/download/asap-local-v0.6.106/SHA256SUMS.txt");
});

const base = { packaged: true, env: {}, windowsStore: false };
const posix = path.posix;
// A file system where every folder is writable, every file is the user's and pkcon is installed.
const open = { canWrite: () => true, isOwnFile: () => true, findCommand: (name) => `/usr/bin/${name}` };
const of = (info, p = posix, probe = open) => installOf({ ...base, ...info }, p, probe);

test("each install picks the release file it came from", () => {
  const mac = of({ platform: "darwin", arch: "arm64", execPath: "/Users/a/Applications/osionos.app/Contents/MacOS/osionos" });
  assert.equal(mac.kind, "mac-zip");
  assert.equal(mac.bundle, "/Users/a/Applications/osionos.app", "the bundle the app runs from, not a fixed /Applications");
  assert.equal(mac.asset("0.6.106"), "osionos-0.6.106-arm64-mac.zip");
  const deb = of({ platform: "linux", arch: "x64", execPath: "/opt/osionos/osionos.bin" });
  assert.equal(deb.kind, "deb");
  assert.equal(deb.launcher, "/opt/osionos/osionos");
  assert.equal(deb.pkcon, "/usr/bin/pkcon");
  assert.equal(deb.asset("0.6.106"), "osionos-desktop_0.6.106_amd64.deb");
  // A Windows host describing Linux still gets Linux paths (desktop CI on windows-latest, 2026-12-17).
  assert.equal(of({ platform: "linux", arch: "x64", execPath: "/opt/osionos/osionos.bin" }, path.win32).launcher, "/opt/osionos/osionos");
  const env = { APPIMAGE: "/home/a/.local/bin/osionos", APPDIR: "/tmp/.mount_osioXYZ" };
  const image = of({ platform: "linux", arch: "x64", execPath: "/tmp/.mount_osioXYZ/osionos.bin", env });
  assert.equal(image.kind, "appimage");
  assert.equal(image.target, "/home/a/.local/bin/osionos");
  assert.equal(image.asset("0.6.106"), "osionos-0.6.106.AppImage");
});

// UP8: the per-user setup restarts a running install with /S --updated --force-run (probe run
// 50066480932 on windows-latest, and the release workflow's Windows step on every build).
test("Windows: only a per-user install (UP8)", () => {
  const env = { LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" };
  const perUser = of({ platform: "win32", arch: "x64", env, execPath: "C:\\Users\\a\\AppData\\Local\\Programs\\osionos\\osionos.exe" }, path.win32);
  assert.equal(perUser.kind, "nsis");
  assert.equal(perUser.asset("0.6.106"), "osionos-Setup-0.6.106.exe");
  const allUsers = of({ platform: "win32", arch: "x64", env, execPath: "C:\\Program Files\\osionos\\osionos.exe" }, path.win32);
  assert.match(allUsers.reason, /all users/);
});

test("an AppImage is replaced only when it is the user's own file in a folder they can write (UP6)", () => {
  const info = { platform: "linux", arch: "x64", execPath: "/tmp/.mount_osioXYZ/osionos.bin", env: { APPIMAGE: "/opt/apps/osionos", APPDIR: "/tmp/.mount_osioXYZ" } };
  assert.match(of(info, posix, { ...open, isOwnFile: () => false }).reason, /not a file of yours/);
  assert.match(of(info, posix, { ...open, canWrite: () => false }).reason, /cannot write to \/opt\/apps/);
  assert.match(of({ ...info, execPath: "/elsewhere/osionos.bin" }).reason, /not a file of yours/, "APPIMAGE set by hand around another binary");
  assert.match(of({ ...info, env: { APPIMAGE: "/opt/apps/osionos" } }).reason, /not a file of yours/, "no APPDIR");
});

test("copies the release cannot update say why instead", () => {
  const reasonOf = (info, p, probe) => of(info, p, probe).reason;
  assert.match(reasonOf({ packaged: false, platform: "linux", arch: "x64", execPath: "/x/electron" }), /from source/);
  assert.match(reasonOf({ platform: "win32", arch: "x64", windowsStore: true, execPath: "C:\\a.exe" }, path.win32), /Microsoft Store/);
  assert.match(reasonOf({ platform: "darwin", arch: "x64", execPath: "/Applications/osionos.app/Contents/MacOS/osionos" }), /Intel/);
  assert.match(reasonOf({ platform: "darwin", arch: "arm64", execPath: "/private/var/folders/x/AppTranslocation/1/d/osionos.app/Contents/MacOS/osionos" }), /Move osionos.app/);
  assert.match(reasonOf({ platform: "darwin", arch: "arm64", execPath: "/Applications/osionos.app/Contents/MacOS/osionos" }, posix, { ...open, canWrite: () => false }), /cannot write to \/Applications/);
  assert.match(reasonOf({ platform: "linux", arch: "arm64", execPath: "/opt/osionos/osionos.bin" }), /x86-64/);
  assert.match(reasonOf({ platform: "linux", arch: "x64", execPath: "/opt/osionos/osionos.bin" }, posix, { ...open, findCommand: () => null }), /PackageKit \(pkcon\).*install\.sh \| sh, or use the AppImage/);
  assert.match(reasonOf({ platform: "linux", arch: "x64", execPath: "/home/a/src/dist/linux-unpacked/osionos.bin" }), /neither/);
  assert.match(reasonOf({ platform: "freebsd", arch: "x64", execPath: "/x" }), /freebsd/);
});
