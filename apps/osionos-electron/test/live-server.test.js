// The live server (ADR 0122, ruling html-live-preview HL21-HL34, asap #244): loopback only, its own Host
// and token, same-origin or typed loads only, never a hidden, private or key-named path, no listing,
// fixed headers, the bytes as they are, and every kind of stop closing the port.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "native", "loopbackServer.mjs")).href);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 3]);

/** A served folder beside an outside one, with every name HL26 refuses. */
function siteIn(t) {
  const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "live-server-")));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const site = path.join(scratch, "site");
  const put = (rel, body) => { fs.mkdirSync(path.dirname(path.join(site, rel)), { recursive: true }); fs.writeFileSync(path.join(site, rel), body); };
  put("index.html", "<h1>home</h1>");
  put("app.js", "export const a = 1;\n");
  put("logo.png", PNG);
  put("docs/index.html", "<h1>docs</h1>");
  put("empty/readme.txt", "no index here");
  for (const rel of [".env", "id_rsa", "server.pem", ".git/config", ".asap/state.json", "engine-logins.txt"]) put(rel, "secret");
  fs.writeFileSync(path.join(scratch, "outside.txt"), "outside");
  fs.symlinkSync(path.join(scratch, "outside.txt"), path.join(site, "out-link.txt"));
  fs.symlinkSync(path.join(site, ".env"), path.join(site, "env-link.txt"));
  return { scratch, site };
}

/** One raw request; `host` null sends none. Answers { status, headers, body }. */
function ask(url, { method = "GET", host, headers = {} } = {}) {
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const sent = { ...headers };
    if (host !== null) sent.host = host ?? target.host;
    const request = http.request({ hostname: target.hostname, port: target.port, path: target.pathname + target.search, method, headers: sent, setHost: false, agent: false }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
    });
    request.on("error", reject);
    request.end();
  });
}

/** A request on a raw socket, for paths a URL parser would normalise (`..`). */
function raw(port, line) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1", () => socket.end(`${line}\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`));
    let text = "";
    socket.on("data", (chunk) => { text += chunk; });
    socket.on("end", () => resolve(Number(text.split(" ")[1])));
    socket.on("error", reject);
  });
}

// A firewall may drop a SYN to the LAN address instead of refusing it: no answer in 2 s is not served.
const refusedAt = (port, host = "127.0.0.1") => new Promise((resolve) => {
  const socket = net.connect(port, host);
  socket.setTimeout(2000, () => { socket.destroy(); resolve(true); });
  socket.on("connect", () => { socket.destroy(); resolve(false); });
  socket.on("error", () => resolve(true));
});

async function serving(t, options = {}) {
  const { createLoopbackServers } = await load();
  const servers = createLoopbackServers(options);
  t.after(() => servers.stopAll());
  const { site, scratch } = siteIn(t);
  const started = await servers.start({ root: site, name: "site", rootId: "r1" });
  const port = Number(new URL(started.url).port);
  return { servers, site, scratch, started, port, url: started.url };
}

describe("live server (ADR 0122)", { skip: process.platform === "win32" && "symlinks need admin on Windows" }, () => {
  it("binds 127.0.0.1 only and answers the page under a fresh token (HL21, HL23)", async (t) => {
    const { servers, url, port, site } = await serving(t);
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/p[a-z2-7]{26}\/$/);
    const home = await ask(url);
    assert.equal(home.status, 200);
    assert.equal(home.body.toString(), "<h1>home</h1>");
    assert.equal(await refusedAt(port, "::1"), true, "no IPv6 loopback listener");
    for (const address of Object.values(os.networkInterfaces()).flat().filter((one) => one && !one.internal && one.family === "IPv4")) {
      assert.equal(await refusedAt(port, address.address), true, address.address);
    }
    const second = await servers.start({ root: site, name: "site", rootId: "r1" });
    assert.notEqual(new URL(second.url).pathname, new URL(url).pathname, "each start has its own token");
  });

  it("answers 421 to any other Host or none, before anything else (HL22)", async (t) => {
    const { url, port } = await serving(t);
    for (const host of [`evil.example:${port}`, "127.0.0.1", `127.0.0.1:${port + 1}`, `localhost.:${port}`, null]) {
      const answer = await ask(url, { host });
      assert.equal(answer.status, 421, String(host));
      assert.equal(answer.body.toString(), "421");
    }
    assert.equal((await ask(url, { host: `localhost:${port}` })).status, 200);
  });

  it("answers 404 to a wrong or missing token and sends a bare token to its slash (HL23)", async (t) => {
    const { url, port } = await serving(t);
    const token = new URL(url).pathname.slice(1, -1);
    const other = `p${"a".repeat(26)}`;
    assert.equal((await ask(`http://127.0.0.1:${port}/${other}/index.html`)).status, 404);
    assert.equal((await ask(`http://127.0.0.1:${port}/index.html`)).status, 404);
    assert.equal((await ask(`http://127.0.0.1:${port}/`)).status, 404);
    const bare = await ask(`http://127.0.0.1:${port}/${token}`);
    assert.deepEqual([bare.status, bare.headers.location], [301, `/${token}/`]);
  });

  it("refuses cross-site and same-site loads, and every method but GET and HEAD (HL24)", async (t) => {
    const { url } = await serving(t);
    for (const site of ["cross-site", "same-site", "bogus"]) assert.equal((await ask(url, { headers: { "sec-fetch-site": site } })).status, 403, site);
    for (const site of ["same-origin", "none"]) assert.equal((await ask(url, { headers: { "sec-fetch-site": site } })).status, 200, site);
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS", "PATCH"]) {
      const answer = await ask(url, { method });
      assert.deepEqual([answer.status, answer.headers.allow], [405, "GET, HEAD"], method);
    }
  });

  it("puts the fixed headers on every answer and never ACAO (HL24)", async (t) => {
    const { url, port } = await serving(t);
    const answers = [await ask(url), await ask(`${url}app.js`), await ask(`${url}.env`), await ask(url, { method: "POST" }), await ask(url, { host: "evil.example" }), await ask(`http://127.0.0.1:${port}/x`)];
    for (const answer of answers) {
      assert.equal(answer.headers["cross-origin-resource-policy"], "same-origin");
      assert.equal(answer.headers["referrer-policy"], "no-referrer");
      assert.equal(answer.headers["x-content-type-options"], "nosniff");
      assert.equal(answer.headers["cache-control"], "no-store");
      assert.ok(answer.headers["content-type"]);
      assert.equal(answer.headers["access-control-allow-origin"], undefined);
    }
    assert.match((await ask(`${url}app.js`)).headers["content-type"], /javascript/);
  });

  it("answers 404 to a way out, a hidden, private or key name, and a link to one (HL26)", async (t) => {
    const { url, port } = await serving(t);
    const prefix = new URL(url).pathname;
    for (const rel of [".env", "id_rsa", "server.pem", ".git/config", ".asap/state.json", "engine-logins.txt", "out-link.txt", "env-link.txt", "%2e%2e/outside.txt", "docs%2findex.html", "docs%5cindex.html", "%00", "nope.html"]) {
      assert.equal((await ask(`${url}${rel}`)).status, 404, rel);
    }
    assert.equal(await raw(port, `GET ${prefix}../outside.txt HTTP/1.1`), 404);
    assert.equal(await raw(port, `GET ${prefix}docs/../../outside.txt HTTP/1.1`), 404);
  });

  it("serves a folder's index.html and never lists one (HL27)", async (t) => {
    const { url } = await serving(t);
    assert.equal((await ask(`${url}docs/`)).body.toString(), "<h1>docs</h1>");
    const bare = await ask(`${url}docs`);
    assert.deepEqual([bare.status, bare.headers.location], [301, `${new URL(url).pathname}docs/`]);
    assert.equal((await ask(`${url}empty/`)).status, 404);
    assert.equal((await ask(`${url}empty`)).status, 404);
    assert.equal((await ask(`${url}index.html/`)).status, 404);
  });

  it("clears site data on the first answer of a start only, sends bytes unchanged, HEAD without a body (HL31-HL33)", async (t) => {
    const { url } = await serving(t);
    const first = await ask(`${url}logo.png`);
    assert.equal(first.headers["clear-site-data"], '"storage", "cache"');
    assert.deepEqual(first.body, PNG);
    assert.equal(first.headers["content-length"], String(PNG.length));
    assert.equal((await ask(url)).headers["clear-site-data"], undefined);
    const head = await ask(`${url}logo.png`, { method: "HEAD" });
    assert.deepEqual([head.status, head.headers["content-length"], head.body.length], [200, String(PNG.length), 0]);
  });

  it("logs each request's path and status, bounded, and reports changes (HL34)", async (t) => {
    let changes = 0;
    const { servers, url } = await serving(t, { onChange: () => { changes += 1; } });
    await ask(url);
    await ask(`${url}.env`);
    await ask(url, { host: "evil.example" });
    const [entry] = servers.list();
    assert.deepEqual(entry.log.map(({ path: shown, status }) => [shown, status]), [["/", 200], ["/.env", 404], ["(refused)", 421]]);
    assert.ok(changes >= 4, "start and three requests");
    for (let at = 0; at < 120; at += 1) await ask(`${url}n${at}`);
    assert.equal(servers.list()[0].log.length, 100);
  });

  it("closes the port on stop, stopRoot, stopAll, idle and a root that is gone (HL30)", async (t) => {
    const { createLoopbackServers } = await load();
    const timers = { pending: [], setTimeout(run) { const timer = { run }; this.pending.push(timer); return timer; }, clearTimeout(timer) { this.pending = this.pending.filter((one) => one !== timer); } };
    const servers = createLoopbackServers({ timers });
    t.after(() => servers.stopAll());
    const { site, scratch } = siteIn(t);
    const portOf = (started) => Number(new URL(started.url).port);
    const a = await servers.start({ root: site, name: "site", rootId: "r1" });
    assert.equal(servers.stop(a.id), true);
    assert.equal(await refusedAt(portOf(a)), true, "stop");
    const b = await servers.start({ root: site, name: "site", rootId: "r1" });
    servers.stopRoot("r1");
    assert.equal(await refusedAt(portOf(b)), true, "stopRoot");
    const c = await servers.start({ root: site, name: "site", rootId: "r2" });
    servers.stopAll();
    assert.equal(await refusedAt(portOf(c)), true, "stopAll");
    const d = await servers.start({ root: site, name: "site", rootId: "r2" });
    timers.pending.at(-1).run();
    assert.equal(await refusedAt(portOf(d)), true, "idle");
    const moved = path.join(scratch, "moved");
    const e = await servers.start({ root: site, name: "site", rootId: "r3" });
    fs.renameSync(site, moved);
    assert.equal((await ask(e.url)).status, 404);
    assert.equal(await refusedAt(portOf(e)), true, "root gone");
    assert.deepEqual(servers.list(), []);
  });

  it("runs at most four, also when starts race (HL30)", async (t) => {
    const { createLoopbackServers } = await load();
    const servers = createLoopbackServers();
    t.after(() => servers.stopAll());
    const { site } = siteIn(t);
    const answers = await Promise.all(Array.from({ length: 6 }, (_, at) => servers.start({ root: site, name: "site", rootId: `r${at}` })));
    assert.equal(answers.filter((one) => one.url).length, 4);
    assert.deepEqual(answers.filter((one) => one.refused).map((one) => one.refused), ["limit", "limit"]);
    servers.stop(answers[0].id);
    assert.ok((await servers.start({ root: site, name: "site", rootId: "r9" })).url, "a stop frees a slot");
  });
});
