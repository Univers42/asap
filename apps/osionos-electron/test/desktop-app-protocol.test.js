// ADR 0039, T4: the app: handler dispatches on the host. app://osionos is the app (with its
// /__baas/ relay and its index fallback); app://terminal serves renderer/terminal/ and nothing
// else; any other host is a 404. Every 404 carries the terminal's narrow policy.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { resolveAppRequest, terminalCsp, createAppHandler, isForeignInitiator } = require("../desktop-app-protocol");

const rendererDir = "/opt/osionos/renderer";
const files = new Set([
  "index.html", "assets/app.js", "terminal/index.html", "terminal/assets/index.js", "terminal-x/a",
].map((f) => path.join(rendererDir, f)));
const resolve = (url) => resolveAppRequest(url, { rendererDir, isFile: (f) => files.has(f) });
const notFound = { status: 404, policy: "terminal" };

describe("resolveAppRequest — app://terminal (T4)", () => {
  it("serves its own files with the terminal policy", () => {
    assert.deepEqual(resolve("app://terminal/index.html"), { status: 200, file: path.join(rendererDir, "terminal/index.html"), policy: "terminal" });
    assert.deepEqual(resolve("app://terminal/index.html?theme=light"), { status: 200, file: path.join(rendererDir, "terminal/index.html"), policy: "terminal" });
    assert.deepEqual(resolve("app://terminal/assets/index.js"), { status: 200, file: path.join(rendererDir, "terminal/assets/index.js"), policy: "terminal" });
  });
  for (const url of [
    "app://terminal/__baas/rest/v1/x",
    "app://terminal/missing.js",
    "app://terminal/..%2findex.html",
    "app://terminal/..%2fterminal-x/a",
    "app://terminal/%E0%A4%A",
    "app://terminal/",
    "app://terminal/assets",
    "app://terminal/assets/..%2f..%2findex.html",
  ]) it(`${url} is a 404 with the terminal policy`, () => assert.deepEqual(resolve(url), notFound));
});

describe("resolveAppRequest — other hosts (T4)", () => {
  for (const url of ["app://x/index.html", "app://osionos/terminal/index.html", "app://osionos/terminal/assets/index.js", "app://osionos/%74erminal/index.html", "app://osionos/terminal"]) {
    it(`${url} is a 404 with the terminal policy`, () => assert.deepEqual(resolve(url), notFound));
  }
  it("app://osionos keeps its relay, its files and its index fallback", () => {
    assert.deepEqual(resolve("app://osionos/__baas/rest/v1/x"), { relay: true });
    assert.deepEqual(resolve("app://osionos/assets/app.js"), { status: 200, file: path.join(rendererDir, "assets/app.js"), policy: "renderer" });
    const index = { status: 200, file: path.join(rendererDir, "index.html"), policy: "renderer" };
    assert.deepEqual(resolve("app://osionos/"), index);
    assert.deepEqual(resolve("app://osionos/some/route"), index);
    assert.deepEqual(resolve("app://osionos/..%2fsecret"), index);
    assert.deepEqual(resolve("app://osionos/%E0%A4%A"), index);
  });
});

describe("terminalCsp (T4)", () => {
  const policy = terminalCsp();
  const directive = (name) => policy.split(";").map((s) => s.trim()).find((s) => s.startsWith(name + " "));
  it("is narrower than the renderer's: no https:, wss: or loopback, no frames, only the app may frame it", () => {
    assert.equal(directive("script-src"), "script-src 'self' 'wasm-unsafe-eval'");
    assert.equal(directive("connect-src"), "connect-src 'self'");
    assert.equal(directive("img-src"), "img-src 'self' data: blob:");
    assert.equal(directive("frame-src"), "frame-src 'none'");
    assert.equal(directive("frame-ancestors"), "frame-ancestors app://osionos");
    assert.doesNotMatch(policy, /https:|wss:|localhost|127\.0\.0\.1| 'unsafe-eval'/);
  });
});

// The renderer picks the path and query of a /__baas/ request, and SonarCloud flags that as SSRF
// (jssecurity:S5144), which is why the fetch carries a NOSONAR. This is the proof behind it: the
// relay must keep working for every path the renderer may ask for, but never for another host.
// Caveat: WHATWG URL stands in for the Chromium parser behind net.fetch, so a URL the two read
// differently is not covered, and only the first hop is: net.fetch follows upstream redirects.
describe("createAppHandler — the /__baas/ relay stays on baasTarget's origin", () => {
  const HOSTILE = ["", "@", "/", "//", "\\", "..", "%2e%2e", "%2f", "%5c", ":", "evil.test", "%00", "%0d%0a", "%40", "?", "#"];
  const suffixes = HOSTILE.flatMap((a) => HOSTILE.flatMap((b) => HOSTILE.map((c) => a + b + c)));
  const relayThrough = async (baasTarget, url) => {
    const fetched = [];
    const net = { fetch: async (target) => { fetched.push(String(target)); return new Response("{}"); } };
    const handler = createAppHandler({ net, rendererDir, baasTarget, rendererPolicy: "", rendererCspHeader: "content-security-policy" });
    await handler({ url, method: "GET", headers: new Headers() });
    return fetched.filter((target) => !target.startsWith("file:"));
  };

  for (const baasTarget of ["http://127.0.0.1:8000", "https://grobase.tailnet.ts.net"]) {
    it(`no path of ${suffixes.length} reaches past ${baasTarget}`, async () => {
      let relayed = 0;
      for (const suffix of suffixes) {
        for (const target of await relayThrough(baasTarget, `app://osionos/__baas/${suffix}`)) {
          relayed++;
          assert.equal(new URL(target).origin, baasTarget, `${suffix} reached ${target}`);
        }
      }
      assert.ok(relayed > suffixes.length / 2, `only ${relayed} of ${suffixes.length} were relayed`);
    });
  }

  it("hands the path and query to the router unchanged", async () => {
    assert.deepEqual(await relayThrough("http://127.0.0.1:8000", "app://osionos/__baas/rest/v1/x?a=1&b=2"), ["http://127.0.0.1:8000/rest/v1/x?a=1&b=2"]);
  });
});

describe("createAppHandler — the Local edition's in-process /api (ADR 0092 F6)", () => {
  const seen = [];
  const localApi = async (request) => { seen.push(`${request.method} ${new URL(request.url).pathname}`); return new Response("{}", { status: 200 }); };
  const handler = createAppHandler({ net: {}, rendererDir, baasTarget: "http://127.0.0.1:1", rendererPolicy: "", rendererCspHeader: "content-security-policy", localApi });
  const call = (url, init) => handler(new Request(url, init));
  const json = { "content-type": "application/json" };

  it("answers nothing to a request that a page of someone else's issued, whatever it asks (AO73)", async () => {
    const calls = [];
    const net = { fetch: async (target) => { calls.push(target); return new Response("upstream"); } };
    const guarded = createAppHandler({ net, rendererDir, baasTarget: "http://127.0.0.1:1", rendererPolicy: "", rendererCspHeader: "content-security-policy", localApi: async (request) => { calls.push(request.url); return new Response("{}"); }, filesApi: async (request) => { calls.push(request.url); return new Response("{}"); } });
    const from = (initiatorOrigin, url, init) => guarded(Object.assign(new Request(url, init), { initiatorOrigin }));
    const asks = [["app://osionos/index.html"], ["app://osionos/__baas/rest/v1/pages"], ["app://osionos/__baas/rest/v1/pages", { method: "POST", body: "x" }], ["app://osionos/api/pages"], ["app://terminal/index.html"], ["app://files/index.html"]];
    for (const foreign of ["https://widget.example", "http://127.0.0.1:8080", "null", null, "", "app:", "app://evil", "app://osionos.evil.example", "APP://OSIONOS"]) {
      for (const [url, init] of asks) assert.equal((await from(foreign, url, init)).status, 403, `${foreign} ${url}`);
    }
    assert.deepEqual(calls, [], "refused before the relay, the local API or a file is touched");
    // The app's own pages, and the load the browser starts itself, are answered as before.
    for (const own of ["app://osionos", "app://terminal", "app://files", undefined]) assert.notEqual((await from(own, "app://osionos/api/pages")).status, 403, String(own));
    assert.equal(isForeignInitiator({}), false);
  });

  it("is only routed when a local API is given", () => {
    assert.deepEqual(resolve("app://osionos/api/pages"), { status: 200, file: path.join(rendererDir, "index.html"), policy: "renderer" });
    assert.deepEqual(resolveAppRequest("app://osionos/api/pages", { rendererDir, isFile: () => false, hasLocalApi: true }), { api: true });
    assert.deepEqual(resolveAppRequest("app://terminal/api/pages", { rendererDir, isFile: () => false, hasLocalApi: true }), notFound);
    assert.equal(resolveAppRequest("app://osionos/apiary", { rendererDir, isFile: () => false, hasLocalApi: true }).api, undefined);
  });
  it("serves reads and the app's own JSON writes", async () => {
    seen.length = 0;
    assert.equal((await call("app://osionos/api/pages/all?workspaceId=w")).status, 200);
    assert.equal((await call("app://osionos/api/pages/p1", { method: "PATCH", headers: { ...json, origin: "app://osionos" }, body: "{}" })).status, 200);
    // Electron 44 sends a same-origin fetch with no Origin header at all (files smoke, 2026-12-09).
    assert.equal((await call("app://osionos/api/pages/p1", { method: "PATCH", headers: json, body: "{}" })).status, 200);
    assert.deepEqual(seen, ["GET /api/pages/all", "PATCH /api/pages/p1", "PATCH /api/pages/p1"]);
  });
  it("refuses a write from another origin, any preflight, and a write without JSON", async () => {
    seen.length = 0;
    for (const origin of ["app://terminal", "http://127.0.0.1:4000", "null"]) {
      assert.equal((await call("app://osionos/api/pages", { method: "POST", headers: { ...json, origin }, body: "{}" })).status, 403);
    }
    const preflight = await call("app://osionos/api/pages", { method: "OPTIONS", headers: { origin: "app://terminal", "access-control-request-method": "POST" } });
    assert.equal(preflight.status, 403);
    assert.equal(preflight.headers.get("access-control-allow-origin"), null);
    for (const headers of [{ "content-type": "text/plain" }, { origin: "app://osionos", "content-type": "text/plain" }, {}]) {
      assert.equal((await call("app://osionos/api/pages", { method: "POST", headers, body: "{}" })).status, 415);
    }
    assert.deepEqual(seen, []);
  });

  // Ruling embedded-brain-board PG1-PG5: one write is not JSON, a board's picture.
  const PICTURE = "app://osionos/api/whiteboard/v1/boards/b947fq82q3s6/thumbnail";
  const png = { "content-type": "image/png" };
  it("lets a board's PNG picture through, from the app only", async () => {
    seen.length = 0;
    for (const headers of [png, { ...png, origin: "app://osionos" }, { "content-type": "image/png; q=1" }]) {
      assert.equal((await call(`${PICTURE}?workspaceId=w`, { method: "PUT", headers, body: "x" })).status, 200);
    }
    assert.deepEqual(seen, Array(3).fill("PUT /api/whiteboard/v1/boards/b947fq82q3s6/thumbnail"));
    seen.length = 0;
    for (const origin of ["app://terminal", "app://files", "null"]) {
      assert.equal((await call(PICTURE, { method: "PUT", headers: { ...png, origin }, body: "x" })).status, 403, origin);
    }
    assert.deepEqual(seen, []);
  });
  it("keeps every other non-JSON write out", async () => {
    seen.length = 0;
    const board = "app://osionos/api/whiteboard/v1/boards";
    const refused = [
      ["POST", PICTURE, png], ["PATCH", PICTURE, png],
      ["PUT", `${board}/b947fq82q3s6`, png], ["PUT", "app://osionos/api/pages/x", png],
      ["PUT", PICTURE, { "content-type": "text/plain" }], ["PUT", PICTURE, { "content-type": "image/png-x" }], ["PUT", PICTURE, {}],
      ["PUT", `${PICTURE}/x`, png], ["PUT", `${board}/b947fq82q3s6//thumbnail`, png], ["PUT", `${board}//thumbnail`, png],
      ["PUT", `${board}/b947fq82%71%33s6/thumbnail`, png], ["PUT", `${board}/B947FQ82Q3S6/thumbnail`, png],
      ["PUT", `${board}/short/thumbnail`, png], ["PUT", `${board}/${"a".repeat(33)}/thumbnail`, png],
    ];
    for (const [method, url, headers] of refused) {
      assert.equal((await call(url, { method, headers, body: "x" })).status, 415, `${method} ${url} ${JSON.stringify(headers)}`);
    }
    assert.deepEqual(seen, []);
  });
});
