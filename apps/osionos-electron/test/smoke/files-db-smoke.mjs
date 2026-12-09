// Attached databases in the files edition (groot F14 ruling D2/D3), run by
// `native-smoke.sh files-db` beside a Postgres sidecar on this container's 127.0.0.1:5432: with
// nothing attached nothing listens; Ctrl+Shift+D opens the owner's databases window; an attach
// there starts the router on loopback only; the app then lists it with no DSN and reads its
// rows through /api/databases; a detach stops the router again.
// Caveat: the attach is typed through the window's own preload bridge over CDP, not by
// clicking its form; the shortcut itself is pressed with xdotool, as a user would.
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { cdp, pageTarget, pick, sleep } from "./smoke-cdp.mjs";

const OUT = process.env.SMOKE_OUT || "/out";
const PG = { engine: "postgresql", label: "Shop", host: "127.0.0.1", port: 5432, user: "smoke", password: process.env.SMOKE_PG_PASSWORD, database: "shop" };
const verdicts = [];
const verdict = (ok, name, evidence) => verdicts.push(`${ok ? "PASS" : "FAIL"} ${name} — ${evidence}`);

// TCP listeners in this network namespace, minus the debugging port and the sidecar's Postgres.
const listeners = () => ["tcp", "tcp6"].flatMap((f) => { try { return readFileSync(`/proc/net/${f}`, "utf8").trim().split("\n").slice(1); } catch { return []; } })
  .map((l) => l.trim().split(/\s+/)).filter((col) => col[3] === "0A").map((col) => col[1]).filter((a) => !/:(2406|1538)$/.test(a));
const target = async (match) => {
  for (let i = 0; i < 40; i++) {
    const t = (await (await fetch("http://127.0.0.1:9222/json")).json()).find((x) => x.type === "page" && match(x.url));
    if (t) return t;
    await sleep(500);
  }
  return null;
};
const evaluator = (c) => async (expression) => (await c.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression })).result?.result?.value;

const app = cdp((await pageTarget()).webSocketDebuggerUrl);
await app.ready;
await app.send("Runtime.enable"); await app.send("Log.enable"); await app.send("Network.enable");
await sleep(8000);
const inApp = evaluator(app);
verdict(listeners().length === 0, "idle-no-listener", `${listeners().join(" ") || "none"} with nothing attached`);

execFileSync("xdotool", ["key", "ctrl+shift+d"]);
const mountsTarget = await target((u) => u.endsWith("/mounts.html"));
verdict(Boolean(mountsTarget), "shortcut-opens-databases-window", mountsTarget ? mountsTarget.url : "no mounts.html window in 20 s");
let attached = null;
if (mountsTarget) {
  const win = cdp(mountsTarget.webSocketDebuggerUrl);
  await win.ready;
  attached = await evaluator(win)(`window.attachedDatabases.attach(${JSON.stringify(PG)}).then((r) => r, (e) => ({ error: String(e.message || e) }))`);
  win.close();
}
verdict(Boolean(attached?.mount?.id), "attach-in-window", JSON.stringify(attached).slice(0, 200));
const up = listeners();
verdict(up.length === 1 && up[0].startsWith("0100007F:"), "router-on-loopback-only", up.join(" ") || "none");

const id = attached?.mount?.id ?? "none";
const seen = await inApp(`(async () => {
  const token = Object.values(localStorage).join(" ").match(/osionos_v1\\.[\\w-]+\\.[\\w-]+/)?.[0];
  const h = { authorization: "Bearer " + token, "content-type": "application/json" };
  const call = async (method, path, body) => { const r = await fetch(path, { method, headers: h, body: body && JSON.stringify(body) }); return { status: r.status, text: await r.text() }; };
  return {
    caps: await call("GET", "/api/capabilities"),
    list: await call("GET", "/api/databases?plane=external&workspaceId=w"),
    test: await call("POST", "/api/databases/${id}/test"),
    schema: await call("GET", "/api/databases/${id}/schema"),
    rows: await call("POST", "/api/databases/${id}/tables/inventory", { op: "list", limit: 10 }),
  };
})()`);
const body = (r) => { try { return JSON.parse(r?.text ?? ""); } catch { return null; } };
verdict(body(seen?.caps)?.capabilities?.h6Attach === true, "capability-on", seen?.caps?.text);
verdict(body(seen?.list)?.databases?.[0]?.id === id && !/dsn|postgres(ql)?:\/\//i.test(seen.list.text) && !seen.list.text.includes(PG.password), "listed-without-dsn", seen?.list?.text);
verdict(body(seen?.test)?.ok === true, "test-connection", seen?.test?.text);
verdict(body(seen?.schema)?.tables?.some((t) => t.name === "inventory"), "schema", `${seen?.schema?.status} ${seen?.schema?.text.slice(0, 160)}`);
verdict(body(seen?.rows)?.rows?.length === 2, "rows-through-the-app", `${seen?.rows?.status} ${seen?.rows?.text.slice(0, 160)}`);

const win = await target((u) => u.endsWith("/mounts.html"));
if (win) { const w = cdp(win.webSocketDebuggerUrl); await w.ready; await evaluator(w)(`window.attachedDatabases.detach(${JSON.stringify(id)})`); w.close(); }
await sleep(500);
verdict(listeners().length === 0, "detach-stops-router", listeners().join(" ") || "none");

const lines = app.events.map(pick).filter(Boolean);
const errors = lines.filter((l) => /^(exception|console\.error|network failed|http )/.test(l));
verdict(errors.length === 0, "errors", `${errors.length}`);
const summary = [...verdicts, "errors:", ...errors.slice(0, 40).map((l) => `  ${l}`)].join("\n");
writeFileSync(`${OUT}/files-db-summary.txt`, summary);
console.log(summary);
app.close();
execFileSync("sh", ["-c", "kill -TERM $(pgrep -f 'electron/dist/electron' | head -1) 2>/dev/null || true"]);
process.exit(verdicts.some((v) => v.startsWith("FAIL")) ? 1 : 0);
