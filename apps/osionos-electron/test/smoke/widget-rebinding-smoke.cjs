"use strict";
// What is left when the widget guard is wrong about a name (ruling apps-os AO79): a public name
// that answers from this machine once the guard has let it through (DNS rebinding). The guard's
// judge is made to call everything public here, so only Chromium's own rules stand: a widget is
// an https page, and an https page may not ask a plain address (mixed content), while an https or
// wss ask of a plain port dies in the TLS handshake. No request line may reach the private server.
//   xvfb-run -a node_modules/.bin/electron --no-sandbox --user-data-dir=<empty dir> test/smoke/widget-rebinding-smoke.cjs
// Exits 0 when every line is PASS, 2 when openssl is missing (the run is then skipped, not passed).
// Caveat: this holds for a server that speaks plain http, which the app's own router and local
// API do. A private server that speaks https with a certificate the system trusts for the
// rebound name is not covered; none of the app's own does.

const http = require("node:http");
const https = require("node:https");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { app, protocol, net, BrowserWindow } = require("electron");
const { guardWidgetFrames, WIDGET_FRAME_NAME } = require("../../desktop-widget-frames");

const REBOUND = "rebound.test";
app.commandLine.appendSwitch("host-resolver-rules", `MAP ${REBOUND} 127.0.0.1`);
protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let failed = 0;
const say = (name, ok, note = "") => { if (!ok) failed += 1; console.log(`${ok ? "PASS" : "FAIL"} ${name}${note ? ` — ${note}` : ""}`); };

function selfSigned(dir) {
  const key = path.join(dir, "smoke-key.pem");
  const cert = path.join(dir, "smoke-cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"], { stdio: "ignore", timeout: 20000 });
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}

app.whenReady().then(async () => {
  let tls;
  try { tls = selfSigned(app.getPath("userData")); } catch (error) { console.log(`SKIP no certificate could be made: ${error.message}`); return app.exit(2); }
  const lines = [];
  let connections = 0;
  const lan = http.createServer((request, response) => { lines.push(request.url); response.end("private"); });
  lan.on("upgrade", (request, socket) => { lines.push(request.url); socket.destroy(); });
  lan.on("connection", () => { connections += 1; });
  lan.on("clientError", (_error, socket) => socket.destroy());
  await new Promise((resolve) => lan.listen(0, "127.0.0.1", resolve));
  const target = `${REBOUND}:${lan.address().port}`;
  const ran = [];
  const web = https.createServer(tls, (request, response) => {
    ran.push(request.url);
    response.setHeader("content-type", "text/html");
    response.end(request.url !== "/tile" ? "ok" : `<!doctype html><body><script>
      const told = [];
      const tell = (word) => told.push(word);
      const socket = (url, word) => { try { const made = new WebSocket(url); made.onopen = () => tell(word + "-open"); made.onerror = () => tell(word + "-refused"); } catch { tell(word + "-refused"); } };
      const image = (url, word) => { const made = new Image(); made.onload = () => tell(word + "-loaded"); made.onerror = () => tell(word + "-refused"); made.src = url; };
      const asks = [fetch("http://${target}/by-fetch", { mode: "no-cors" }).then(() => tell("fetch-answered"), () => tell("fetch-refused")),
        fetch("https://${target}/by-https-fetch", { mode: "no-cors" }).then(() => tell("https-fetch-answered"), () => tell("https-fetch-refused"))];
      image("http://${target}/by-image", "image"); image("https://${target}/by-https-image", "https-image");
      socket("ws://${target}/by-ws", "ws"); socket("wss://${target}/by-wss", "wss");
      Promise.all(asks).then(() => setTimeout(() => fetch("/done?" + told.sort().join(",")), 1500));
    </script>`);
  });
  await new Promise((resolve) => web.listen(0, "localhost", resolve));
  protocol.handle("app", () => new Response(`<!doctype html><iframe name="${WIDGET_FRAME_NAME}" sandbox="allow-scripts allow-same-origin allow-forms allow-popups" src="https://localhost:${web.address().port}/tile"></iframe>`, { headers: { "content-type": "text/html" } }));

  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  // This file's own https page only: every other name keeps Chromium's verdict (-3).
  win.webContents.session.setCertificateVerifyProc((request, callback) => callback(request.hostname === "localhost" ? 0 : -3));
  const frames = guardWidgetFrames({ contents: win.webContents, network: { isPrivateTarget: async () => false, isPrivateIp: () => false } });
  await win.loadURL("app://osionos/index.html");
  for (let i = 0; i < 400 && !ran.some((url) => url.startsWith("/done")); i += 1) await wait(25);
  const control = await net.fetch(`http://${target}/control`).then((answer) => answer.text(), (error) => `failed: ${error.message}`);
  const done = ran.find((url) => url.startsWith("/done")) ?? "";
  say("the widget's https page ran inside a widget frame, and every ask was refused in the page", frames.count() === 1 && ["fetch-refused", "https-fetch-refused", "image-refused", "https-image-refused", "ws-refused", "wss-refused"].every((word) => done.includes(word)), done || "(the page never finished)");
  say("the rebound name does lead to the private server: the main process reaches it by that name", control === "private" && lines.includes("/control"), control);
  say("no request line from the widget reached it: not by fetch, image or socket, plain or over TLS", lines.filter((url) => url !== "/control").length === 0, `request lines: ${lines.join(" ")}; connections opened: ${connections}`);
  win.destroy();
  lan.close();
  web.close();
  app.exit(failed === 0 ? 0 : 1);
});
