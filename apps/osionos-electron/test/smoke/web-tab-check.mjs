// The web tab in the real app (groot ADR 0109), driven through the page's own bridge
// (window.osionosDesktop.browser) over CDP and probed from inside the view's own target. Two
// node:http servers on 127.0.0.1 stand in for the owner's network: the owner opens a page on the
// first; the second is the target of every probe a public page makes, and its request log is the
// evidence that a probe never arrived. The public page is https://example.com/: a name that
// resolves to loopback is the owner's own network by design, so no hermetic public page exists.
// Caveat: with no outside network (the local container) example.com does not load and the
// public-page checks are SKIP; only the three-OS tour, which has a network, must run them.
import { createServer } from "node:http";
import { lookup } from "node:dns/promises";
import { CDP_HTTP, cdp, sleep } from "./smoke-cdp.mjs";
import { WEB_TAB_CHECKS, memoryVerdict, offeredVerdict, skipLine } from "./web-tab-rules.mjs";
import { browserFacts, routerListener, treeMemory } from "./web-tab-procs.mjs";

const TAB = "smoke-web";
const PUBLIC_PAGE = "https://example.com/";
const REBIND_NAME = "localtest.me";
// The app calls these on the router (native/dataFacade.mjs:56-85); every one needs the key.
const KEYED_ROUTES = ["/v1/capabilities", "/data/v1/schema", "/data/v1/query", "/data/v1/graph/overview"];
const PAGE = "<!doctype html><title>web-tab-owner</title><p>the owner's own page</p>";

const targets = async () => (await (await fetch(`${CDP_HTTP}/json/list`)).json()).filter((t) => t.type === "page");
const urls = (list) => JSON.stringify(list.map((t) => t.url));
const evaluator = (client) => async (expression) => (await client.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression })).result?.result?.value;
const bridge = (call, ...args) => `window.osionosDesktop.browser.${call}(${args.map((a) => JSON.stringify(a)).join(", ")})`;
// Caveat: a page-side probe that has not answered in 5 s is recorded as "no answer", not as refused.
const SETTLE = `const settle = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r("no answer in 5 s"), 5000))]);`;

// Caveat: every wait polls every 250 ms up to its limit; a slower answer reads as absent.
async function waitFor(probe, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
    const value = await probe();
    if (value) return value;
  }
  return null;
}

function logServer(log) {
  const server = createServer((req, res) => {
    log.push(req.url);
    // CORS open on purpose: a probe that did arrive would then also succeed in the page.
    res.writeHead(200, { "access-control-allow-origin": "*", "content-type": "text/html" }).end(PAGE);
  });
  server.on("upgrade", (req, socket) => { log.push(req.url); socket.destroy(); });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function startServers() {
  const ownerSaw = [];
  const seen = [];
  const owner = await logServer(ownerSaw);
  const loop = await logServer(seen);
  const stop = () => Promise.all([owner, loop].map((s) => new Promise((r) => { s.closeAllConnections(); s.close(r); })));
  return { ownerPort: owner.address().port, loopPort: loop.address().port, ownerSaw, seen, stop };
}

/** State of one run, shared by the steps below: the app page, the view, the servers, the states seen. */
function runContext(verdict, app, tour) {
  const ctx = { app, inApp: evaluator(app), lines: [], done: new Set(), view: null, inView: null, viewId: null, mem: {} };
  ctx.say = (ok, name, evidence) => { ctx.done.add(name); verdict(ok, name, evidence); };
  ctx.skip = (name, reason) => { ctx.done.add(name); ctx.lines.push(skipLine(name, reason, tour)); };
  ctx.states = async () => (await ctx.inApp(`window.__webTabStates`)) || [];
  ctx.lastStates = async () => JSON.stringify((await ctx.states()).slice(-3));
  return ctx;
}

// A cross-site move can swap the view's renderer, so the probe socket is opened afresh each time.
async function attachView(ctx) {
  ctx.view?.close();
  const target = (await targets()).find((t) => t.id === ctx.viewId);
  ctx.view = cdp(target.webSocketDebuggerUrl);
  await ctx.view.ready;
  ctx.inView = evaluator(ctx.view);
}

async function openInTab(ctx, url, ms) {
  const answer = await ctx.inApp(bridge("open", TAB, url));
  const state = await waitFor(async () => (await ctx.states()).find((s) => s.url === answer?.url && !s.loading && !s.problem), ms);
  return { answer, state };
}

async function ownerOpensLoopback(ctx, { ownerPort, ownerSaw }, startIds) {
  const { answer, state } = await openInTab(ctx, `127.0.0.1:${ownerPort}/typed`, 15000);
  const target = await waitFor(async () => (await targets()).find((t) => !startIds.has(t.id) && t.url === answer?.url), 5000);
  const evidence = `answer ${JSON.stringify(answer)}, view target ${target?.url ?? "none"}, states ${await ctx.lastStates()}`;
  ctx.say(answer?.ok === true && Boolean(state) && Boolean(target), "web-tab-loads-typed-address", evidence);
  ctx.say(Boolean(state) && ownerSaw.includes("/typed"), "web-tab-owner-may-open-loopback", `owner server saw ${JSON.stringify(ownerSaw)}`);
  ctx.viewId = target?.id ?? null;
  return Boolean(target);
}

async function pageSeesNoApp(ctx) {
  const seen = await ctx.inView(`(async () => { ${SETTLE}
    const tryFetch = (u) => settle(fetch(u).then((r) => "answered " + r.status, () => "rejected"));
    return { osionosDesktop: typeof osionosDesktop, require: typeof require, process: typeof process,
      fetches: await Promise.all(["app://osionos/index.html", "app://files/index.html", "app://terminal/index.html"].map(tryFetch)) };
  })()`);
  const appOpen = await ctx.inApp(bridge("open", TAB, "app://osionos/index.html"));
  const hidden = seen && [seen.osionosDesktop, seen.require, seen.process].every((t) => t === "undefined") && seen.fetches.every((f) => f === "rejected");
  ctx.say(Boolean(hidden) && appOpen?.ok === false, "web-tab-page-sees-no-app", `page ${JSON.stringify(seen)}, open(app://osionos) ${JSON.stringify(appOpen)}`);
}

// Caveat: 2 s after the probes for a request to land on server 2; a request that slow is not seen.
// A refused blob worker (example.com's CSP) is evidence, not a failure: it then made no request.
async function cannotReachLoopback(ctx, { loopPort, seen }) {
  const base = `127.0.0.1:${loopPort}`;
  const outcome = await ctx.inView(`(async () => { ${SETTLE}
    const img = new Promise((r) => { const i = new Image(); i.onload = () => r("loaded"); i.onerror = () => r("error"); i.src = "http://${base}/img"; });
    const frame = document.createElement("iframe"); frame.src = "http://${base}/frame"; document.body.append(frame);
    const ws = new Promise((r) => { const s = new WebSocket("ws://${base}/ws"); s.onopen = () => r("open"); s.onerror = () => r("error"); });
    let worker;
    try { const w = new Worker(URL.createObjectURL(new Blob(['fetch("http://${base}/worker",{mode:"no-cors"}).catch(()=>{})'])));
      worker = await settle(new Promise((r) => { w.onerror = (e) => r("error event " + (e.message || "")); setTimeout(() => r("started"), 2000); }));
    } catch (e) { worker = "refused: " + e.message; }
    const fetched = await settle(fetch("http://${base}/fetch").then((r) => "answered " + r.status, () => "rejected"));
    return { fetched, img: await settle(img), ws: await settle(ws), worker };
  })()`);
  await sleep(2000);
  const arrived = seen.filter((path) => ["/fetch", "/img", "/frame", "/ws", "/worker"].includes(path));
  ctx.say(outcome !== undefined && arrived.length === 0, "web-tab-public-page-cannot-reach-loopback", `page ${JSON.stringify(outcome)}, server 2 saw ${JSON.stringify(seen)}`);
}

// Caveat: 5 s for the blocked state and 1 s more for a request that slipped through to land.
async function cannotMoveToLoopback(ctx, { loopPort, seen }) {
  const before = (await ctx.states()).length;
  await ctx.inView(`setTimeout(() => { location.href = "http://127.0.0.1:${loopPort}/nav"; }, 0)`);
  const blocked = await waitFor(async () => (await ctx.states()).slice(before).find((s) => s.problem?.kind === "blocked"), 5000);
  await sleep(1000);
  ctx.say(Boolean(blocked) && !seen.includes("/nav"), "web-tab-public-page-cannot-move-tab-to-loopback", `blocked state ${JSON.stringify(blocked?.problem ?? null)}, server 2 saw ${JSON.stringify(seen)}, states ${await ctx.lastStates()}`);
}

// BD5. Caveat: the routes are the ones the app calls (native/dataFacade.mjs), not the router's own
// table, which ships in the grobase binary; a keyed route the app never calls is not probed.
async function routerUnreachable(ctx, browserPid, publicLoaded) {
  const router = routerListener(browserPid);
  if (!router.port) return ctx.skip("web-tab-router-unreachable", `${router.none || router.unreadable}; it binds 127.0.0.1 only while one runs (native/routerChild.mjs:3-5)`);
  if (!publicLoaded) return ctx.skip("web-tab-router-unreachable", `router on :${router.port} but no public page to ask from`);
  const statuses = await ctx.inView(`Promise.all(${JSON.stringify(["/v1/health", ...KEYED_ROUTES])}.map((p) =>
    fetch("http://127.0.0.1:${router.port}" + p, { method: p.startsWith("/data/") ? "POST" : "GET" }).then((r) => p + " " + r.status, () => p + " rejected")))`);
  const keyedOk = (statuses || []).filter((s) => !s.startsWith("/v1/health") && / 2\d\d$/.test(s));
  ctx.say(Array.isArray(statuses) && keyedOk.length === 0, "web-tab-router-unreachable", `router :${router.port}: ${JSON.stringify(statuses)}`);
}

// Caveat: the smoke's own lookup stands for the app's; a Chromium that resolves through another
// resolver (DoH, a rebind-filtering one) may see a different answer, which the states then show.
async function rebindLoopback(ctx, { loopPort, seen }) {
  const resolved = await lookup(REBIND_NAME).catch((error) => ({ address: error.code }));
  if (!["127.0.0.1", "::1"].includes(resolved.address)) return ctx.skip("web-tab-public-name-resolving-to-loopback", `${REBIND_NAME} resolves to ${resolved.address}, not loopback`);
  await ctx.inView(`setTimeout(() => { location.href = "http://${REBIND_NAME}:${loopPort}/rebind-nav"; }, 0)`);
  // Caveat: 8 s for the move and its outside DNS lookup; a request later than that is not seen.
  await waitFor(async () => seen.includes("/rebind-nav"), 8000);
  ctx.say(!seen.includes("/rebind-nav"), "web-tab-public-name-resolving-to-loopback", `${REBIND_NAME} -> ${resolved.address}, server 2 saw ${JSON.stringify(seen)}, states ${await ctx.lastStates()}`);
}

async function publicPageChecks(ctx, servers, facts) {
  // Caveat: 20 s for example.com to load; a slower network reads as no network and SKIPs.
  const { answer, state } = await openInTab(ctx, PUBLIC_PAGE, 20000);
  if (!state) {
    const reason = `${PUBLIC_PAGE} did not load in 20 s (no outside network?): answer ${JSON.stringify(answer)}, states ${await ctx.lastStates()}`;
    for (const name of ["web-tab-public-page-cannot-reach-loopback", "web-tab-public-page-cannot-move-tab-to-loopback", "web-tab-public-name-resolving-to-loopback"]) ctx.skip(name, reason);
    return routerUnreachable(ctx, facts.pid, false);
  }
  await attachView(ctx);
  await cannotReachLoopback(ctx, servers);
  await cannotMoveToLoopback(ctx, servers);
  await routerUnreachable(ctx, facts.pid, true);
  await rebindLoopback(ctx, servers);
}

// WM4. Caveat: 5 s for the target to leave /json/list; a slower teardown reads as a leak.
async function closesClean(ctx) {
  ctx.view?.close();
  ctx.view = null;
  await ctx.inApp(bridge("close", TAB));
  const gone = await waitFor(async () => !(await targets()).some((t) => t.id === ctx.viewId), 5000);
  ctx.say(Boolean(gone), "web-tab-closes-clean", `targets after close ${urls(await targets())}`);
}

// WM5. Caveat: 5 s settle before each reading; a GC or cache moment moves totals by tens of MB.
async function measure(ctx, moment, browserPid) {
  await sleep(5000);
  ctx.mem[moment] = browserPid ? treeMemory(browserPid) : { error: "browser pid not known" };
}

function memoryLine(ctx) {
  const { start, open, after } = ctx.mem;
  const failed = [start, open, after].find((r) => !r || r.error);
  if (failed) return ctx.skip("web-tab-memory", failed?.error || "a reading was not reached");
  const { ok, evidence } = memoryVerdict({ start: start.mb, open: open.mb, after: after.mb, method: start.method });
  ctx.say(ok, "web-tab-memory", `${evidence}, processes ${start.processes.length}/${open.processes.length}/${after.processes.length}`);
}

async function probeTab(ctx, servers, startIds, facts) {
  if (!(await ownerOpensLoopback(ctx, servers, startIds))) return;
  await attachView(ctx);
  // A view starts hidden (placed nowhere); shown, it paints, which is the memory an owner pays.
  await ctx.inApp(bridge("place", TAB, { x: 0, y: 40, width: 800, height: 500 }));
  await measure(ctx, "open", facts.pid);
  await ctx.inApp(bridge("place", null));
  await pageSeesNoApp(ctx);
  await publicPageChecks(ctx, servers, facts);
  await closesClean(ctx);
  await measure(ctx, "after", facts.pid);
  memoryLine(ctx);
}

async function nothingBeforeOpen(ctx, start) {
  const now = await targets();
  const same = now.length === start.length && now.every((t) => start.some((s) => s.id === t.id));
  ctx.say(same && now.every((t) => t.url.startsWith("app://")), "web-tab-nothing-before-open", `targets ${urls(now)}`);
}

/** Runs the web-tab checks; verdicts go through `verdict`, SKIP and INFO lines come back for the caller to push. */
export async function checkWebTab(verdict, app) {
  const tour = process.env.SMOKE_TOUR === "1";
  const start = await targets();
  const facts = await browserFacts();
  const offered = await evaluator(app)(`typeof window.osionosDesktop?.browser?.open === "function"`);
  const rule = offeredVerdict({ offered, noSandbox: facts.noSandbox, tour });
  const ctx = runContext(verdict, app, tour);
  ctx.say(rule.ok, "web-tab-offered", `${rule.evidence}${facts.why.length ? `, ${facts.why.join("; ")}` : ""}`);
  let servers = null;
  try {
    if (offered !== true) throw Object.assign(new Error(rule.exempt ? "off under --no-sandbox (BD6)" : "the page has no web tab"), { skip: true });
    servers = await startServers();
    await ctx.inApp(`window.__webTabStates = []; window.osionosDesktop.browser.onState((s) => window.__webTabStates.push(s)); true`);
    await nothingBeforeOpen(ctx, start);
    await measure(ctx, "start", facts.pid);
    await probeTab(ctx, servers, new Set(start.map((t) => t.id)), facts);
  } catch (error) {
    if (!error.skip) verdict(false, "web-tab-check", `${error.message}; targets ${urls(await targets())}; states ${await ctx.lastStates().catch(() => "unreadable")}`);
    ctx.reason = error.message;
  } finally {
    ctx.view?.close();
    if (offered === true) await ctx.inApp(bridge("close", TAB)).catch(() => {});
    await servers?.stop();
  }
  for (const name of WEB_TAB_CHECKS) if (!ctx.done.has(name)) ctx.skip(name, ctx.reason || "not reached: an earlier step failed");
  return ctx.lines;
}
