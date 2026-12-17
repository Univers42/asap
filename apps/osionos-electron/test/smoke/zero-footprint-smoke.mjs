// Zero-footprint gate: an app nobody has used must cost nothing. Drives one isolated copy of the
// built app (throwaway HOME, own Xvfb on Linux; mac-copy-isolated.sh on macOS), never the owner's.
//   node zero-footprint-smoke.mjs --app /opt/osionos/osionos            (Linux)
//   node zero-footprint-smoke.mjs --mac-zip ~/.asap-test/<app>-mac.zip  (macOS, run ON the Mac)
// Flags: --cycles N (20, ruling OR38)  --idle "30,120"  --grace-connections S (360)  --grace S (10)
//        --only z1,z2,z4  --out FILE (JSON lines also appended there)
// One JSON line per check; exit 0 only when every check passes, 1 on a failure, 3 if a check SKIPPED.
// Caveat: thresholds (fds +2, threads +4, 10 MB, 8-process allowlist) come from the audit's one
// Linux and one Mac run, not from a distribution; a flaky bound is a calibration to revisit, not a
// pass. Z2 compares each close with the idle set measured in the same run, so ZF-01 (an extra
// renderer at idle) fails Z1 alone instead of failing every cycle too.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, appendFileSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import {
  ownedProcesses, takeBefore, listeners, countByRole, sameCounts, mainProc,
} from "./zero-footprint-procs.mjs";

const argv = process.argv.slice(2);
const flag = (name, dflt) => { const i = argv.indexOf(`--${name}`); return i < 0 ? dflt : argv[i + 1]; };
const platform = process.platform;
const CYCLES = Number(flag("cycles", 20));
const IDLES = flag("idle", "30,120").split(",").map(Number);
const GRACE = { connections: Number(flag("grace-connections", 360)), launcher: Number(flag("grace", 10)), apps: Number(flag("grace", 10)) };
const ONLY = flag("only", "z1,z2,z3,z4,z5").split(",");
const OUT = flag("out", "");
const OS = platform === "darwin" ? "mac" : "linux";
// Roles from --type=; Linux has the zygote pair and its sandbox helper, the Mac has helpers only.
const ALLOW = platform === "darwin"
  ? { main: 1, "gpu-process": 1, utility: 1, renderer: 1 }
  : { main: 1, zygote: 4, "gpu-process": 1, utility: 1, renderer: 1 };
const results = [];
function emit(check, status, detail) {
  const line = JSON.stringify({ check, os: OS, status, ...detail });
  results.push(status);
  console.log(line);
  if (OUT) appendFileSync(OUT, `${line}\n`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });

// ---- launch / stop -------------------------------------------------------------------------
const MAC_T = join(homedir(), ".asap-test");
async function launch() {
  const port = await freePort();
  process.env.SMOKE_CDP_PORT = String(port);
  const before = takeBefore(platform);
  if (platform === "darwin") {
    const name = `zfgate${port}`;
    execFileSync(join(MAC_T, "mac-copy-isolated.sh"), ["start", name, flag("mac-zip", ""), String(port)], { stdio: "inherit", timeout: 120000 });
    const bundle = join(MAC_T, `copy-${name}`);
    return { port, ctx: { platform, bundle, before }, stop: () => execFileSync(join(MAC_T, "mac-copy-isolated.sh"), ["stop", name], { timeout: 60000 }) };
  }
  const home = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "zfgate-"));
  const xvfb = spawn("Xvfb", ["-displayfd", "3", "-screen", "0", "1440x900x24", "-nolisten", "tcp"], { stdio: ["ignore", "ignore", "ignore", "pipe"] });
  const display = await new Promise((res) => xvfb.stdio[3].once("data", (d) => res(`:${String(d).trim()}`)));
  const env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: `${home}/c`, XDG_DATA_HOME: `${home}/d`, XDG_CACHE_HOME: `${home}/k`, DISPLAY: display };
  const app = spawn(flag("app", "/opt/osionos/osionos"), [`--remote-debugging-port=${port}`, "--password-store=basic"], { env, stdio: "ignore", detached: true });
  const ctx = { platform, home, before, rootPid: app.pid };
  const stop = () => {
    for (const p of ownedProcesses(ctx)) { try { process.kill(p.pid, "SIGKILL"); } catch { /* already gone */ } }
    xvfb.kill("SIGKILL");
    rmSync(home, { recursive: true, force: true });
  };
  return { port, ctx, stop };
}

// WHY a query string: smoke-cdp reads SMOKE_CDP_PORT once at import, so each launch needs a fresh module instance or it talks to the previous (dead) port.
const loadCdp = (port) => import(`./smoke-cdp.mjs?port=${port}`);

// ---- page driving over CDP -----------------------------------------------------------------
const MOD = { ctrl: 2, meta: 4 };
async function connect(cdpMod) {
  const page = await cdpMod.pageTarget();
  const c = cdpMod.cdp(page.webSocketDebuggerUrl);
  await c.ready;
  const evalJs = async (expr) => (await c.send("Runtime.evaluate", { expression: expr, returnByValue: true })).result?.result?.value;
  const key = async (k, code, vk, mod) => {
    for (const type of ["rawKeyDown", "keyUp"]) await c.send("Input.dispatchKeyEvent", { type, key: k, code, windowsVirtualKeyCode: vk, modifiers: mod });
  };
  return { c, evalJs, key };
}
// WHY topmost-at-its-centre only: a hidden keep-alive tab (Home) still holds a "Connections" button; clicking it opens nothing.
const clickLabel = (label) => `(()=>{const l=${JSON.stringify(label)};const e=[...document.querySelectorAll('button,[role=menuitem]')].filter(b=>(b.getAttribute('aria-label')||b.textContent.trim())===l&&(r=>r.width>0&&r.y>=0&&r.y<innerHeight&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button,[role=menuitem]')===b)(b.getBoundingClientRect())).sort((x,y)=>x.getBoundingClientRect().y-y.getBoundingClientRect().y)[0];if(e)e.click();return !!e})()`;
async function until(fn, ms = 8000) { for (let t = 0; t < ms; t += 250) { if (await fn()) return true; await sleep(250); } return false; }
const cmdMod = platform === "darwin" ? MOD.meta : MOD.ctrl;
const FEATURES = {
  launcher: {
    isOpen: "!!document.querySelector('[role=dialog]')",
    async open(d) { await d.key("k", "KeyK", 75, cmdMod); },
    // WHY Escape: the launcher's own close control is Escape, and only with an empty query (typing then Escape clears the text first).
    async close(d) { await d.key("Escape", "Escape", 27, 0); },
  },
  apps: {
    isOpen: "!!document.querySelector('section[aria-label=\"Apps desktop\"]')",
    async open(d) { await d.evalJs(clickLabel("Home")); await until(() => d.evalJs(clickLabel("Apps")), 3000); },
    async close(d) { await d.evalJs(clickLabel("Home")); await until(() => d.evalJs(clickLabel("Dashboard")), 3000); },
  },
  connections: {
    isOpen: "!!document.querySelector('[data-testid=\"local-apps\"]')",
    // Caveat: the shortcut's modifier differed between audit runs, so both are tried in turn.
    async open(d) {
      for (const mod of [cmdMod, cmdMod === 2 ? 4 : 2]) {
        await d.key(",", "Comma", 188, mod);
        for (let i = 0; i < 4; i++) {
          if (await until(() => d.evalJs(clickLabel("Connections")), 1500)) { if (await until(() => d.evalJs(FEATURES.connections.isOpen), 3000)) return; }
        }
      }
    },
    async close(d) { await d.evalJs(clickLabel("Close Settings")); },
  },
};

// ---- snapshots -----------------------------------------------------------------------------
const zombies = [];
async function snap(l, cdpMod) {
  const procs = ownedProcesses(l.ctx);
  for (const p of procs) if (p.state === "Z") zombies.push(p.pid);
  const targets = (await (await fetch(`http://127.0.0.1:${l.port}/json`)).json()).map((t) => `${t.type} ${t.url.split("/")[2] || t.url}`);
  const socks = listeners(procs.map((p) => p.pid), platform).filter((s) => !s.includes(`:${l.port}`) && !s.includes("SingletonSocket"));
  const main = mainProc(procs);
  const util = procs.filter((p) => p.role === "utility");
  const mem = platform === "darwin" ? (main?.mem_mb ?? 0) : (main?.mem_mb ?? 0) + util.reduce((a, p) => a + p.mem_mb, 0);
  return { procs, roles: countByRole(procs), targets, socks, fds: main?.fds ?? 0, threads: main?.threads ?? 0, mem_mb: Math.round(mem * 10) / 10 };
}
const onlyPage = (targets) => targets.length === 1 && targets[0].startsWith("page ");
const z1Holds = (s) => sameCounts(s.roles, ALLOW) && s.socks.length === 0 && onlyPage(s.targets);

async function z1(l, cdpMod) {
  const t0 = Date.now();
  for (const idle of IDLES) {
    await sleep(Math.max(0, idle * 1000 - (Date.now() - t0)));
    const s = await snap(l, cdpMod);
    emit("Z1", z1Holds(s) ? "pass" : "fail", { idle_s: idle, roles: s.roles, allow: ALLOW, listeners: s.socks, targets: s.targets, mem_mb: s.mem_mb });
  }
}

async function z23(l, cdpMod, d, baseline) {
  for (const [name, f] of Object.entries(FEATURES)) {
    const series = [];
    let returned = true;
    for (let i = 1; i <= CYCLES; i++) {
      await f.open(d);
      const opened = await until(() => d.evalJs(f.isOpen));
      await f.close(d);
      const closed = await until(() => d.evalJs(`!(${f.isOpen})`));
      let s; const t0 = Date.now();
      for (;;) { s = await snap(l, cdpMod); if (sameCounts(s.roles, baseline.roles) || Date.now() - t0 > GRACE[name] * 1000) break; await sleep(2000); }
      const ok = opened && closed && sameCounts(s.roles, baseline.roles);
      returned &&= ok;
      series.push({ cycle: i, opened, closed, back_to_idle: sameCounts(s.roles, baseline.roles), back_s: Math.round((Date.now() - t0) / 1000), roles: s.roles, fds: s.fds, threads: s.threads, mem_mb: s.mem_mb });
    }
    emit("Z2", returned ? "pass" : "fail", { feature: name, grace_s: GRACE[name], series });
    const c1 = series[0], c2 = series[Math.min(1, series.length - 1)], cn = series.at(-1);
    const d1 = { fds: c1.fds - baseline.fds, threads: c1.threads - baseline.threads };
    // Spec bound is growth after cycle 1; cycle-1-vs-idle is reported only (first open lazily costs fds, measured +5 fds on Linux incl. the CDP socket).
    const after1 = { fds: cn.fds - c1.fds, threads: cn.threads - c1.threads };
    const drift = { fds: cn.fds - c2.fds, threads: cn.threads - c2.threads, mem_mb: Math.round((cn.mem_mb - c2.mem_mb) * 10) / 10 };
    const ok3 = series.every((x) => x.opened && x.closed) && after1.fds <= 2 && after1.threads <= 4 && drift.fds <= 0 && drift.threads <= 0 && drift.mem_mb <= 10;
    emit("Z3", ok3 ? "pass" : "fail", { feature: name, cycle1_vs_idle: d1, cycleN_vs_cycle1: after1, cycleN_vs_cycle2: drift, bounds: { fds: 2, threads: 4, mem_mb: 10 } });
  }
}

async function z4(signal, limitS) {
  const l = await launch();
  const cdpMod = await loadCdp(l.port);
  try {
    await cdpMod.pageTarget();
    await sleep(15000);
    const main = mainProc(ownedProcesses(l.ctx));
    if (!main) { emit("Z4", "skip", { signal, reason: "no main process found by marker" }); return; }
    process.kill(main.pid, signal);
    let left = [];
    const t0 = Date.now();
    while (Date.now() - t0 < limitS * 1000) { left = ownedProcesses(l.ctx).filter((p) => p.pid !== main.pid || p.state !== "Z"); if (!left.length) break; await sleep(500); }
    emit("Z4", left.length ? "fail" : "pass", { signal, limit_s: limitS, survivors: left.map((p) => `${p.pid}:${p.role}`) });
  } finally { l.stop(); }
}

// ---- main ----------------------------------------------------------------------------------
async function main() {
  if (OUT) mkdirSync(join(OUT, ".."), { recursive: true });
  if (!ONLY.some((o) => ["z1", "z2", "z3", "z5"].includes(o))) { /* Z4 only */ } else {
    const l = await launch();
    const cdpMod = await loadCdp(l.port);
    try {
      const d = await connect(cdpMod);
      // WHY: a key sent before the shell mounts goes nowhere and the first feature "never opens".
      if (!(await until(() => d.evalJs("!!document.querySelector('[aria-label=Home]')"), 60000))) throw new Error("the app shell never mounted (no Home button in 60 s)");
      if (ONLY.includes("z1")) await z1(l, cdpMod);
      const idleSet = await snap(l, cdpMod);
      if (ONLY.includes("z2") || ONLY.includes("z3")) await z23(l, cdpMod, d, idleSet);
      d.c.close();
    } finally { l.stop(); }
  }
  if (ONLY.includes("z4")) { await z4("SIGTERM", 10); await z4("SIGKILL", 5); }
  if (ONLY.includes("z5")) emit("Z5", zombies.length ? "fail" : "pass", { zombies: [...new Set(zombies)] });
}
await main().catch((e) => { emit("RUN", "fail", { error: String(e?.stack || e) }); });
process.exit(results.includes("fail") ? 1 : results.includes("skip") ? 3 : 0);
