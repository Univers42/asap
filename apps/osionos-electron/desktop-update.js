"use strict";
// The top bar's Update button: finds the newest ASAP Local release, downloads the one file this
// install came from, checks it against the release's SHA256SUMS.txt and installs it the way the
// one-line installers do (install.sh, install.ps1), then restarts the app. Only on a click and a
// confirm in the app's own top frame; never in the background.
// WHY not electron-updater: the builds are unsigned (macOS ad-hoc), and Squirrel.Mac refuses a new
// bundle whose signature does not satisfy the running app's designated requirement, which for an
// ad-hoc build is its own cdhash. The installers' route works unsigned on all three systems.
// Caveat: the SHA-256 proves the file is the one the release lists, not who built it; the
// release's build-provenance attestation proves that, and this does not check it (ADR 0093).
// Caveat: "newest" comes from the repository's release feed, which holds its 10 latest releases;
// if 10 releases of other products follow the last asap-local one, no update is found.

const REPO = "Univers42/asap";
const TAG_PREFIX = "asap-local-v";
const FEED_URL = `https://github.com/${REPO}/releases.atom`;
const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
const SHA256 = /^[0-9a-f]{64}$/;
// The one-line installers, for every case the app cannot update itself.
const BY_HAND = {
  linux: "Update from a terminal: curl -fsSL https://raw.githubusercontent.com/Univers42/asap/main/install.sh | sh",
  darwin: "Update from a terminal: curl -fsSL https://raw.githubusercontent.com/Univers42/asap/main/install.sh | sh",
  win32: "Update from PowerShell: irm https://raw.githubusercontent.com/Univers42/asap/main/install.ps1 | iex",
};
// UP8: off until a per-user setup run with /S --updated --force-run restarted the app on windows-latest.
const WINDOWS_PROVEN = false;

function parseVersion(text) {
  const m = VERSION.exec(typeof text === "string" ? text : "");
  return m ? m.slice(1).map(Number) : null;
}

// True when a is strictly above b; false when either is not a plain x.y.z.
function isNewer(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

function newestInFeed(atom) {
  let newest = null;
  for (const [, v] of String(atom).matchAll(/releases\/tag\/asap-local-v(\d+\.\d+\.\d+)"/g)) {
    if (newest === null || isNewer(v, newest)) newest = v;
  }
  return newest;
}

// The hash SHA256SUMS.txt lists for exactly this file name (a hash may contain the name's letters).
function listedSha256(sums, name) {
  for (const line of String(sums).split(/\r?\n/)) {
    const [hash, file] = line.trim().split(/\s+/);
    if (file === name && SHA256.test(hash)) return hash;
  }
  return null;
}

const releaseUrl = (version, name) => `https://github.com/${REPO}/releases/download/${TAG_PREFIX}${version}/${name}`;

// How this copy was installed, from where it runs; the asset names are the release's (install.sh).
// probe: { isOwnFile(p), canWrite(dir) } over the real file system.
function installOf({ platform, arch, execPath, env, windowsStore, packaged }, hostPath, probe) {
  // The path rules of the platform described, not of the host running this (a test describes all three).
  const path = platform === "win32" ? hostPath.win32 : hostPath.posix;
  if (!packaged) return { reason: "This copy runs from source; updates apply to an installed ASAP Local." };
  if (platform === "win32") {
    if (windowsStore) return { reason: "This copy comes from the Microsoft Store, which updates it." };
    if (arch !== "x64") return { reason: "ASAP Local for Windows is x64 only." };
    // UP8: a per-user install updates without elevation; an all-users one would elevate a file in %TEMP%.
    const own = env.LOCALAPPDATA && path.resolve(env.LOCALAPPDATA, "Programs").toLowerCase() + path.sep;
    if (!own || !execPath.toLowerCase().startsWith(own)) return { reason: "This copy is installed for all users; update it with the setup from the release page." };
    if (!WINDOWS_PROVEN) return { reason: "Updating from inside the app is not available on Windows yet; run the install command again." };
    return { kind: "nsis", asset: (v) => `osionos-Setup-${v}.exe` };
  }
  if (platform === "darwin") {
    if (arch !== "arm64") return { reason: "ASAP Local has no build for Intel Macs." };
    const bundle = path.resolve(execPath, "..", "..", "..");
    if (!bundle.endsWith(".app")) return { reason: "This copy is not inside an .app bundle." };
    if (bundle.includes("/AppTranslocation/")) return { reason: "macOS runs this copy from a temporary place. Move osionos.app to Applications, open it from there, then update." };
    if (!probe.canWrite(path.dirname(bundle))) return { reason: `You cannot write to ${path.dirname(bundle)}, where osionos.app is.` };
    return { kind: "mac-zip", bundle, asset: (v) => `osionos-${v}-arm64-mac.zip` };
  }
  if (platform === "linux") {
    if (arch !== "x64") return { reason: "ASAP Local for Linux is x86-64 only." };
    if (env.APPIMAGE) {
      // UP6: the running binary is inside the image the variable names, which is this user's file.
      const target = env.APPIMAGE;
      if (!env.APPDIR || !execPath.startsWith(env.APPDIR + "/") || !probe.isOwnFile(target)) return { reason: "This AppImage is not a file of yours that ASAP Local can replace." };
      if (!probe.canWrite(path.dirname(target))) return { reason: `You cannot write to ${path.dirname(target)}, where the AppImage is.` };
      return { kind: "appimage", target, asset: (v) => `osionos-${v}.AppImage` };
    }
    const dir = path.dirname(execPath);
    if (dir === "/opt/osionos") {
      const pkcon = probe.findCommand("pkcon");
      if (!pkcon) return { reason: `Updating the .deb install needs PackageKit (pkcon), which this system does not have. ${BY_HAND.linux}, or use the AppImage.` };
      return { kind: "deb", launcher: path.join(dir, "osionos"), pkcon, asset: (v) => `osionos-desktop_${v}_amd64.deb` };
    }
    return { reason: "This copy is neither the .deb install nor an AppImage." };
  }
  return { reason: `No ASAP Local build for ${platform}.` };
}

const ATTESTATIONS = (digest) => `https://api.github.com/repos/${REPO}/attestations/sha256:${digest}`;
const CHECK_CACHE_MS = 60_000;
// The largest release file is about 180 MB (0.6.105); a download that grows past this, or past
// its own Content-Length, is cut before it fills the disk.
const MAX_DOWNLOAD = 1024 * 1024 * 1024;
const UNSAVED = "ASAP Local has changes it could not save yet, so it did not restart and nothing was installed. Save them, then click Update again.";

// The digest the release workflow signed for this file, from the attestation GitHub keeps for this
// SHA256SUMS.txt (UP1). An old release's attestation names only its own version's files.
function trustedDigest(attestations, name, sumsDigest, verify) {
  let last = new Error("GitHub has no attestation for this release; nothing was installed.");
  for (const entry of Array.isArray(attestations) ? attestations.slice(0, 10) : []) {
    try {
      const digests = verify(entry && entry.bundle);
      if (digests.get("SHA256SUMS.txt") === sumsDigest && digests.has(name)) return digests.get(name);
      last = new Error(`The release's attestation does not list ${name}; nothing was installed.`);
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

async function answered(response, what) {
  if (!response.ok) throw new Error(`${what} answered ${response.status}; try again later.`);
  return response;
}

// Streams the file to disk, hashing as it goes; a hash is returned, never trusted here.
async function download({ fetch, fs, crypto }, url, file, progress) {
  const response = await answered(await fetch(url), "GitHub");
  const total = Number(response.headers.get("content-length")) || 0;
  const limit = total || MAX_DOWNLOAD;
  const hash = crypto.createHash("sha256");
  const out = await fs.promises.open(file, "wx", 0o600);
  let received = 0, shown = -1;
  try {
    for await (const chunk of response.body) {
      received += chunk.length;
      if (received > limit) throw new Error(`GitHub sent more than the ${limit} bytes it announced; nothing was installed.`);
      hash.update(chunk);
      await out.write(chunk);
      const percent = total ? Math.min(100, Math.floor((received * 100) / total)) : null;
      if (percent !== shown) { shown = percent; progress({ phase: "download", percent }); }
    }
  } finally {
    await out.close();
  }
  return hash.digest("hex");
}

// check() and install(version) behind the IPC. deps: platform (installOf's first argument),
// version, fetch, fs, os, path, crypto, probe, verify, confirm(state), installers, progress,
// quitThen(finish, target), now().
function createUpdater(deps) {
  const { fetch, fs, os, path, crypto, now = Date.now } = deps;
  let cached = null;
  let busy = false;

  async function check() {
    if (cached && now() - cached.at < CHECK_CACHE_MS) return cached.state;
    const install = installOf(deps.platform, path, deps.probe);
    let state;
    if (install.reason) state = { supported: false, current: deps.version, reason: install.reason };
    else {
      try {
        const latest = newestInFeed(await (await answered(await fetch(FEED_URL), "GitHub's release feed")).text());
        // UP2: an empty answer is "could not check", never "up to date".
        state = latest ? { supported: true, current: deps.version, latest, available: isNewer(latest, deps.version) }
          : { supported: true, current: deps.version, error: "GitHub's release feed lists no ASAP Local release right now; try again later." };
      } catch (e) {
        state = { supported: true, current: deps.version, error: `Could not reach GitHub: ${e.message}` };
      }
    }
    cached = { at: now(), state };
    return state;
  }

  async function verifiedFile(version, name, dir) {
    const sums = await (await answered(await fetch(releaseUrl(version, "SHA256SUMS.txt")), "GitHub")).text();
    const sumsDigest = crypto.createHash("sha256").update(sums).digest("hex");
    const found = await (await answered(await fetch(ATTESTATIONS(sumsDigest), { headers: { Accept: "application/vnd.github+json" } }), "GitHub's attestation API")).json();
    const want = trustedDigest(found && found.attestations, name, sumsDigest, deps.verify);
    if (listedSha256(sums, name) !== want) throw new Error(`SHA256SUMS.txt and the attestation disagree on ${name}; nothing was installed.`);
    const file = path.join(dir, name);
    const got = await download(deps, releaseUrl(version, name), file, deps.progress);
    if (got !== want) throw new Error(`${name} does not match the digest its release workflow signed; nothing was installed.`);
    return { file, digest: want };
  }

  // Nothing is installed until the app is really quitting: quitThen(finish) asks it to quit and
  // runs finish (install, then restart) only once every window closed; a page that refuses to
  // unload (unsaved changes) answers { blocked: true } and the old install stays as it was.
  async function install(version) {
    if (busy) return { ok: false, error: "An update is already running." };
    busy = true;
    let dir = null;
    try {
      const state = await check();
      if (!state.supported || state.error) return { ok: false, error: state.reason || state.error };
      if (!state.available || state.latest !== version) return { ok: false, error: `${version} is not the newest ASAP Local release above ${state.current}.` };
      const target = installOf(deps.platform, path, deps.probe);
      if (!(await deps.confirm({ ...state, kind: target.kind }))) return { ok: false, cancelled: true };
      dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "asap-update-"));
      const { file, digest } = await verifiedFile(version, target.asset(version), dir);
      deps.progress({ phase: "install" });
      const finish = () => deps.installers[target.kind]({ ...target, file, digest, version });
      return (await deps.quitThen(finish, target)).blocked ? { ok: false, error: UNSAVED } : { ok: true };
    } catch (e) {
      // UP1 (d, e): a rate limit or a rotated pin is "could not check", with the way round it.
      const hint = BY_HAND[deps.platform.platform];
      return { ok: false, error: `${e && e.message ? e.message : String(e)}${hint ? `\n${hint}` : ""}` };
    } finally {
      // A quit that went ahead exits inside finish, before this; the next start removes the folder.
      if (dir) await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
      busy = false;
    }
  }

  return { check, install };
}

module.exports = { BY_HAND, UNSAVED, REPO, FEED_URL, parseVersion, isNewer, newestInFeed, listedSha256, releaseUrl, installOf, trustedDigest, createUpdater };
