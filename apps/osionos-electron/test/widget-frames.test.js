"use strict";
// Widget frames (ruling apps-os AO60): which requests of the app's own window are a widget's,
// and that those, and only those, are kept off this machine and the owner's network.
const test = require("node:test");
const assert = require("node:assert/strict");

const { createWidgetFrames, guardWidgetFrames, WIDGET_FRAME_NAME, NETWORK_URLS, ORIGIN_LIMIT } = require("../desktop-widget-frames");

let nextId = 1;
const frameOf = (parent, name = "") => ({ parent, name, frameTreeNodeId: nextId++, gone: false, isDestroyed() { return this.gone; } });

test("a frame born with the widget name under the top frame is a widget, and so is every frame inside it", () => {
  const main = frameOf(null);
  const frames = createWidgetFrames();
  const widget = frameOf(main, WIDGET_FRAME_NAME);
  const embed = frameOf(main, "embed");
  frames.note(widget, main);
  frames.note(embed, main);
  const inner = frameOf(frameOf(widget));
  assert.equal(frames.owns({ frame: widget }, main), true);
  assert.equal(frames.owns({ frame: inner }, main), true);
  assert.equal(frames.owns({ frame: embed }, main), false);
  assert.equal(frames.owns({ frame: frameOf(embed) }, main), false);
  assert.equal(frames.owns({ frame: main }, main), false);
  assert.equal(frames.owns({}, main), false);
});

test("the page cannot take the mark off by renaming itself, and cannot put one on from inside", () => {
  const main = frameOf(null);
  const frames = createWidgetFrames();
  const widget = frameOf(main, WIDGET_FRAME_NAME);
  frames.note(widget, main);
  widget.name = "renamed-by-the-page";
  assert.equal(frames.owns({ frame: widget }, main), true);
  // A frame deeper than the top frame's children is never marked by its own name.
  const embed = frameOf(main, "embed");
  const nested = frameOf(embed, WIDGET_FRAME_NAME);
  frames.note(embed, main);
  frames.note(nested, main);
  assert.equal(frames.owns({ frame: nested }, main), false);
  // A name given after creation marks nothing: only frame-created is read.
  embed.name = WIDGET_FRAME_NAME;
  assert.equal(frames.owns({ frame: embed }, main), false);
});

test("a widget that is gone is forgotten when the next frame is created, and a frame that throws is nobody's", () => {
  const main = frameOf(null);
  const frames = createWidgetFrames();
  const first = frameOf(main, WIDGET_FRAME_NAME);
  frames.note(first, main);
  assert.equal(frames.count(), 1);
  first.gone = true;
  frames.note(frameOf(main, "other"), main);
  assert.equal(frames.count(), 0);
  const broken = { get parent() { throw new Error("Render frame was disposed"); } };
  assert.equal(frames.owns({ frame: broken }, main), false);
  frames.note(broken, main);
  frames.note(null, main);
  assert.equal(frames.count(), 0);
});

test("a worker asks with no frame: it is a widget's when its origin is one a widget's frame went to", () => {
  const main = frameOf(null);
  const frames = createWidgetFrames();
  const widget = frameOf(main, WIDGET_FRAME_NAME);
  const embed = frameOf(main, "embed");
  frames.note(widget, main);
  frames.noteMove(widget, "https://tool.example/tile", main);
  frames.noteMove(frameOf(widget), "https://cdn.tool.example:8443/inner", main);
  frames.noteMove(embed, "https://nas.lan/", main);
  frames.noteMove(main, "https://top.example/", main);
  frames.noteMove(widget, "about:blank", main);
  frames.noteMove(widget, "not a url", main);
  assert.equal(frames.originCount(), 2);
  assert.equal(frames.owns({ initiatorOrigin: "https://tool.example" }, main), true);
  assert.equal(frames.owns({ frame: null, initiatorOrigin: "https://cdn.tool.example:8443" }, main), true);
  // An embed's own workers, the app's own, and what main itself asks are nobody's.
  assert.equal(frames.owns({ initiatorOrigin: "https://nas.lan" }, main), false);
  assert.equal(frames.owns({ initiatorOrigin: "app://osionos" }, main), false);
  assert.equal(frames.owns({}, main), false);
  // An opaque origin is none the app's own page could have.
  assert.equal(frames.owns({ initiatorOrigin: "null" }, main), true);
  // A frame already gone is judged by who asked.
  const gone = { get parent() { throw new Error("Render frame was disposed"); } };
  assert.equal(frames.owns({ frame: gone, initiatorOrigin: "https://tool.example" }, main), true);
  assert.equal(frames.owns({ frame: gone, initiatorOrigin: "https://nas.lan" }, main), false);
});

test("past the limit of remembered origins every web origin's worker is a widget's: nothing is let through to save memory", () => {
  const main = frameOf(null);
  const frames = createWidgetFrames({ originLimit: 2 });
  const widget = frameOf(main, WIDGET_FRAME_NAME);
  frames.note(widget, main);
  for (const n of [1, 2, 2, 1]) frames.noteMove(widget, `https://o${n}.example/`, main);
  assert.equal(frames.owns({ initiatorOrigin: "https://nas.lan" }, main), false);
  frames.noteMove(widget, "https://o3.example/", main);
  assert.equal(frames.originCount(), 2);
  assert.equal(frames.owns({ initiatorOrigin: "https://o3.example" }, main), true);
  assert.equal(frames.owns({ initiatorOrigin: "https://nas.lan" }, main), true);
  assert.equal(frames.owns({ initiatorOrigin: "app://osionos" }, main), false);
  assert.equal(frames.owns({}, main), false);
  assert.ok(ORIGIN_LIMIT >= 1024);
});

// AO92: a page any collaborator writes is framed with the mark, so what it names in a nested
// frame must not be able to cut the whiteboard's or the terminal's own workers off loopback.
test("an origin on this machine or the owner's network is never remembered, and never covered past the limit", () => {
  const main = frameOf(null);
  const isOwnHost = (host) => ["localhost", "127.0.0.1", "[::1]", "192.168.1.20", "nas.lan"].includes(host);
  const frames = createWidgetFrames({ originLimit: 2, isOwnHost });
  const embed = frameOf(main, WIDGET_FRAME_NAME);
  frames.note(embed, main);
  const nested = frameOf(embed);
  for (const own of ["http://localhost:3002/", "http://127.0.0.1:4877/x", "https://[::1]:8443/", "https://192.168.1.20:8123/", "https://nas.lan/"]) frames.noteMove(nested, own, main);
  assert.equal(frames.originCount(), 0);
  for (const origin of ["http://localhost:3002", "http://127.0.0.1:4877", "https://[::1]:8443", "https://192.168.1.20:8123", "https://nas.lan"]) {
    assert.equal(frames.owns({ initiatorOrigin: origin }, main), false, origin);
  }
  for (const n of [1, 2, 3]) frames.noteMove(nested, `https://o${n}.example/`, main);
  assert.equal(frames.originCount(), 2);
  assert.equal(frames.owns({ initiatorOrigin: "https://anything.example" }, main), true);
  for (const origin of ["http://localhost:3002", "http://127.0.0.1:4877", "https://[::1]:8443", "https://nas.lan"]) {
    assert.equal(frames.owns({ initiatorOrigin: origin }, main), false, `${origin} after the overflow`);
  }
  // The frame itself is still a widget's whatever it asks for: only the frameless judgement changed.
  assert.equal(frames.owns({ frame: nested, initiatorOrigin: "http://localhost:3002" }, main), true);
});

// AO83: the page's embed blocks, its widget tiles and the database kit's embeds are all born with
// one name, written once in the app; a value that drifts from this guard's leaves them unfiltered.
test("the name the app's page gives a frame of someone else's page is the name this guard reads", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const app = path.join(__dirname, "..", "..", "osionos", "app", "src");
  const named = /export const FOREIGN_FRAME_NAME = "([^"]+)";/.exec(fs.readFileSync(path.join(app, "shared", "lib", "embed", "foreignFrame.ts"), "utf8"));
  assert.equal(named && named[1], WIDGET_FRAME_NAME);
  for (const file of [["shared", "ui", "embed", "WebEmbedFrame.tsx"], ["widgets", "apps-desktop", "ui", "WidgetTile.tsx"]]) {
    assert.match(fs.readFileSync(path.join(app, ...file), "utf8"), /<iframe\s+name=\{FOREIGN_FRAME_NAME\}/, file.join("/"));
  }
});

test("the guard judges an origin by the own-network judge it was given", () => {
  const source = require("node:fs").readFileSync(require.resolve("../desktop-widget-frames"), "utf8");
  assert.match(source, /createWidgetFrames\(\{ isOwnHost: network\.isOwnNetwork \}\)/);
});

/** A window's contents and session as the guard uses them, with the hooks it registered. */
function fakeWindow() {
  const hooks = {};
  const main = frameOf(null);
  const contents = {
    mainFrame: main,
    on: (name, listener) => { hooks[name] = listener; },
    session: { webRequest: {
      onBeforeRequest: (filter, listener) => { hooks.before = listener; hooks.beforeUrls = filter.urls; },
      onHeadersReceived: (filter, listener) => { hooks.headers = listener; hooks.headersUrls = filter.urls; },
    } },
  };
  const ask = (hook, details) => new Promise((resolve) => { hooks[hook](details, resolve); });
  return { hooks, main, contents, ask };
}

const PRIVATE_HOSTS = new Set(["192.168.1.20", "127.0.0.1", "nas.lan"]);
const network = {
  isPrivateTarget: async (host) => { if (host === "broken.example") throw new Error("lookup failed"); return PRIVATE_HOSTS.has(host); },
  isPrivateIp: (ip) => PRIVATE_HOSTS.has(ip),
};

test("a widget's request to this machine or the owner's network is cancelled; a public one goes; the app's own are untouched", async () => {
  const { hooks, main, contents, ask } = fakeWindow();
  guardWidgetFrames({ contents, network });
  assert.deepEqual(hooks.beforeUrls, NETWORK_URLS);
  assert.deepEqual(hooks.headersUrls, NETWORK_URLS);
  const widget = frameOf(main, WIDGET_FRAME_NAME);
  hooks["frame-created"]({}, { frame: widget });
  const inner = frameOf(widget);
  assert.deepEqual(await ask("before", { frame: widget, url: "https://tool.example/tile" }), { cancel: false });
  assert.deepEqual(await ask("before", { frame: widget, url: "http://127.0.0.1:4010/api/pages" }), { cancel: true });
  assert.deepEqual(await ask("before", { frame: inner, url: "https://192.168.1.20:8123/" }), { cancel: true });
  assert.deepEqual(await ask("before", { frame: inner, url: "wss://nas.lan/socket" }), { cancel: true });
  // A lookup that fails, and an address that is no network address, fail closed for a widget.
  assert.deepEqual(await ask("before", { frame: widget, url: "https://broken.example/" }), { cancel: true });
  assert.deepEqual(await ask("before", { frame: widget, url: "http://" }), { cancel: true });
  // The app's own page keeps its loopback traffic, and so does a frame that is not a widget.
  assert.deepEqual(await ask("before", { frame: main, url: "http://127.0.0.1:4010/api/pages" }), {});
  assert.deepEqual(await ask("before", { frame: frameOf(main, "embed"), url: "https://192.168.1.20:8123/" }), {});
  assert.deepEqual(await ask("before", { url: "http://127.0.0.1:4010/api/pages" }), {});
  // Offered an address that is not the network's, the guard still refuses a widget (the filter
  // keeps such requests from it; the app's own scheme refuses a framed page by itself, AO73).
  assert.deepEqual(await ask("before", { frame: inner, url: "app://osionos/__baas/rest/v1/pages" }), { cancel: true });
});

test("a window opened from the app's window by anything but its top frame is closed, and what it asks meanwhile is a widget's", async () => {
  const { hooks, main, contents, ask } = fakeWindow();
  guardWidgetFrames({ contents, network });
  const widget = frameOf(main, WIDGET_FRAME_NAME);
  const windowOf = (opener) => { const child = { destroyed: false, destroy() { this.destroyed = true; }, webContents: { opener, mainFrame: frameOf(null) } }; return child; };
  const machine = windowOf(main);
  const fromWidget = windowOf(widget);
  const noOpener = windowOf(null);
  const gone = windowOf(null);
  Object.defineProperty(gone.webContents, "opener", { get() { throw new Error("Render frame was disposed"); } });
  for (const child of [machine, fromWidget, noOpener, gone]) hooks["did-create-window"](child);
  assert.deepEqual([machine, fromWidget, noOpener, gone].map((child) => child.destroyed), [false, true, true, true]);
  const first = (child) => ask("before", { webContents: child.webContents, frame: child.webContents.mainFrame, url: "http://127.0.0.1:4100/?node=x" });
  assert.deepEqual(await first(machine), {}, "the window the top frame opened loads this machine's page");
  for (const child of [fromWidget, noOpener, gone]) assert.deepEqual(await first(child), { cancel: true });
  // A window with an opener is judged by it even when its creation was never reported.
  const unseen = windowOf(frameOf(main, "embed"));
  assert.deepEqual(await first(unseen), { cancel: true });
  assert.deepEqual(await ask("before", { webContents: contents, frame: main, url: "http://127.0.0.1:4010/api/pages" }), {});
});

test("a widget's worker is kept off the owner's network from the moment the frame starts for its origin", async () => {
  const { hooks, main, contents, ask } = fakeWindow();
  guardWidgetFrames({ contents, network });
  const widget = frameOf(main, WIDGET_FRAME_NAME);
  hooks["frame-created"]({}, { frame: widget });
  const fromWorker = (origin, url) => ask("before", { initiatorOrigin: origin, url });
  // Before any frame of the origin: unknown, like any other origin's worker.
  assert.deepEqual(await fromWorker("https://tool.example", "http://192.168.1.20/"), {});
  hooks["did-start-navigation"]({ isMainFrame: true, frame: main, url: "https://top.example/" });
  hooks["did-start-navigation"]({ isMainFrame: false, frame: widget, url: "https://tool.example/tile" });
  hooks["did-redirect-navigation"]({ isMainFrame: false, frame: widget, url: "https://login.example/" });
  assert.deepEqual(await fromWorker("https://tool.example", "http://192.168.1.20/"), { cancel: true });
  assert.deepEqual(await fromWorker("https://login.example", "wss://nas.lan/"), { cancel: true });
  assert.deepEqual(await fromWorker("https://tool.example", "https://api.tool.example/"), { cancel: false });
  assert.deepEqual(await fromWorker("https://top.example", "http://192.168.1.20/"), {});
  // A frame request is a second witness of the origin, should the move not have been reported.
  assert.deepEqual(await ask("before", { frame: widget, resourceType: "subFrame", url: "https://late.example/" }), { cancel: false });
  assert.deepEqual(await fromWorker("https://late.example", "http://127.0.0.1:4010/"), { cancel: true });
  assert.deepEqual(await ask("headers", { initiatorOrigin: "https://tool.example", url: "https://tool.example/", ip: "192.168.1.20" }), { cancel: true });
});

test("the hooks outlive their window: once it is closed nothing throws, and a worker is still judged by its origin", async () => {
  const { hooks, main, contents, ask } = fakeWindow();
  guardWidgetFrames({ contents, network });
  const widget = frameOf(main, WIDGET_FRAME_NAME);
  hooks["frame-created"]({}, { frame: widget });
  hooks["did-start-navigation"]({ isMainFrame: false, frame: widget, url: "https://tool.example/tile" });
  Object.defineProperty(contents, "mainFrame", { get() { throw new TypeError("Object has been destroyed"); } });
  assert.deepEqual(await ask("before", { initiatorOrigin: "https://tool.example", url: "http://127.0.0.1:4010/api/pages" }), { cancel: true });
  assert.deepEqual(await ask("before", { initiatorOrigin: "https://other.example", url: "http://127.0.0.1:4010/api/pages" }), {});
  assert.deepEqual(await ask("before", { frame: frameOf(frameOf(null)), url: "http://127.0.0.1:4010/api/pages" }), {}, "a frame of another window");
  // What cannot be read at all is taken for a widget's.
  const unreadable = { get webContents() { throw new Error("gone"); }, url: "http://127.0.0.1:4010/api/pages" };
  assert.deepEqual(await ask("before", unreadable), { cancel: true });
});

test("an answer that came from a private address is withheld from a widget; one that names no address passes", async () => {
  const { hooks, main, contents, ask } = fakeWindow();
  guardWidgetFrames({ contents, network });
  const widget = frameOf(main, WIDGET_FRAME_NAME);
  hooks["frame-created"]({}, { frame: widget });
  assert.deepEqual(await ask("headers", { frame: widget, url: "https://tool.example/", ip: "203.0.113.9" }), {});
  // A public name that resolved to the owner's network after the request filter looked.
  assert.deepEqual(await ask("headers", { frame: widget, url: "https://tool.example/", ip: "192.168.1.20" }), { cancel: true });
  // A cached answer carries no address: withholding it would blank a widget on every second load.
  assert.deepEqual(await ask("headers", { frame: widget, url: "https://tool.example/" }), {});
  assert.deepEqual(await ask("headers", { frame: main, url: "http://127.0.0.1:4010/", ip: "127.0.0.1" }), {});
});

test("main guards the window before its first page, and only then tells the page it may frame widgets", () => {
  const source = (file) => require("node:fs").readFileSync(require("node:path").join(__dirname, "..", file), "utf8");
  const main = source("main.js");
  const guarded = main.indexOf("guardWindowWidgets(win.webContents);");
  assert.ok(guarded > main.indexOf("const win = new BrowserWindow({") && main.indexOf("const win = new BrowserWindow({") > 0);
  assert.ok(guarded < main.indexOf("win.loadURL(appHome());"));
  // The guard is behind no condition: every edition's window has it. The page is told it may
  // frame widgets only where web security is on (AO76): with it off, a widget reads other sites.
  assert.match(main, /\.\.\.\(webSecurityFor\(EDITION\) \? \["--osionos-widget-frames"\] : \[\]\)\],/);
  // The server's window frames widgets as a browser does, so it is guarded before its first page too (AO77).
  const server = source("desktop-server-window.js");
  assert.ok(server.indexOf("guardWindowWidgets(win.webContents);") > 0 && server.indexOf("guardWindowWidgets(win.webContents);") < server.indexOf("win.loadURL(home);"));
  assert.match(source("preload.js"), /process\.argv\.includes\("--osionos-widget-frames"\) && location\.origin === "app:\/\/osionos" \? \{ widgetFrames: true \}/);
  // The flag follows web security, edition by edition (AO76).
  const { webSecurityFor } = require("../desktop-guards");
  assert.deepEqual(["files", "full", "local"].map(webSecurityFor), [true, true, false]);
  // No certificate is ever accepted on the app's own session: an https ask of a plain private
  // port has to keep failing in the handshake (AO79). The two files below judge sessions of their own.
  const overrides = /setCertificateVerifyProc|certificate-error|ignore-certificate-errors|allow-insecure-localhost/;
  const sources = require("node:fs").readdirSync(require("node:path").join(__dirname, "..")).filter((file) => file.endsWith(".js"));
  assert.deepEqual(sources.filter((file) => overrides.test(source(file))).sort(), ["desktop-app-health.js", "desktop-browser-view.js"]);
  assert.match(source("desktop-app-health.js"), /fromPartition|partition/);
  // The app's own session serves one scheme, and that one refuses a framed page (AO73c).
  const handled = sources.flatMap((file) => [...source(file).matchAll(/(\w+(?:\.\w+)*)\.handle\(("[\w-]+"|[A-Z_]+)/g)].filter((hit) => /protocol$/.test(hit[1])).map((hit) => `${file} ${hit[1]} ${hit[2]}`));
  assert.deepEqual(handled.sort(), ['desktop-browser-partition.js ses.protocol FONT_SCHEME', 'desktop-browser-partition.js ses.protocol PREVIEW_SCHEME', 'main.js protocol "app"']);
  assert.match(source("desktop-app-protocol.js"), /return async \(request\) => \{\s+if \(isForeignInitiator\(request\)\) return new Response\("Forbidden", \{ status: 403/);
  // Electron keeps one listener per hook and session: no other file registers on the window's own.
  const others = require("node:fs").readdirSync(require("node:path").join(__dirname, "..")).filter((file) => file.endsWith(".js") && file !== "desktop-widget-frames.js");
  for (const file of others) assert.doesNotMatch(source(file), /(defaultSession|webContents\.session)\.webRequest\.on(BeforeRequest|HeadersReceived)/, file);
});

test("no desktop source reads or writes a session's cookie store, so a widget's sign-in never becomes the app view's", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.join(__dirname, "..");
  // Ruling apps-os AO63: every call site is listed here with its reason. There is none today.
  const allowed = new Map();
  const sources = [
    ...fs.readdirSync(root).filter((file) => /\.(js|cjs|mjs)$/.test(file)),
    ...fs.readdirSync(path.join(root, "native")).filter((file) => /\.(js|cjs|mjs)$/.test(file)).map((file) => `native/${file}`),
  ];
  assert.ok(sources.includes("desktop-app-views.js") && sources.includes("native/localApi.mjs"));
  for (const file of sources) {
    const found = fs.readFileSync(path.join(root, file), "utf8").match(/\.cookies\s*\.\s*\w+|\bcookies\s*\.\s*(set|get|remove|flushStore)\b/g) ?? [];
    assert.deepEqual(found, allowed.get(file) ?? [], file);
  }
});
