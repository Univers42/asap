"use strict";
// ASAP Local runs one owner's backend on loopback (groot ADR 0091, L2/L3/L6/L7): children
// see no unlisted parent variable, a port someone else holds stops the boot, the REST
// proxy refuses a rebinding Host, and every listener is pinned to 127.0.0.1.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const NATIVE = path.join(__dirname, "..", "native");

describe("native supervisor primitives", () => {
  let dir;
  let supervisor;
  let restProxy;

  before(async () => {
    // WHY: supervisor.mjs imports firstrun.mjs, which imports `pg` (native-runtime only).
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-supervisor-"));
    fs.mkdirSync(path.join(dir, "native"));
    for (const file of fs.readdirSync(NATIVE).filter((f) => f.endsWith(".mjs"))) fs.copyFileSync(path.join(NATIVE, file), path.join(dir, "native", file));
    fs.mkdirSync(path.join(dir, "node_modules", "pg"), { recursive: true });
    fs.writeFileSync(path.join(dir, "node_modules", "pg", "package.json"), '{"name":"pg","main":"index.js"}');
    fs.writeFileSync(path.join(dir, "node_modules", "pg", "index.js"), "module.exports = { Client: class {} }; module.exports.default = module.exports;");
    supervisor = await import(pathToFileURL(path.join(dir, "native", "supervisor.mjs")).href);
    restProxy = await import(pathToFileURL(path.join(dir, "native", "restProxy.mjs")).href);
  });

  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("childEnv keeps only the listed parent variables plus the child's own", () => {
    const env = supervisor.childEnv({ OWN: "1" }, { PATH: "/bin", HOME: "/h", SERVICE_ROLE_KEY: "leak", OSIONOS_X: "leak", AWS_SECRET: "leak" });
    assert.deepEqual(env, { PATH: "/bin", HOME: "/h", OWN: "1" });
  });

  it("assertPortFree names a port another process holds", async () => {
    const holder = net.createServer();
    await new Promise((done) => holder.listen(0, "127.0.0.1", done));
    const { port } = holder.address();
    await assert.rejects(supervisor.assertPortFree("bridge", port), new RegExp(`port ${port} \\(bridge\\) is already in use`));
    await new Promise((done) => holder.close(done));
    await supervisor.assertPortFree("bridge", port);
  });

  it("the REST proxy refuses a rebinding Host and serves its own", async () => {
    const upstream = http.createServer((req, res) => res.end(`upstream ${req.url}`));
    await new Promise((done) => upstream.listen(0, "127.0.0.1", done));
    const probe = net.createServer();
    await new Promise((done) => probe.listen(0, "127.0.0.1", done));
    const { port } = probe.address();
    await new Promise((done) => probe.close(done));
    const proxy = await restProxy.startRestProxy({ listenPort: port, routes: [{ prefix: "/rest/v1", target: `http://127.0.0.1:${upstream.address().port}` }] });
    const get = (host) => new Promise((resolve, reject) => {
      http.get({ host: "127.0.0.1", port, path: "/rest/v1/t", headers: { host } }, (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode, body }));
      }).on("error", reject);
    });
    try {
      assert.equal((await get("evil.example")).status, 421);
      assert.equal((await get(`127.0.0.1:${port + 1}`)).status, 421);
      assert.deepEqual(await get(`127.0.0.1:${port}`), { status: 200, body: "upstream /t" });
      assert.equal((await get(`localhost:${port}`)).status, 200);
    } finally {
      proxy.close();
      upstream.close();
    }
  });
});

describe("supervisor wiring", () => {
  const source = fs.readFileSync(path.join(NATIVE, "supervisor.mjs"), "utf8");

  it("never hands a child the whole parent environment", () => {
    assert.ok(!source.includes("...process.env"));
  });

  it("pins every listener it starts to loopback", () => {
    for (const setting of ["GOTRUE_API_HOST: LOOPBACK", "PGRST_SERVER_HOST: LOOPBACK", "AUTH_GATEWAY_HOST: LOOPBACK", "OSIONOS_BRIDGE_HOST: LOOPBACK", "listen_addresses=${LOOPBACK}"]) {
      assert.ok(source.includes(setting), setting);
    }
    assert.ok(source.includes('OSIONOS_BRIDGE_STRICT_ORIGIN: "1"'));
  });

  it("closes signup once the owner exists, on gotrue and on the gateway", () => {
    assert.ok(source.includes('GOTRUE_DISABLE_SIGNUP: ownerEmail ? "true" : "false"'));
    assert.ok(source.includes("AUTH_SIGNUP_ALLOWLIST: ownerEmail"));
  });

  it("checks every port before starting anything", () => {
    assert.ok(source.indexOf("assertPortFree(name, port)") < source.indexOf('spawnChild(run, "postgres"'));
  });
});

describe("main.js native wiring", () => {
  const main = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");

  it("takes the single-instance lock for the native and files editions before the app is ready", () => {
    const lock = main.indexOf("(IS_NATIVE || IS_FILES) && !app.requestSingleInstanceLock()");
    assert.ok(lock > 0 && lock < main.indexOf("app.whenReady()"));
  });

  it("shows why the backend failed and exits, and reports a child that dies later", () => {
    assert.match(main, /dialog\.showErrorBox\("ASAP could not start its local backend"[^;]*;\s*app\.exit\(1\);/);
    assert.match(main, /nativeHandle\.onChildExit\(\(reason\) => dialog\.showErrorBox\(/);
  });
});

describe("node children start from real paths", () => {
  it("resolves the bridge and gateway scripts before spawning them", () => {
    const source = fs.readFileSync(path.join(NATIVE, "supervisor.mjs"), "utf8");
    assert.ok(source.includes("[realpathSync(bin.bridgeScript)]"));
    assert.ok(source.includes("[realpathSync(bin.gatewayScript)]"));
  });
});

describe("account plane", () => {
  it("gives the bridge the JWT secret PostgREST verifies its per-user tokens with", () => {
    const source = fs.readFileSync(path.join(NATIVE, "supervisor.mjs"), "utf8");
    assert.ok(source.includes("PGRST_JWT_SECRET: secrets.jwtSecret"));
    const bridgeEnv = source.slice(source.indexOf('spawnChild(run, "bridge"'));
    assert.ok(bridgeEnv.includes("JWT_SECRET: secrets.jwtSecret"));
  });
});

describe("stop", () => {
  it("resolves only after every child exited, so a relaunch finds the ports free", () => {
    const source = fs.readFileSync(path.join(NATIVE, "supervisor.mjs"), "utf8");
    assert.match(source, /child\.once\("exit", \(\) => \{ clearTimeout\(hard\); resolve\(\); \}\)/);
    assert.match(source, /return Promise\.all\(exits\);/);
    const main = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
    assert.ok(main.includes("await nativeHandle.stop()"));
  });
});
