// CDP plumbing shared by the desktop smokes: find the app's page, talk to it, read what it
// logged, and sum PSS per process.
// Caveat: PSS is sampled once per call; a spike between samples is not seen.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// WHY overridable: a hand run beside another Electron already on 9222 needs its own port.
export const CDP_HTTP = `http://127.0.0.1:${process.env.SMOKE_CDP_PORT || 9222}`;

export async function pageTarget() {
  for (let i = 0; i < 240; i++) {
    try {
      const list = await (await fetch(`${CDP_HTTP}/json`)).json();
      const page = list.find((t) => t.type === "page" && t.url.startsWith("app://osionos"));
      if (page) return page;
    } catch { /* electron not up yet */ }
    await sleep(500);
  }
  throw new Error("no app://osionos page within 120 s");
}

// WHY sends reject when the socket closes: a page that closed mid-call left its send pending
// forever, and the smoke ended with exit 13 and no verdict (Windows, CI run 48819304748).
export function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  let closed = false;
  const pending = new Map();
  const requests = new Map();
  const events = [];
  const gone = (method) => new Error(`the app's page closed while waiting for ${method}`);
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id).resolve(msg); pending.delete(msg.id); } else if (msg.method) { joinRequests(requests, msg); events.push(msg); }
  };
  ws.onclose = () => {
    closed = true;
    for (const call of pending.values()) call.reject(gone(call.method));
    pending.clear();
  };
  const ready = new Promise((r) => (ws.onopen = r));
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    if (closed) { reject(gone(method)); return; }
    const n = ++id;
    pending.set(n, { resolve, reject, method });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  return { ready, send, events, documentsInFlight: () => documentsInFlight(requests), close: () => ws.close() };
}

// macOS has no PSS: each process of the test copy SMOKE_MAC_APP names (its .app path) is read with
// footprint's phys_footprint, the number Activity Monitor shows (mac-files-memory.sh, WB66).
// Caveat: phys_footprint counts a process's dirty and compressed pages, shared ones included, so a
// Mac total reads above Linux PSS; compare Mac deltas with Mac deltas, never with a Linux number.
// A child the copy starts from outside its bundle (none as of 0.6.19) goes uncounted.
function footprintByProcess(app) {
  const by = {};
  const list = execFileSync("ps", ["-A", "-o", "pid=,command="], { encoding: "utf8" }).split("\n");
  for (const line of list) {
    const [, pid, command] = /^\s*(\d+)\s+(.*)$/.exec(line) ?? [];
    if (!pid || !command.includes(app)) continue;
    let kib = 0;
    try { kib = Number(/phys_footprint:\s+(\d+) B/.exec(execFileSync("footprint", ["-f", "bytes", "--noCategories", "-p", pid], { encoding: "utf8" }))?.[1] || 0) / 1024; } catch { /* process gone */ }
    const name = `electron:${/--type=(\S+)/.exec(command)?.[1] ?? "main"}`;
    by[name] ??= { n: 0, pss: 0 }; by[name].n++; by[name].pss += kib;
  }
  return by;
}

export function pssByProcess() {
  if (process.platform === "darwin") return footprintByProcess(process.env.SMOKE_MAC_APP || "/.asap-test/new/");
  const by = {};
  for (const pid of readdirSync("/proc").filter((d) => /^\d+$/.test(d))) {
    try {
      const comm = readFileSync(`/proc/${pid}/comm`, "utf8").trim();
      const cmd = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      // Chromium's children rewrite their command line with spaces, not NULs, between arguments.
      const type = /--type=(\S+)/.exec(cmd.join(" "))?.[1] ?? "";
      const script = cmd.find((a) => /(bridge-api|auth-gateway)\.mjs$/.test(a));
      const name = script ? script.split("/").pop() : type ? `electron:${type}` : comm;
      const pss = Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8"))?.[1] || 0);
      by[name] ??= { n: 0, pss: 0 }; by[name].n++; by[name].pss += pss;
    } catch { /* process gone or not ours */ }
  }
  return by;
}

export function report(label) {
  const by = pssByProcess();
  const skip = new Set(["Xvfb", "node", "bash", "sh", "xvfb-run", "sleep", "tini"]);
  let total = 0;
  const rows = Object.entries(by).filter(([k]) => !skip.has(k)).sort((a, b) => b[1].pss - a[1].pss);
  const lines = rows.map(([k, v]) => { total += v.pss; return `  ${k.padEnd(26)} x${String(v.n).padEnd(3)} PSS ${(v.pss / 1024).toFixed(1).padStart(7)} MiB`; });
  return `[mem] ${label}\n${lines.join("\n")}\n  ${"PACKAGE TOTAL".padEnd(31)} PSS ${(total / 1024).toFixed(1).padStart(7)} MiB`;
}

// Network.loadingFailed carries only a requestId; its url and frame came in requestWillBeSent.
// Copies them onto the failure (params.request) and drops settled ids so the map stays small.
export function joinRequests(requests, msg) {
  const p = msg.params || {};
  if (msg.method === "Network.requestWillBeSent") requests.set(p.requestId, { url: p.request?.url, frameId: p.frameId, type: p.type });
  else if (msg.method === "Network.loadingFinished") requests.delete(p.requestId);
  else if (msg.method === "Network.loadingFailed") { p.request = requests.get(p.requestId); requests.delete(p.requestId); }
}

export const documentsInFlight = (requests) => [...requests.values()].filter((r) => r.type === "Document").map((r) => r.url);

const failedLine = (p) => [
  "network failed:", p.errorText, p.type,
  p.request ? `${p.request.url} frame ${p.request.frameId}` : "(url unseen)",
  p.canceled ? "canceled" : "", p.blockedReason, p.corsErrorStatus?.corsError,
].filter(Boolean).join(" ");

// One line per console message, exception, log entry, HTTP error or failed load; null otherwise.
export const pick = (e) => {
  if (e.method === "Runtime.consoleAPICalled") return `console.${e.params.type}: ${e.params.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 220)}`;
  if (e.method === "Runtime.exceptionThrown") return `exception: ${(e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text).slice(0, 220)}`;
  if (e.method === "Log.entryAdded") return `log.${e.params.entry.level} [${e.params.entry.source}]: ${e.params.entry.text.slice(0, 220)}`;
  if (e.method === "Network.responseReceived" && e.params.response.status >= 400) return `http ${e.params.response.status}: ${e.params.response.url.replace(/^https?:\/\/[^/]+/, "").slice(0, 120)}`;
  if (e.method === "Network.loadingFailed") return failedLine(e.params);
  return null;
};
