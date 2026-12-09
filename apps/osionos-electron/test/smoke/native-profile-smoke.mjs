// Server-profile isolation on the files edition (groot ADR 0091 L14/L15, kept by ADR 0092). The active profile is a custom
// server (a stand-in page on 127.0.0.1:8099). From inside that page: no desktop bridge, no
// app://osionos relay, no local backend started, and navigation stays on the server's origin.
// Caveat: the stand-in is plain http on loopback; an https server takes the same code path.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const OUT = process.env.SMOKE_OUT || "/out";
const ORIGIN = `http://127.0.0.1:${process.env.SMOKE_SERVE_PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const verdicts = [];
const verdict = (ok, name, evidence) => verdicts.push(`${ok ? "PASS" : "FAIL"} ${name} — ${evidence}`);

async function serverPage() {
  for (let i = 0; i < 120; i++) {
    try {
      const page = (await (await fetch("http://127.0.0.1:9222/json")).json()).find((t) => t.type === "page" && t.url.startsWith(ORIGIN));
      if (page) return page;
    } catch { /* electron not up yet */ }
    await sleep(500);
  }
  throw new Error(`no ${ORIGIN} page within 60 s`);
}

const page = await serverPage();
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pending = new Map();
ws.onmessage = (m) => { const msg = JSON.parse(m.data); if (msg.id) { pending.get(msg.id)?.(msg); pending.delete(msg.id); } };
const send = (method, params = {}) => new Promise((resolve) => { const n = ++id; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
const evaluate = async (expression) => (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;

verdict(page.url.startsWith(ORIGIN), "loads-the-server", page.url);
verdict(await evaluate("typeof window.osionosDesktop") === "undefined", "no-desktop-bridge", `typeof window.osionosDesktop = ${await evaluate("typeof window.osionosDesktop")}`);
const relay = await evaluate("fetch('app://osionos/__baas/rest/v1/osionos_pages').then((r) => 'reached ' + r.status, (e) => 'refused: ' + e.message)");
verdict(String(relay).startsWith("refused"), "no-app-relay", relay);
const bridge = await evaluate("fetch('http://127.0.0.1:4000/api/auth/bridge/health').then((r) => 'reached ' + r.status, (e) => 'refused: ' + e.message)");
const routers = readdirSync("/proc").filter((p) => /^\d+$/.test(p)).filter((p) => { try { return readFileSync(`/proc/${p}/comm`, "utf8").trim().startsWith("data-plane-rou"); } catch { return false; } });
verdict(String(bridge).startsWith("refused") && routers.length === 0, "no-local-backend", `bridge ${bridge}; router processes ${routers.length}`);
await evaluate("location.href = 'https://example.org/'; 'asked'");
await sleep(3000);
const where = await evaluate("location.origin");
verdict(where === ORIGIN, "navigation-pinned", `after asking for https://example.org the page is on ${where}`);

writeFileSync(`${OUT}/profile-summary.txt`, verdicts.join("\n"));
console.log(verdicts.join("\n"));
ws.close();
process.exit(verdicts.some((v) => v.startsWith("FAIL")) ? 1 : 0);
