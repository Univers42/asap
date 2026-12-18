"use strict";

// The programs on this computer (ruling apps-os AO109–AO120): what each OS's listing folders
// show, the owner's own path, the cache and its re-check, how a program is started, its icon,
// and the channel's refusals.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { startSystemApps } = require("../desktop-system-apps");

const NATIVE = path.join(__dirname, "..", "native");
// The Linux listing reads POSIX lists (XDG_DATA_DIRS split on ":"), which a Windows path with its
// drive letter cannot be; that code runs on Linux only, so its tests do too.
const POSIX_ONLY = { skip: process.platform === "win32" ? "Linux listing folders are POSIX paths" : false };
const load = (file) => import(pathToFileURL(path.join(NATIVE, file)).href);
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
let root;

before(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "system-apps-")); });
after(() => fs.rmSync(root, { recursive: true, force: true }));

const put = (file, content = "") => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
};
const entry = (name, extra = "") => `[Desktop Entry]\nType=Application\nName=${name}\nExec=${name.toLowerCase()} %U\n${extra}\n[Desktop Action new]\nName=Other\n`;

function linuxHome(name) {
  const home = path.join(root, name);
  const dataHome = path.join(home, ".local", "share");
  const sys = path.join(home, "usr-share");
  const env = { XDG_DATA_HOME: dataHome, XDG_DATA_DIRS: sys, PATH: "", LANG: "fr_FR.UTF-8", ORIGINAL_XDG_CURRENT_DESKTOP: "GNOME", XDG_CURRENT_DESKTOP: "Unity" };
  return { home, env, user: path.join(dataHome, "applications"), sys: path.join(sys, "applications") };
}

async function service(platform, { home, env }, extra = {}) {
  const { createSystemApps } = await load("systemApps.mjs");
  const ran = [];
  const state = path.join(home, "state");
  const apps = createSystemApps({
    file: path.join(state, "system-apps.json"), cacheFile: path.join(state, "cache.json"), iconDir: path.join(state, "icons"),
    platform, env, home, platformIcon: async () => PNG,
    run: async (command, args, childEnv) => { ran.push([command, args, childEnv]); return 0; }, shares: [], ...extra,
  });
  return { apps, ran };
}

describe("Linux desktop entries (AO112, AO118)", POSIX_ONLY, () => {
  it("lists what the menu shows, localized, the user's folder masking the system's", async () => {
    const at = linuxHome("lin1");
    put(path.join(at.sys, "org.gnome.Terminal.desktop"), entry("Terminal", "Name[fr]=Terminal FR\nIcon=utilities-terminal"));
    put(path.join(at.sys, "hidden-here.desktop"), entry("Shown below"));
    put(path.join(at.user, "hidden-here.desktop"), entry("Masked", "Hidden=true"));
    put(path.join(at.sys, "kde-only.desktop"), entry("Kde", "OnlyShowIn=KDE;"));
    put(path.join(at.sys, "no-display.desktop"), entry("Nope", "NoDisplay=true"));
    put(path.join(at.sys, "link.desktop"), "[Desktop Entry]\nType=Link\nName=Web\nURL=https://x\n");
    put(path.join(at.sys, "vendor", "tool.desktop"), entry("Tool"));
    const { apps } = await service("linux", at);
    const view = await apps.list();
    assert.deepEqual(view.apps.map((a) => [a.name, a.kind, a.source]), [["Terminal FR", "desktop", "system"], ["Tool", "desktop", "system"]]);
    assert.ok(view.apps.every((a) => /^d[0-9a-f]{16}$/u.test(a.id) && !("path" in a) && !("wmClass" in a) && !("terminal" in a) && !("classDeclared" in a)), "the page gets ids, never paths (AO109)");
    assert.equal(await apps.windowClass(view.apps[0].id), "terminal", "Exec=terminal %U");
    assert.deepEqual(await apps.windowMatch(view.apps[0].id), { cls: "terminal", declared: false, terminal: false }, "Exec=terminal %U");
    assert.equal(await apps.windowClass("d0000000000000000"), null);
    assert.equal(await apps.windowMatch("d0000000000000000"), null);
  });

  it("answers from the cache, then reads a changed folder again (AO113, AO114)", async () => {
    const at = linuxHome("lin2");
    put(path.join(at.sys, "a.desktop"), entry("Alpha"));
    const first = await service("linux", at);
    assert.equal((await first.apps.list()).apps.length, 1);
    assert.equal(await first.apps.refresh(), null, "nothing changed: no new list");
    const again = await service("linux", at);
    put(path.join(at.sys, "b.desktop"), entry("Beta"));
    assert.equal((await again.apps.list()).apps.length, 1, "the cache answers first");
    const fresh = await again.apps.refresh();
    assert.deepEqual(fresh.apps.map((a) => a.name), ["Alpha", "Beta"]);
  });

  it("starts an entry with gio and the session's environment, no argument of the page's (AO110, AO116)", async () => {
    const at = linuxHome("lin3");
    put(path.join(at.sys, "a.desktop"), entry("Alpha"));
    const bin = path.join(at.home, "bin");
    put(path.join(bin, "gio"), "#!/bin/sh\n");
    fs.chmodSync(path.join(bin, "gio"), 0o755);
    at.env = { ...at.env, PATH: bin, ELECTRON_RUN_AS_NODE: "1", NODE_OPTIONS: "--inspect" };
    const { apps, ran } = await service("linux", at);
    const [app] = (await apps.list()).apps;
    assert.deepEqual(await apps.launch(app.id), { ok: true });
    const [command, args, env] = ran[0];
    assert.deepEqual([command, args], [path.join(bin, "gio"), ["launch", path.join(at.sys, "a.desktop")]]);
    assert.equal(env.XDG_CURRENT_DESKTOP, "GNOME");
    assert.ok(!("ELECTRON_RUN_AS_NODE" in env) && !("NODE_OPTIONS" in env) && !("ORIGINAL_XDG_CURRENT_DESKTOP" in env));
    assert.deepEqual(await apps.launch("d0000000000000000"), { ok: false, reason: "gone" });
  });

  it("leaves out an entry whose TryExec is not installed, and shows it once it is", async () => {
    const at = linuxHome("lin6");
    const bin = path.join(at.home, "bin");
    const tool = (name, mode) => fs.chmodSync(put(path.join(bin, name), "#!/bin/sh\n"), mode);
    put(path.join(at.sys, "gone.desktop"), entry("Gone", "TryExec=coredumpctl"));
    put(path.join(at.sys, "here.desktop"), entry("Here", "TryExec=here"));
    put(path.join(at.sys, "absolute.desktop"), entry("Absolute", `TryExec=${path.join(bin, "absolute")}`));
    tool("here", 0o755);
    tool("absolute", 0o644);
    at.env = { ...at.env, PATH: bin };
    const { apps } = await service("linux", at);
    assert.deepEqual((await apps.list()).apps.map((a) => a.name), ["Here"], "a missing name on PATH, or a path that is not executable");
    tool("coredumpctl", 0o755);
    fs.chmodSync(path.join(bin, "absolute"), 0o755);
    assert.deepEqual((await apps.list()).apps.map((a) => a.name), ["Absolute", "Gone", "Here"], "checked on each list, not cached");
  });

  it("refuses with no launcher rather than reading Exec", async () => {
    const at = linuxHome("lin4");
    put(path.join(at.sys, "a.desktop"), entry("Alpha"));
    const { apps, ran } = await service("linux", at);
    const [app] = (await apps.list()).apps;
    assert.deepEqual(await apps.launch(app.id), { ok: false, reason: "no_launcher" });
    assert.equal(ran.length, 0);
  });

  it("finds a theme icon, refuses a file that only claims to be one, and caches the answer (AO115)", async () => {
    const at = linuxHome("lin5");
    put(path.join(at.sys, "a.desktop"), entry("Alpha", "Icon=alpha"));
    put(path.join(at.sys, "b.desktop"), entry("Beta", `Icon=${put(path.join(at.home, "secret.png"), "not a png")}`));
    put(path.join(at.env.XDG_DATA_HOME, "icons", "hicolor", "64x64", "apps", "alpha.png"), PNG);
    const { apps } = await service("linux", at);
    const [alpha, beta] = (await apps.list()).apps;
    assert.equal(await apps.icon(alpha.id), `data:image/png;base64,${PNG.toString("base64")}`);
    assert.equal(await apps.icon(beta.id), null);
    fs.rmSync(path.join(at.env.XDG_DATA_HOME, "icons"), { recursive: true });
    assert.match(await apps.icon(alpha.id), /^data:image\/png/u, "the second ask reads the cache");
  });
});

describe("a desktop entry's window class (program panes PH3)", () => {
  it("is StartupWMClass, else the program Exec starts, past env; main keeps it, the page never sees it", async () => {
    const { parseDesktopEntry, scanRoot } = await load("systemAppScan.mjs");
    const of = (extra) => parseDesktopEntry(`[Desktop Entry]\nType=Application\nName=X\n${extra}\n`).wmClass;
    assert.equal(of("Exec=/usr/bin/code --new %F\nStartupWMClass=Code"), "Code");
    assert.equal(of("Exec=/usr/lib/firefox/firefox %u"), "firefox");
    assert.equal(of("Exec=env GDK_BACKEND=x11 BAMF=1 \"/opt/My App/app\" %U"), "app");
    assert.equal(of("Exec=%U"), null);
    assert.equal(of(""), null);
    const dir = path.join(root, "wm", "applications");
    put(path.join(dir, "k.desktop"), entry("KCalc", "StartupWMClass=kcalc"));
    const scanned = await scanRoot({ dir, kind: "desktop" }, { platform: "linux", masked: new Set(), desktops: [] });
    assert.equal(scanned.apps[0].wmClass, "kcalc");
  });

  it("says whether the entry declared its class and runs in a terminal (LP7, LP11)", async () => {
    const { parseDesktopEntry, scanRoot } = await load("systemAppScan.mjs");
    const of = (extra) => {
      const e = parseDesktopEntry(`[Desktop Entry]\nType=Application\nName=X\n${extra}\n`);
      return [e.wmClass, e.classDeclared, e.terminal];
    };
    assert.deepEqual(of("Exec=htop\nTerminal=true"), ["htop", false, true]);
    assert.deepEqual(of("Exec=kcalc\nStartupWMClass=Kcalc\nTerminal=false"), ["Kcalc", true, false]);
    assert.deepEqual(of("Exec=x\nTerminal=yes"), ["x", false, false], "the spec's boolean is true or false");
    const dir = path.join(root, "term", "applications");
    put(path.join(dir, "htop.desktop"), entry("Htop", "Terminal=true"));
    const scanned = await scanRoot({ dir, kind: "desktop" }, { platform: "linux", masked: new Set(), desktops: [] });
    assert.deepEqual([scanned.apps[0].classDeclared, scanned.apps[0].terminal], [false, true]);
  });
});

describe("the owner's own path (AO111)", POSIX_ONLY, () => {
  it("adds a program and a folder, hides and removes, and starts an added program bare", async () => {
    const at = linuxHome("own1");
    const tool = put(path.join(at.home, "tools", "mytool"), "#!/bin/sh\n");
    fs.chmodSync(tool, 0o755);
    put(path.join(at.home, "tools", "notes.txt"), "x");
    const single = put(path.join(at.home, "Single.AppImage"), "x");
    fs.chmodSync(single, 0o755);
    const { apps, ran } = await service("linux", at);
    await apps.list();
    await apps.addProgram(single);
    await apps.addFolder(path.join(at.home, "tools"));
    let view = await apps.list();
    assert.deepEqual(view.apps.map((a) => [a.name, a.kind, a.source]), [["mytool", "program", "added"], ["Single", "program", "added"]]);
    assert.ok(view.folders.some((f) => f.dir === path.join(at.home, "tools") && f.source === "added"));
    const single1 = view.apps.find((a) => a.name === "Single");
    await apps.launch(single1.id);
    assert.deepEqual(ran[0].slice(0, 2), [single, []]);
    await apps.setHidden(single1.id, true);
    assert.equal((await apps.list()).apps.find((a) => a.id === single1.id).hidden, true);
    assert.deepEqual(await apps.remove("/etc/passwd"), { ok: false, reason: "unknown" });
    await apps.remove(path.join(at.home, "tools"));
    view = await apps.list();
    assert.deepEqual(view.apps.map((a) => [a.name, a.removable]), [["Single", true]]);
    assert.deepEqual(await apps.remove(single1.id), { ok: true });
    assert.deepEqual((await apps.list()).apps, []);
  });
});

describe("macOS and Windows listing folders", () => {
  it("macOS: bundles by name, one folder down, never inside a bundle; opened with open -a", async () => {
    const { scanRoot } = await load("systemAppScan.mjs");
    const dir = path.join(root, "mac", "Applications");
    // Names no runner has in its own /Applications, which the service lists too.
    put(path.join(dir, "Asap Probe.app", "Contents", "Info.plist"), "x");
    put(path.join(dir, "Asap Probe.app", "Contents", "Helpers", "Inner.app", "x"), "x");
    put(path.join(dir, "Utilities", "Asap Tool.app", "Contents", "Info.plist"), "x");
    put(path.join(dir, "readme.txt"), "x");
    const scanned = await scanRoot({ dir, kind: "bundle" }, { platform: "darwin", masked: new Set(), desktops: [] });
    assert.deepEqual(scanned.apps.map((a) => a.name), ["Asap Probe", "Asap Tool"]);
    const { createSystemApps } = await load("systemApps.mjs");
    const ran = [];
    const apps = createSystemApps({ file: path.join(root, "mac", "p.json"), cacheFile: path.join(root, "mac", "c.json"), iconDir: path.join(root, "mac", "i"), platform: "darwin", env: {}, home: path.join(root, "mac", "home"), platformIcon: async () => null, run: async (c, a) => { ran.push([c, a]); return 0; } });
    await apps.addFolder(dir);
    const probe = (await apps.list()).apps.find((a) => a.name === "Asap Probe");
    await apps.launch(probe.id);
    assert.deepEqual(ran[0], ["/usr/bin/open", ["-a", path.join(dir, "Asap Probe.app")]]);
    assert.equal(await apps.bundlePath(probe.id), path.join(dir, "Asap Probe.app"), "the docking backend's process match (S10 QC5)");
    assert.equal(await apps.bundlePath("d0000000000000000"), null);
  });

  it("Windows: Start Menu shortcuts, uninstallers left out, opened by Explorer", async () => {
    const appData = path.join(root, "win", "AppData");
    const menu = path.join(appData, "Microsoft", "Windows", "Start Menu", "Programs");
    put(path.join(menu, "Notepad++.lnk"));
    put(path.join(menu, "Vendor", "Suite.lnk"));
    put(path.join(menu, "Vendor", "Uninstall Suite.lnk"));
    const { apps, ran } = await service("win32", { home: path.join(root, "win"), env: { APPDATA: appData, SystemRoot: "C:\\Windows" } });
    const view = await apps.list();
    assert.deepEqual(view.apps.map((a) => a.name), ["Notepad++", "Suite"]);
    await apps.launch(view.apps[0].id);
    assert.deepEqual(ran.map(([c, a]) => [c, a]), [[path.join("C:\\Windows", "explorer.exe"), [path.join(menu, "Notepad++.lnk")]]]);
  });
});

describe("the channel (AO109, AO117)", POSIX_ONLY, () => {
  it("answers the top frame only, ids of its own shape only, and adds through the dialog only", async () => {
    const at = linuxHome("ipc1");
    put(path.join(at.sys, "a.desktop"), entry("Alpha"));
    const handlers = {};
    let allow = false;
    const dialogs = [];
    await startSystemApps({
      ipcMain: { handle: (channel, fn) => { handlers[channel] = fn; } }, allowed: () => allow, window: () => null,
      dialog: { showOpenDialog: async (_w, options) => { dialogs.push(options); return { canceled: true, filePaths: [] }; } },
      app: {}, nativeImage: {}, nativeDir: NATIVE, stateDir: path.join(at.home, "state"),
      platform: "linux", env: at.env, home: at.home,
    });
    assert.equal(await handlers["systemApps:list"]({}), null);
    assert.deepEqual(await handlers["systemApps:launch"]({}, "d0123456789abcdef"), { ok: false, reason: "off" });
    allow = true;
    const view = await handlers["systemApps:list"]({});
    assert.equal(view.apps[0].name, "Alpha");
    for (const bad of ["/usr/bin/xterm", { id: 1 }, "d0123"]) assert.deepEqual(await handlers["systemApps:launch"]({}, bad), { ok: false, reason: "off" });
    assert.deepEqual(await handlers["systemApps:add-program"]({}, "/usr/bin/xterm"), { ok: false, reason: "canceled" });
    assert.equal(dialogs.length, 1, "the page's argument is ignored: main asks its own dialog");
  });
});

// A stand-in for desktop-opens-as.js: main's box is its own suite (desktop-opens-as.test.js).
function fakeOpensAs() {
  const calls = [];
  const chosen = new Map();
  const web = { kind: "web", origin: "https://example.com", appId: "program-0123456789ab" };
  return {
    calls,
    choose: async (...args) => { calls.push(["choose", ...args]); chosen.set(args[0], web); return { ok: true, opensAs: web }; },
    decorate: async (view) => ({ ...view, apps: view.apps.map((app) => (chosen.has(app.id) ? { ...app, opensAs: chosen.get(app.id) } : app)) }),
    storageOf: async (...args) => { calls.push(["storageOf", ...args]); return { ok: true, bytes: 42 }; },
    forget: async (...args) => { calls.push(["forget", ...args]); },
  };
}

async function channelWith(name, { opensAs, picked = null }) {
  const at = linuxHome(name);
  put(path.join(at.sys, "a.desktop"), entry("Alpha"));
  const handlers = {};
  const sent = [];
  const gate = { allow: false };
  const win = { isDestroyed: () => false, webContents: { send: (channel, message) => sent.push([channel, message]) } };
  await startSystemApps({
    ipcMain: { handle: (channel, fn) => { handlers[channel] = fn; } }, allowed: () => gate.allow, window: () => win,
    dialog: { showOpenDialog: async () => (picked ? { canceled: false, filePaths: [picked] } : { canceled: true, filePaths: [] }) },
    app: {}, nativeImage: {}, nativeDir: NATIVE, stateDir: path.join(at.home, "state"),
    platform: "linux", env: at.env, home: at.home, opensAs,
  });
  return { at, handlers, sent, gate };
}

describe("where a program opens (ruling apps-one-runtime OR11, OR15, OR17)", POSIX_ONLY, () => {
  it("asks main's box with the listed name, never takes an address from the page, and lists the choice after", async () => {
    const opensAs = fakeOpensAs();
    const { handlers, sent, gate } = await channelWith("opens1", { opensAs });
    assert.deepEqual(await handlers["systemApps:chooseOpensAs"]({}, "d0123456789abcdef"), { ok: false, reason: "off" });
    assert.deepEqual(await handlers["systemApps:storageOf"]({}, "d0123456789abcdef"), { ok: false, reason: "off" });
    gate.allow = true;
    const { id } = (await handlers["systemApps:list"]({})).apps[0];
    for (const bad of ["https://example.com", { id }, `${id}0`, null]) {
      assert.deepEqual(await handlers["systemApps:chooseOpensAs"]({}, bad), { ok: false, reason: "off" });
      assert.deepEqual(await handlers["systemApps:storageOf"]({}, bad), { ok: false, reason: "off" });
    }
    assert.deepEqual(await handlers["systemApps:chooseOpensAs"]({}, "d0123456789abcdef"), { ok: false, reason: "unknown_app" });
    assert.deepEqual(opensAs.calls, [], "nothing reaches the box for a refused or unknown id");
    const answer = await handlers["systemApps:chooseOpensAs"]({}, id, "https://evil.example", { origin: "https://evil.example" });
    assert.deepEqual(answer, { ok: true, opensAs: { kind: "web", origin: "https://example.com", appId: "program-0123456789ab" } });
    assert.deepEqual(opensAs.calls, [["choose", id, "Alpha"]], "the page's extra arguments never reach main's box");
    const [channel, listed] = sent.at(-1);
    assert.equal(channel, "systemApps:changed");
    assert.equal(listed.apps[0].opensAs.origin, "https://example.com");
    assert.equal((await handlers["systemApps:list"]({})).apps[0].opensAs.kind, "web");
    assert.deepEqual(await handlers["systemApps:storageOf"]({}, id), { ok: true, bytes: 42 });
  });

  it("forgets where a program opened once the owner takes it off the shelf, and nothing for a refused removal", async () => {
    const opensAs = fakeOpensAs();
    const program = put(path.join(root, "opens2-bin", "tool"), "#!/bin/sh\n");
    const { handlers, gate } = await channelWith("opens2", { opensAs, picked: program });
    gate.allow = true;
    assert.deepEqual(await handlers["systemApps:add-program"]({}), { ok: true });
    const added = (await handlers["systemApps:list"]({})).apps.find((app) => app.name === "tool");
    assert.deepEqual(await handlers["systemApps:remove"]({}, "/etc/passwd"), { ok: false, reason: "unknown" });
    assert.deepEqual(opensAs.calls, []);
    assert.deepEqual(await handlers["systemApps:remove"]({}, added.id), { ok: true });
    assert.deepEqual(opensAs.calls, [["forget", added.id]]);
  });

  it("answers off for both channels where no app view can show a program inside", async () => {
    const { handlers, gate } = await channelWith("opens3", { opensAs: null });
    gate.allow = true;
    const { id } = (await handlers["systemApps:list"]({})).apps[0];
    assert.deepEqual(await handlers["systemApps:chooseOpensAs"]({}, id), { ok: false, reason: "off" });
    assert.deepEqual(await handlers["systemApps:storageOf"]({}, id), { ok: false, reason: "off" });
  });
});
