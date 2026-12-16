"use strict";
// The app health probe against a real Chromium session and real local servers (ruling apps-os
// AO17). The unit tests use a fake session; this is the proof that the fake tells the truth.
//   xvfb-run -a node_modules/.bin/electron --no-sandbox test/smoke/app-health-smoke.cjs
// Opens no window, asks nothing outside 127.0.0.1, exits 0 when every line is PASS.
// Needs native/.generated/omdCodec.mjs (node native/build-codec.mjs).

const http = require("node:http");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { app, session } = require("electron");
const { openProbeSession, PARTITIONS } = require("../../desktop-app-health");

const load = (file) => import(pathToFileURL(path.join(__dirname, "..", "..", "native", file)).href);
const listen = (handler) => new Promise((resolve) => { const server = http.createServer(handler).listen(0, "127.0.0.1", () => resolve(server)); });
let failed = 0;
const say = (name, ok, note = "") => { if (!ok) failed += 1; console.log(`${ok ? "PASS" : "FAIL"} ${name}${note ? ` — ${note}` : ""}`); };

app.whenReady().then(async () => {
  const hits = [];
  const target = await listen((request, response) => { hits.push(`target ${request.url}`); response.end("reached"); });
  const server = await listen((request, response) => {
    hits.push(`${request.url} cookie=${request.headers.cookie ?? "none"}`);
    if (request.url === "/moved") return response.writeHead(302, { Location: `http://127.0.0.1:${target.address().port}/secret` }).end();
    if (request.url === "/big") return response.writeHead(200, { "Content-Length": 8 * 1024 * 1024 }).end(Buffer.alloc(8 * 1024 * 1024));
    return response.writeHead(request.url === "/locked" ? 401 : 200, { "Set-Cookie": "seen=1; Path=/" }).end("ok");
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const [{ createAppProbe }, codec] = await Promise.all([load("appProbe.mjs"), load(".generated/omdCodec.mjs")]);
  const probeSession = openProbeSession(session);
  await probeSession.ready;
  let own = [];
  const probe = createAppProbe({ resolve: probeSession.resolve, request: probeSession.request, classOf: codec.classOfResolvedAddress, ownPorts: () => own });

  const up = await probe({ url: `${base}/`, target: `${base}/health`, network: "loopback" }, null);
  say("a loopback app answers up with the address Chromium connected to", up.outcome === "up" && up.status === 200 && up.resolved === "loopback", JSON.stringify({ outcome: up.outcome, status: up.status, resolved: up.resolved, httpMs: Math.round(up.httpMs) }));
  const locked = await probe({ url: `${base}/`, target: `${base}/locked`, network: "loopback" }, null);
  say("a 401 is an answer", locked.outcome === "up" && locked.status === 401, `status ${locked.status}`);
  await probe({ url: `${base}/`, target: `${base}/health`, network: "loopback" }, null);
  say("no cookie is kept or sent back", hits.every((hit) => hit.endsWith("cookie=none") || hit.startsWith("target")), hits.join(" | "));

  const moved = await probeSession.request(`${base}/moved`);
  await new Promise((resolve) => setTimeout(resolve, 300));
  say("a redirect is answered as 3xx and its target is never asked", moved.status === 302 && !hits.some((hit) => hit.startsWith("target")), `status ${moved.status}`);

  const before = hits.length;
  const strays = await Promise.all(Object.values(PARTITIONS).map((name) => session.fromPartition(name).fetch(`${base}/stray`).then(() => "sent", (e) => String(e.message))));
  say("a URL nobody asked for is cancelled before it leaves, on both sessions", strays.every((stray) => stray.includes("ERR_BLOCKED_BY_CLIENT")) && hits.length === before, strays.join(" | "));

  const spaced = await probeSession.request(`${base}/a b`);
  say("a path with a space is asked as Chromium will report it", spaced.status === 200 && hits.some((hit) => hit.startsWith("/a%20b ")), `status ${spaced.status}`);

  own = [server.address().port];
  const mine = await probe({ url: `${base}/`, target: `${base}/own`, network: "loopback" }, null);
  own = [];
  say("a port this app itself listens on is never asked", mine.outcome === "refused_address" && !hits.some((hit) => hit.startsWith("/own")), mine.outcome);

  const started = performance.now();
  const big = await probeSession.request(`${base}/big`);
  say("an 8 MiB answer is cut short", big.status === 200, `${Math.round(performance.now() - started)} ms`);

  const wrong = await probe({ url: `${base}/`, network: "lan" }, null);
  say("an address recorded as LAN that is loopback gets no request", wrong.outcome === "address_changed" && hits.filter((hit) => hit.startsWith("/ ")).length === 0, wrong.outcome);

  const closed = await listen(() => {});
  const closedUrl = `http://127.0.0.1:${closed.address().port}/`;
  await new Promise((resolve) => closed.close(resolve));
  const down = await probe({ url: closedUrl, network: "loopback" }, null);
  say("a closed port reads unreachable", down.outcome === "unreachable" && down.error === "net::ERR_CONNECTION_REFUSED", `${down.outcome} ${down.error}`);

  const gone = await probe({ url: "http://no-such-host.invalid/", network: "named" }, null);
  say("a name that does not resolve reads unresolved", gone.outcome === "unresolved", gone.outcome);

  const controller = new AbortController();
  const hung = await listen(() => {});
  setTimeout(() => controller.abort(), 200);
  const late = await probe({ url: `http://127.0.0.1:${hung.address().port}/`, network: "loopback" }, null, controller.signal);
  say("a server that never answers reads timeout when the check is aborted", late.outcome === "timeout", late.outcome);

  const drip = await listen((_request, response) => { response.writeHead(200, { "Content-Type": "text/plain" }); response.write("x"); });
  const dripAbort = new AbortController();
  setTimeout(() => dripAbort.abort(), 200);
  const dripStarted = performance.now();
  const dripped = await probe({ url: `http://127.0.0.1:${drip.address().port}/`, network: "loopback" }, null, dripAbort.signal);
  say("a body that never ends is dropped when its check is aborted", performance.now() - dripStarted < 2000, `${dripped.outcome} after ${Math.round(performance.now() - dripStarted)} ms`);

  app.exit(failed === 0 ? 0 : 1);
}).catch((e) => { console.error("FAIL smoke crashed:", e); app.exit(1); });
