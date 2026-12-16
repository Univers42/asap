// A web app at an address, for a look at ASAP Local's Apps desktop.
// usage: node sample-app.mjs [PORT]   (default 4877, loopback only)
// Its page counts once a second and tells the server, so a held (frozen) page shows as a
// counter that stops: GET /ticks answers how many it has sent.
import http from "node:http";

const port = Number(process.argv[2] ?? 4877);
let ticks = 0;
const PAGE = `<!doctype html><meta charset="utf-8"><title>Sample app</title>
<body style="margin:0;font:600 28px system-ui;background:#0f766e;color:#fff;display:grid;place-items:center;height:100vh">
<div>Sample app<br><span id="n">0</span> ticks</div>
<script>let n = 0; setInterval(() => { n += 1; document.getElementById("n").textContent = n; fetch("/tick"); }, 1000);</script>`;
http.createServer((request, response) => {
  if (request.url === "/tick") { ticks += 1; return response.end("ok"); }
  if (request.url === "/ticks") return response.end(String(ticks));
  if (request.url === "/manifest.webmanifest") return response.writeHead(200, { "Content-Type": "application/manifest+json" }).end(JSON.stringify({ name: "Sample app" }));
  return response.writeHead(200, { "Content-Type": "text/html" }).end(PAGE);
}).listen(port, "127.0.0.1", () => console.log(`sample app on http://127.0.0.1:${port}/`));
