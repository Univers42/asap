"use strict";
// The machines as the files edition starts them (DESIGN §4.4): the registry beside the systems
// store, its two boxes behind the shared box limiter, the reaper before any link, a ping on resume
// and every link stopped before the app quits.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { watchMachines } = require("../desktop-files-edition");
const { bootMachines: boot } = require("./support/machines-edition.js");

const ID = "1b2c3d4e-0000-4000-8000-000000000001";
const NO_MACHINES = { skip: process.platform === "win32" ? "the files edition makes no machines on win32 (MS27)" : false };
const office = { kind: "ssh", label: "Studio", user: "alice", routes: [{ name: "Office", host: "10.0.0.5" }] };

test("the files edition reaps the last launch's orphans, then serves the machines with h6Machines (MS10, DESIGN §4.4)", NO_MACHINES, async (t) => {
  const stale = (dataDir) => {
    fs.mkdirSync(path.join(dataDir, "machines"), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dataDir, "machines", `${ID}.pids`), "4194305\n", { mode: 0o600 });
  };
  const { edition, call, dataDir } = await boot(t, {}, { before: stale });
  assert.equal(fs.existsSync(path.join(dataDir, "machines", `${ID}.pids`)), false);
  assert.equal((await call("GET", "/api/capabilities")).body.capabilities.h6Machines, true);
  assert.equal(typeof edition.machines.resumeAll, "function");
  assert.equal(typeof edition.machines.stopAll, "function");
});

test("the machine boxes wait their turn in the box limiter: an unfocused window opens none and scans nothing (429 busy)", NO_MACHINES, async (t) => {
  const asked = [];
  const machine = {
    isFocused: () => false,
    confirmRoutes: async () => { asked.push("routes"); return true; },
    confirmKey: async () => { asked.push("key"); return true; },
    scanKeys: async () => { asked.push("scan"); return []; },
  };
  const { call } = await boot(t, machine);
  const answer = await call("POST", "/api/systems", office);
  assert.equal(answer.status, 429);
  assert.equal(answer.body.error, "busy");
  assert.deepEqual(asked, []);
});

test("both machine boxes reach the owner through startFilesEdition's machine option", NO_MACHINES, async (t) => {
  const asked = [];
  const machine = {
    isFocused: () => true,
    confirmRoutes: async ({ label, routes }) => { asked.push(["routes", label, routes.map((r) => r.name)]); return true; },
    confirmKey: async ({ label, routes }) => { asked.push(["key", label, routes]); return false; },
    scanKeys: async ({ routes }) => routes.map(({ name }) => ({ name, result: "keys", keys: ["ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDZUu+S7r1cAf+020w26EUpKY+8txxQ/Kz35q5zdtX56"] })),
  };
  const { call } = await boot(t, machine);
  const answer = await call("POST", "/api/systems", office);
  assert.equal(answer.status, 403);
  assert.deepEqual(asked, [["routes", "Studio", ["Office"]], ["key", "Studio", ["Office"]]]);
});

test("MS27: on win32 the files edition makes no machines: an ssh add opens no box and scans nothing, connect is 404, the frame host gets no registry", async (t) => {
  const asked = [];
  const machine = {
    isFocused: () => true,
    confirmRoutes: async () => { asked.push("routes"); return true; },
    confirmKey: async () => { asked.push("key"); return true; },
    scanKeys: async () => { asked.push("scan"); return []; },
  };
  const { edition, call } = await boot(t, machine, { platform: "win32" });
  assert.equal(edition.machines, null);
  const answer = await call("POST", "/api/systems", office);
  assert.equal(answer.status, 422);
  assert.deepEqual(asked, []);
  assert.deepEqual(await call("POST", `/api/systems/${ID}/connect`), { status: 404, body: { error: "not_found" } });
  assert.equal(Object.hasOwn((await call("GET", "/api/capabilities")).body.capabilities, "h6Machines"), false);
});

function fakeElectron() {
  const app = new EventEmitter();
  app.quits = 0;
  app.quit = () => { app.quits += 1; };
  const quitEvent = () => { const event = { prevented: false, preventDefault() { event.prevented = true; } }; app.emit("before-quit", event); return event; };
  return { app, powerMonitor: new EventEmitter(), quitEvent };
}

test("resume pings every machine (MS13)", () => {
  const { app, powerMonitor } = fakeElectron();
  let pings = 0;
  watchMachines({ machines: { resumeAll: async () => { pings += 1; }, stopAll: async () => {} }, powerMonitor, app });
  powerMonitor.emit("resume");
  assert.equal(pings, 1);
});

test("before-quit holds the quit until every machine stopped, then quits once (MS10)", async () => {
  const { app, powerMonitor, quitEvent } = fakeElectron();
  let stops = 0;
  let release;
  const stopped = new Promise((resolve) => { release = resolve; });
  watchMachines({ machines: { resumeAll: async () => {}, stopAll: () => { stops += 1; return stopped; } }, powerMonitor, app });
  assert.equal(quitEvent().prevented, true);
  assert.equal(quitEvent().prevented, true);
  assert.equal(stops, 1);
  assert.equal(app.quits, 0);
  release();
  await new Promise(setImmediate);
  assert.equal(app.quits, 1);
  assert.equal(quitEvent().prevented, false);
  assert.equal(stops, 1);
});

test("a stop that outlasts the quit budget does not hold the quit (MS40)", async () => {
  const { app, powerMonitor, quitEvent } = fakeElectron();
  watchMachines({ machines: { resumeAll: async () => {}, stopAll: () => new Promise(() => {}) }, powerMonitor, app, quitBudgetMs: 20 });
  const started = Date.now();
  quitEvent();
  while (app.quits === 0 && Date.now() - started < 2000) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(app.quits, 1);
});

// Caveat: reads main.js as text without running Electron; wiring built dynamically would pass unseen.
test("main.js gives the files edition both machine boxes and hands its machines to watchMachines with Electron's powerMonitor (MS10, MS13)", () => {
  const main = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
  assert.match(main, /const \{[^}]*\bpowerMonitor\b[^}]*\} = require\("electron"\)/);
  assert.match(main, /const \{[^}]*\bconfirmRoutes, confirmKey\b[^}]*\} = require\("\.\/desktop-confirms"\)/);
  assert.match(main, /startFilesEdition\(\{[^\n]*machine: \{ confirmRoutes, confirmKey, isFocused: [^\n]*\} \}\)/);
  assert.match(main, /if \(filesEdition\.machines\) watchMachines\(\{ machines: filesEdition\.machines, powerMonitor, app \}\);/);
});
