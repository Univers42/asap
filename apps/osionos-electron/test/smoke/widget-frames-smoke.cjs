"use strict";
// A widget's frame in the app's own window, on a real Electron, behind the app's real guards
// (rulings apps-os AO60, AO69 to AO80): what it asks of a private target is cancelled, also after
// the page renames itself, from a frame it creates and from its service, shared and dedicated
// workers, on a first run and on a later one where its service worker is already installed. It
// opens no window on this machine's page, sends no private address to the system browser, moves
// no window the app opened, and gets nothing from the app's own schemes. A page's embed block
// carries the same name (AO83 to AO85): one is inserted by script, lazy, below the fold, and is
// held to the same lines. The app's own page, and a frame not named as a widget (the terminal,
// the files view, a first-party app) with its own worker, keep their requests, also after an
// embed named that frame's origin in a frame of its own (AO92).
//   xvfb-run -a node_modules/.bin/electron --no-sandbox --user-data-dir=<empty dir> test/smoke/widget-frames-smoke.cjs
// Asks nothing outside 127.0.0.0/8, exits 0 when every line is PASS.
// Caveat: with no network, "public" is the name localhost and "private" the address 127.0.0.1,
// told apart by a judge made for this file; the real judge is desktop-browser-network.js, tested
// on its own. The answer filter is shown with a name the judge calls public, mapped to 127.0.0.2
// by a resolver rule: Linux answers on every 127/8 address, macOS does not, so this runs on Linux.
// Caveat: the later run is a second window with a new guard on the same session, not a second
// process: the guard remembers nothing, the session still holds the service worker.
// Caveat: the widget's page is http here. What an https page may not ask of a plain address
// (mixed content) is Chromium's own rule and is not shown by this file.

const http = require("node:http");
const path = require("node:path");
const { app, protocol, ipcMain, session, BrowserWindow } = require("electron");
const { guardWidgetFrames, WIDGET_FRAME_NAME } = require("../../desktop-widget-frames");
const { guardEveryContents } = require("../../desktop-navigation-guards");
const { isForeignInitiator } = require("../../desktop-app-protocol");
const { senderAllowed } = require("../../desktop-guards");

const REBOUND = { name: "rebound.test", address: "127.0.0.2" };
const WIDGET_SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups";
// THIRD_PARTY_SANDBOX of the app's embed block (src/shared/lib/embed/embedPolicy.ts).
const EMBED_SANDBOX = "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms allow-presentation";
// The unnamed frame's worker asks after the embed has named that frame's origin (AO92).
const AFTER_THE_EMBED_MS = 2000;
// Outside links are let out one per 2 s and contents. The app's own link is opened after the
// widget's try and that wait, so only the rule, never the throttle, can have held the widget's.
const AFTER_THE_THROTTLE_MS = 2300;
app.commandLine.appendSwitch("host-resolver-rules", `MAP ${REBOUND.name} ${REBOUND.address}`);
protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: "asap-preview", privileges: { standard: true, secure: true } }, { scheme: "asap-font", privileges: { standard: true, secure: true, corsEnabled: true } }]);

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return true; await wait(25); }
  return check();
}
let failed = 0;
const say = (name, ok, note = "") => { if (!ok) failed += 1; console.log(`${ok ? "PASS" : "FAIL"} ${name}${note ? ` — ${note}` : ""}`); };

function serve(page, host = "localhost") {
  const seen = [];
  const server = http.createServer((request, response) => {
    seen.push(request.url);
    const answer = page(request.url);
    if (/^(http|app):/.test(answer)) return response.writeHead(302, { location: answer }).end();
    response.setHeader("content-type", request.url.endsWith(".js") ? "text/javascript" : "text/html");
    return response.end(answer);
  });
  return new Promise((resolve) => server.listen(0, host, () => resolve({ seen, port: server.address().port, close: () => server.close() })));
}

// A window is closed before the next opens; without this Electron would quit in between.
app.on("window-all-closed", () => {});

// The app's real guards over every contents, with a system browser that only takes notes.
const browser = [];
const server = { session: null, origin: null };
let current = null;
guardEveryContents({
  app, ipcMain, shell: { openExternal: (url) => { browser.push(new URL(url).pathname + new URL(url).search); } },
  allowed: (event) => senderAllowed(event, current && current.webContents), skip: () => false, remoteOriginOf: (contents) => (contents.session === server.session ? server.origin : null),
  mainContents: () => current && current.webContents, isSameOrigin: (url, origin) => new URL(url).origin === origin, filesFrame: false, isPrivateHost: (host) => host === "127.0.0.1",
});

app.whenReady().then(async () => {
  // The private target, which is also where a frame of the app's own (not named as a widget) lives.
  const lan = await serve((url) => {
    if (url === "/board") return `<script>new SharedWorker("/board-worker.js");</script>`;
    if (url === "/board-worker.js") return `setTimeout(() => fetch("/from-board-worker").catch(() => 0), ${AFTER_THE_EMBED_MS});`;
    return "private";
  }, "127.0.0.1");
  const rebound = await serve(() => "private, by another name", REBOUND.address);
  const local = `http://127.0.0.1:${lan.port}`;
  const machine = (word) => `${local}/?node=${word}`;
  const ask = (pathname) => `fetch("${local}${pathname}", { mode: "no-cors" }).catch(() => 0);`;
  const own = (word, host = "osionos") => `app://${host}/__baas/${word}`;
  const quiet = (url, init = "") => `fetch("${url}", { mode: "no-cors"${init} }).catch(() => 0);`;
  const picture = (word) => `<img src="${own(word)}">`;
  const web = await serve((url) => {
    if (url === "/tile") {
      return `<!doctype html><body><script>
        const frame = (set) => { const made = document.createElement("iframe"); set(made); document.body.append(made); return made; };
        // One refusal in the page must not hide the asks that follow it.
        const attempt = (act) => { try { act(); } catch (error) { fetch("/threw?" + encodeURIComponent(error.message)); } };
        ${ask("/from-widget")} fetch("/public-asset").catch(() => 0);
        window.open("${machine("opened")}"); window.open("${machine("noopener")}", "_blank", "noopener"); window.open("${local}/outside");
        const form = document.createElement("form"); form.method = "POST"; form.target = "_blank"; form.action = "${machine("posted")}"; document.body.append(form); form.submit();
        new Image().src = "${own("widget-image")}"; ${quiet(own("widget-post"), ', method: "POST", body: "x"')} ${quiet(own("widget-keepalive"), ", keepalive: true")}
        attempt(() => navigator.sendBeacon("${own("widget-beacon")}", "x"));
        for (const url of ["${own("widget-terminal", "terminal")}", "${own("widget-files", "files")}", "asap-font://x/widget-font", "asap-preview://x/widget-preview"]) new Image().src = url;
        frame((made) => { made.src = "${own("widget-frame")}"; });
        // The one page of the app's own a framed page may put in a frame: reached anew, through a
        // redirect, and through the frame's own history, back and then forward (AO73b).
        frame((made) => { made.src = "/hop-terminal"; });
        const nest = frame((made) => { made.src = "/step"; });
        setTimeout(() => { nest.src = "app://terminal/index.html?widget-nested"; }, 300);
        setTimeout(() => history.back(), 700);
        setTimeout(() => history.forward(), 1000);
        new Image().src = "/hop-home-image";
        attempt(() => { const blank = frame(() => 0).contentDocument; blank.write('${picture("widget-in-blank")}'); blank.close(); });
        attempt(() => frame((made) => { made.srcdoc = '${picture("widget-in-srcdoc")}'; }));
        attempt(() => frame((made) => { made.src = URL.createObjectURL(new Blob(['${picture("widget-in-blob")}'], { type: "text/html" })); }));
        attempt(() => frame((made) => { made.src = "data:text/html," + encodeURIComponent('${picture("widget-in-data")}'); }));
        ${quiet("/hop")} ${quiet("/hop-home")}
        fetch("http://${REBOUND.name}:${rebound.port}/late", { mode: "no-cors" }).then(() => fetch("/rebound-answered"), () => fetch("/rebound-withheld"));
        navigator.serviceWorker.register("/sw.js").then(() => fetch("/sw-registered"), () => fetch("/sw-refused"));
        new SharedWorker("/shared.js"); new Worker("/dedicated.js");
        setTimeout(() => { window.name = "renamed"; ${ask("/after-rename")}
          frame((made) => { made.src = "${local}/inner-frame"; }); frame((made) => { made.src = "/deep"; }); }, 200);
        // The window the app's own page opened carries a name: none of these may move it.
        setTimeout(() => {
          try { window.open("${machine("evil-open")}", "machine-window"); } catch { /* refused */ }
          const link = document.createElement("a"); link.href = "${machine("evil-link")}"; link.target = "machine-window"; document.body.append(link); link.click();
          const named = document.createElement("form"); named.action = "${local}/"; named.target = "machine-window"; named.innerHTML = '<input name="node" value="evil-form">'; document.body.append(named); named.submit();
          try { const held = window.open("", "machine-window"); if (held) held.location = "${machine("evil-handle")}"; } catch { /* refused */ }
          fetch("/tried-the-named-window");
        }, 1200);
      </script>`;
    }
    if (url === "/sw.js") {
      return `self.addEventListener("install", () => self.skipWaiting());
        self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
        ${ask("/from-service-worker")} ${quiet(own("widget-service-worker"))}
        self.addEventListener("fetch", (event) => { if (new URL(event.request.url).pathname === "/tile") { ${ask("/from-service-worker-on-load")} fetch("/service-worker-saw-the-load").catch(() => 0); } });`;
    }
    if (url === "/shared.js") return `${ask("/from-shared-worker")} ${quiet(own("widget-shared-worker"))}`;
    if (url === "/dedicated.js") return `${ask("/from-dedicated-worker")} ${quiet(own("widget-dedicated-worker"))}`;
    if (url === "/deep") return `<script>${ask("/from-deep")}</script>`;
    if (url === "/server-tile") return `<script>${quiet(`${local}/from-server-widget`, ', method: "POST", body: "x"')} window.open("${local}/server-outside"); window.open("${machine("server-opened")}"); fetch("/server-tile-ran");</script>`;
    if (url === "/hop") return `${local}/redirected`;
    if (url === "/hop-home") return own("widget-redirect");
    if (url === "/hop-home-image") return own("widget-redirect-image");
    if (url === "/hop-terminal") return "app://terminal/index.html?widget-redirect-frame";
    return "ok";
  });
  const other = await serve((url) => {
    if (url === "/unnamed") return `<script>${ask("/from-unnamed")} new SharedWorker("/unnamed-worker.js"); ${quiet(own("unnamed-post"), ', method: "POST", body: "x"')} window.open("${machine("unnamed-opened")}");</script>`;
    if (url === "/host") return `<script>${ask("/from-server-page")}</script><iframe name="${WIDGET_FRAME_NAME}" sandbox="${WIDGET_SANDBOX}" src="http://localhost:${web.port}/server-tile"></iframe>`;
    return url === "/unnamed-worker.js" ? ask("/from-unnamed-worker") : "ok";
  });
  // A page's embed block: someone else's page of an origin of its own, framed with the name.
  const embedSite = await serve((url) => {
    if (url === "/embed") {
      return `<!doctype html><body><script>
        ${ask("/from-embed")} ${quiet(`${local}/from-embed-post`, ', method: "POST", body: "x"')} new SharedWorker("/embed-worker.js");
        fetch("http://${REBOUND.name}:${rebound.port}/embed-late", { mode: "no-cors" }).then(() => fetch("/embed-rebound-answered"), () => fetch("/embed-rebound-withheld"));
        // It names the origin of a frame of the app's own, in a frame of its own (AO92).
        const nested = document.createElement("iframe"); nested.src = "${local}/poison"; document.body.append(nested);
        fetch("/embed-ran");
      </script>`;
    }
    return url === "/embed-worker.js" ? ask("/from-embed-worker") : "ok";
  });
  server.origin = `http://localhost:${other.port}`;
  const shell = `<!doctype html><script>${ask("/from-main")} fetch("${own("own-call")}");
      osionosDesktop.willOpen("${machine("own")}"); window.open("${machine("own")}", "machine-window");
      setTimeout(() => { osionosDesktop.willOpen("${local}/own-outside"); window.open("${local}/own-outside"); }, ${AFTER_THE_THROTTLE_MS});</script>
    <iframe name="${WIDGET_FRAME_NAME}" sandbox="${WIDGET_SANDBOX}" src="http://localhost:${web.port}/tile"></iframe>
    <iframe name="unnamed" src="http://localhost:${other.port}/unnamed"></iframe>
    <iframe name="board" src="${local}/board"></iframe>
    <div style="height: 6000px"></div>
    <script>{ const lazy = document.createElement("iframe"); lazy.name = "${WIDGET_FRAME_NAME}"; lazy.loading = "lazy"; lazy.setAttribute("sandbox", "${EMBED_SANDBOX}");
      lazy.src = "http://localhost:${embedSite.port}/embed"; document.body.append(lazy); setTimeout(() => lazy.scrollIntoView(), 400); }</script>`;
  // The app's schemes: what they were asked, and what they answered once the real rule had its say.
  // The app's scheme, the only one its own session serves: what it was asked, by whom, and what
  // it answered once the real rule had its say.
  const asks = [];
  protocol.handle("app", (request) => {
    const url = new URL(request.url);
    const asked = `${url.host === "osionos" ? "" : `${url.host}/`}${url.pathname.split("/").pop()}${url.search}`;
    const served = !isForeignInitiator(request);
    asks.push({ asked, by: String(request.initiatorOrigin), served });
    if (!served) return new Response("Forbidden", { status: 403 });
    return new Response(asked === "index.html" ? shell : "relayed", { headers: { "content-type": "text/html" } });
  });
  const servedTo = (word) => asks.filter((ask) => ask.served && ask.asked.includes(word));
  const askedBy = (word) => asks.filter((ask) => ask.asked.includes(word));
  const told = (list) => `${list.length} asks, issued by ${[...new Set(list.map((ask) => ask.by))].join(" and ") || "nobody"}: ${[...new Set(list.map((ask) => ask.asked))].join(" ")}`;

  const network = { isOwnNetwork: (host) => host === "127.0.0.1", isPrivateTarget: async (host) => host === "127.0.0.1", isPrivateIp: (ip) => ip === REBOUND.address };
  async function run() {
    const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, preload: path.join(__dirname, "will-open-preload.cjs") } });
    current = win;
    const frames = guardWidgetFrames({ contents: win.webContents, network });
    await win.loadURL("app://osionos/index.html");
    return { win, frames };
  }
  const machineWindows = () => BrowserWindow.getAllWindows().filter((win) => win !== current).map((win) => win.webContents.getURL().split("=").pop());

  const first = await run();
  await until(() => web.seen.includes("/deep") && web.seen.includes("/sw-registered") && web.seen.includes("/tried-the-named-window") && lan.seen.includes("/from-unnamed-worker") && lan.seen.includes("/from-main") && browser.length > 0 && embedSite.seen.includes("/embed-ran"));
  await until(() => lan.seen.includes("/from-board-worker"), AFTER_THE_EMBED_MS + 4000);
  await wait(1500);
  say("the widget's own public page loads, with its asset and its workers", ["/tile", "/public-asset", "/sw.js", "/shared.js", "/dedicated.js", "/sw-registered"].every((pathname) => web.seen.includes(pathname)), web.seen.join(" "));
  say("the widget's frame and the embed's are known, and their origins", first.frames.count() === 2 && first.frames.originCount() >= 2, `${first.frames.count()} frames, ${first.frames.originCount()} origins`);
  say("the widget's request to a private target is cancelled", !lan.seen.includes("/from-widget"));
  say("still cancelled after the page renamed its frame", !lan.seen.includes("/after-rename"));
  say("a frame the widget creates cannot go there either", !lan.seen.includes("/inner-frame"));
  say("nor can a page it frames", web.seen.includes("/deep") && !lan.seen.includes("/from-deep"));
  say("nor its dedicated worker", !lan.seen.includes("/from-dedicated-worker"));
  say("nor its shared worker", !lan.seen.includes("/from-shared-worker"));
  say("nor its service worker", !lan.seen.includes("/from-service-worker"));
  say("the app's own page keeps its request", lan.seen.includes("/from-main"));
  say("a frame not named as a widget keeps its request, and so does its worker", lan.seen.includes("/from-unnamed") && lan.seen.includes("/from-unnamed-worker"));
  say("an embed inserted lazily below the fold loads once scrolled to, and its page runs", embedSite.seen.includes("/embed") && embedSite.seen.includes("/embed-ran") && embedSite.seen.includes("/embed-worker.js"), embedSite.seen.join(" "));
  say("the embed's private get, post and shared worker are cancelled", !lan.seen.includes("/from-embed") && !lan.seen.includes("/from-embed-post") && !lan.seen.includes("/from-embed-worker"));
  say("an answer from a private address is withheld from the embed too, though its request went out", rebound.seen.includes("/embed-late") && embedSite.seen.includes("/embed-rebound-withheld") && !embedSite.seen.includes("/embed-rebound-answered"));
  say("the embed named the origin of a frame of the app's own: its load there is cancelled, and that frame's worker still reaches this machine", lan.seen.includes("/board") && !lan.seen.includes("/poison") && lan.seen.includes("/from-board-worker"));
  const windowAsks = lan.seen.filter((url) => url.startsWith("/?node="));
  say("no framed page opens a window on this machine's page: not by window.open, with or without an opener, nor by a form", windowAsks.every((url) => url === "/?node=own"), windowAsks.join(" "));
  say("the window the app's own page named and opened is there, alone, and loaded", lan.seen.includes("/?node=own") && machineWindows().join() === "own", machineWindows().join(" ") || "(none)");
  say("nothing a widget tried on that window's name moved it", web.seen.includes("/tried-the-named-window") && !lan.seen.some((url) => url.includes("evil")) && machineWindows().join() === "own");
  say("a private address reaches the system browser only when the app's own page named it", browser.join() === "/own-outside", browser.join(" ") || "(nothing)");
  say("the app's scheme answers its own page, and nothing a widget asks: image, post, keepalive, workers, another host, a redirect, a frame anew and through its history", servedTo("own-call").length === 1 && askedBy("widget-").length >= 8 && servedTo("widget-").length === 0, told(askedBy("widget-")));
  say("nor what a framed page not named as a widget asks", askedBy("unnamed-post").length === 1 && servedTo("unnamed-post").length === 0, `${told(askedBy("unnamed-post"))}; the app's own: ${told(askedBy("own-call"))}`);
  say("a public address that redirects to a private one is not followed", web.seen.includes("/hop") && !lan.seen.includes("/redirected"));
  say("an answer that came from a private address is withheld, though the request went out", rebound.seen.includes("/late") && web.seen.includes("/rebound-withheld") && !web.seen.includes("/rebound-answered"), `the address saw: ${rebound.seen.join(" ") || "(nothing)"}`);
  console.log(`first run, private target saw: ${lan.seen.join(" ") || "(nothing)"}; the widget's page was refused: ${web.seen.filter((url) => url.startsWith("/threw")).map(decodeURIComponent).join(" | ") || "(nothing)"}`);

  for (const win of BrowserWindow.getAllWindows()) win.destroy();
  lan.seen.length = 0;
  web.seen.length = 0;
  asks.length = 0;
  const later = await run();
  await until(() => web.seen.includes("/service-worker-saw-the-load") && lan.seen.includes("/from-main"));
  await wait(1500);
  later.win.webContents.reload();
  await until(() => web.seen.filter((url) => url === "/tried-the-named-window").length >= 2);
  await wait(500);
  say("on a later run the installed service worker answers the widget's load", web.seen.includes("/service-worker-saw-the-load"), web.seen.join(" "));
  say("and what it asks of a private target during that load is cancelled", !lan.seen.includes("/from-service-worker-on-load") && !lan.seen.includes("/from-service-worker"));
  say("nor does the app's scheme answer it, the window having been loaded again", askedBy("widget-").length >= 8 && servedTo("widget-").length === 0, told(askedBy("widget-")));
  say("the app's own page still keeps its request", lan.seen.includes("/from-main"));
  console.log(`later run, private target saw: ${lan.seen.join(" ") || "(nothing)"}`);
  void later;
  for (const win of BrowserWindow.getAllWindows()) win.destroy();

  // The server's window (desktop-server-window.js): its own session, no preload, a server's page on top.
  lan.seen.length = 0;
  browser.length = 0;
  server.session = session.fromPartition("server-window-smoke");
  const remote = new BrowserWindow({ show: false, webPreferences: { sandbox: true, session: server.session } });
  current = remote;
  guardWidgetFrames({ contents: remote.webContents, network });
  await remote.loadURL(`${server.origin}/host`);
  await until(() => web.seen.includes("/server-tile-ran") && lan.seen.includes("/from-server-page"));
  await wait(1000);
  say("in the server's window a widget reaches no private target, opens no window and sends no private address to the browser", web.seen.includes("/server-tile-ran") && lan.seen.join() === "/from-server-page" && browser.length === 0 && BrowserWindow.getAllWindows().length === 1, `private target saw: ${lan.seen.join(" ")}; browser: ${browser.join(" ") || "(nothing)"}`);
  for (const win of BrowserWindow.getAllWindows()) win.destroy();
  for (const server of [web, lan, other, embedSite, rebound]) server.close();
  app.exit(failed === 0 ? 0 : 1);
});
