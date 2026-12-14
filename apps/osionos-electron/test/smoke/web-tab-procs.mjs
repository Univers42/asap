// What the web tab smoke reads from the OS and from the browser process: the app's process
// table (pid, parent, resident kB, name) on Linux, macOS and Windows, the browser's pid and
// command line over CDP, and where the data-plane router listens when one runs.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { CDP_HTTP, cdp } from "./smoke-cdp.mjs";
import { treeTotal } from "./web-tab-rules.mjs";

const PS_TIMEOUT_MS = 15000;
const linuxPss = (pid) => Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8"))?.[1]);

// Caveat: Windows' Win32_Process gives the parent id at start; a parent that died and whose id was
// reused adopts strangers (treeTotal walks down from the live browser only, which bounds that).
function windowsRows() {
  const script = "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $([math]::Round($_.WorkingSetSize / 1024)) $($_.Name)\" }";
  const out = execFileSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8", timeout: PS_TIMEOUT_MS });
  return { method: "working set (Win32_Process)", rows: out.trim().split(/\r?\n/).map((line) => line.trim().split(" ")).map(([pid, ppid, kb, ...name]) => ({ pid: +pid, ppid: +ppid, kb: +kb, name: name.join(" ") })) };
}

// Linux prefers PSS (shared pages split between their users); a process whose smaps_rollup is not
// readable keeps its RSS, and the method says so.
function psRows() {
  const out = execFileSync("ps", ["-A", "-o", "pid=,ppid=,rss=,comm="], { encoding: "utf8", timeout: PS_TIMEOUT_MS });
  const rows = out.trim().split("\n").map((line) => line.trim().split(/\s+/)).map(([pid, ppid, kb, ...name]) => ({ pid: +pid, ppid: +ppid, kb: +kb, name: name.join(" ") }));
  if (process.platform !== "linux") return { method: "rss (ps)", rows };
  let fellBack = 0;
  for (const row of rows) {
    try { row.kb = linuxPss(row.pid); } catch { fellBack++; }
  }
  return { method: fellBack ? `pss (smaps_rollup), rss for ${fellBack} unreadable` : "pss (smaps_rollup)", rows };
}

const processRows = () => (process.platform === "win32" ? windowsRows() : psRows());

/** The app's whole tree under the browser pid, in MB, or the reason it could not be read. */
export function treeMemory(browserPid) {
  if (!browserPid) return { error: "no browser pid from SystemInfo.getProcessInfo" };
  try {
    const { method, rows } = processRows();
    const tree = treeTotal(rows, browserPid);
    if (!tree) return { error: `browser pid ${browserPid} not in the process table` };
    return { mb: Math.round(tree.kb / 1000), method, processes: tree.processes };
  } catch (error) {
    return { error: `process table: ${String(error?.message || error).slice(0, 160)}` };
  }
}

const within = (promise, ms, what) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} gave no answer in ${ms} ms`)), ms))]);

/**
 * The browser process's pid and whether it was launched with --no-sandbox (BD6), from the
 * browser-level CDP endpoint. noSandbox is null when the command line cannot be read.
 * Caveat: 10 s per call; SystemInfo.getInfo gathers GPU facts first and may be slow on a cold GPU.
 */
export async function browserFacts() {
  const facts = { pid: null, noSandbox: null, why: [] };
  let browser = null;
  try {
    const { webSocketDebuggerUrl } = await (await fetch(`${CDP_HTTP}/json/version`)).json();
    browser = cdp(webSocketDebuggerUrl);
    await within(browser.ready, 10000, "the browser endpoint");
    const procs = await within(browser.send("SystemInfo.getProcessInfo"), 10000, "SystemInfo.getProcessInfo");
    facts.pid = procs.result?.processInfo?.find((p) => p.type === "browser")?.id ?? null;
    if (!facts.pid) facts.why.push(`getProcessInfo: ${JSON.stringify(procs.error || procs.result).slice(0, 160)}`);
    const info = await within(browser.send("SystemInfo.getInfo"), 10000, "SystemInfo.getInfo");
    const line = info.result?.commandLine;
    if (typeof line === "string") facts.noSandbox = /(^|\s)--no-sandbox(\s|$)/.test(line);
    else facts.why.push(`getInfo: ${JSON.stringify(info.error || Object.keys(info.result || {})).slice(0, 160)}`);
  } catch (error) {
    facts.why.push(String(error?.message || error));
  } finally {
    browser?.close();
  }
  return facts;
}

/**
 * Where a running data-plane router listens: { port } from its environment on Linux, or
 * { none } / { unreadable } with the reason. It runs only while a database is attached
 * (native/routerChild.mjs:1-7) and only when router-runtime/data-plane-router exists (main.js:69-71).
 */
export function routerListener(browserPid) {
  const mem = treeMemory(browserPid);
  if (mem.error) return { unreadable: mem.error };
  const router = mem.processes.find((p) => /data-plane-router/.test(p.name));
  if (!router) return { none: `no data-plane-router in the app's ${mem.processes.length} processes (no database attached)` };
  if (process.platform !== "linux") return { unreadable: `router pid ${router.pid} runs; its port is not readable on ${process.platform}` };
  try {
    const port = /(?:^|\0)DATA_PLANE_ROUTER_PORT=(\d+)/.exec(readFileSync(`/proc/${router.pid}/environ`, "utf8"))?.[1];
    return port ? { port: Number(port), pid: router.pid } : { unreadable: `router pid ${router.pid} has no DATA_PLANE_ROUTER_PORT` };
  } catch (error) {
    return { unreadable: `router pid ${router.pid}: ${error.code || error.message}` };
  }
}
