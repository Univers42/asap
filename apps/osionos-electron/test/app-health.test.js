"use strict";

// Which addresses this device checks (native/appHealth.mjs, ruling apps-os AO19, AO21, AO24):
// none at launch, an app from the moment its owner opens or adds it, never past a moved address.

const { it } = require("node:test");
const assert = require("node:assert/strict");

const SCOPE = "user:owner";
const endpoint = (id, origin, network, healthPath = null) => ({ id, url: `${origin}/`, origin, network, healthPath });
const keyOf = (appId, endpointId) => JSON.stringify([SCOPE, appId, endpointId]);

async function setup(rows) {
  const { createAppHealth } = await import("../native/appHealth.mjs");
  const { createProbeConsent } = await import("../native/probeConsent.mjs");
  const world = { consent: {}, pins: new Map(), probed: [], changes: [], tracked: [], paused: false, answer: () => ({ ok: true, outcome: "up", resolved: "lan", status: 200 }) };
  let scheduler;
  world.health = createAppHealth({
    scope: SCOPE, rows: () => rows, endpointsOf: (row) => row.endpoints, targetOf: (e) => e.origin + (e.healthPath ?? "/"),
    consent: createProbeConsent({ read: () => world.consent, write: (data) => { world.consent = data; } }),
    pins: {
      get: (key) => world.pins.get(key), set: (key, value) => world.pins.set(key, value),
      deleteApp: (_scope, appId) => { for (const key of [...world.pins.keys()]) if (JSON.parse(key)[1] === appId) world.pins.delete(key); },
    },
    probe: async (target, pin) => { world.probed.push([target.target, pin]); return world.answer(target); },
    createScheduler: (options) => (scheduler = {
      track: (key) => world.tracked.push(key), untrack: (key) => { world.tracked = world.tracked.filter((k) => k !== key); },
      pause: () => { world.paused = true; }, resume: () => { world.paused = false; },
    }, Object.assign(scheduler, options)),
    onChange: (change) => world.changes.push(change),
  });
  // One round of the scheduler: each tracked key probed once. A first miss reads "unknown", as the real one's does.
  world.scheduler = () => scheduler;
  world.round = async () => {
    for (const key of [...world.tracked]) {
      const detail = await scheduler.probe(key);
      scheduler.onResult(key, { state: detail.ok ? "up" : "unknown", failures: detail.ok ? 0 : 1, detail });
    }
  };
  return world;
}

it("checks nothing at launch, then only the app its owner opens (AO19, AO24)", async () => {
  const rows = [{ _id: "a", endpoints: [endpoint("primary", "http://192.168.1.20", "lan", "/health")] }, { _id: "b", endpoints: [endpoint("primary", "https://93.184.216.34", "public")] }];
  const world = await setup(rows);
  await world.round();
  assert.deepEqual([world.health.size(), world.health.list(), world.probed, world.consent], [0, [], [], {}]);
  world.health.check("a");
  world.health.check("nobody");
  assert.deepEqual(world.tracked, [keyOf("a", "primary")]);
  assert.deepEqual(world.changes, [{ appId: "a", endpointId: "primary", origin: "http://192.168.1.20", state: "checking" }]);
  await world.round();
  assert.deepEqual(world.probed, [["http://192.168.1.20/health", null]]);
  assert.deepEqual(world.health.list().map((s) => [s.appId, s.state, s.status]), [["a", "up", 200]]);
  // Opening it again changes nothing: one key, no second "checking".
  world.health.check("a");
  assert.deepEqual([world.tracked.length, world.changes.length], [1, 2]);
});

it("pins what a named address first resolved to, and shows a moved or refused one at once", async () => {
  const world = await setup([{ _id: "a", endpoints: [endpoint("primary", "https://crm.example", "named"), endpoint("e1", "http://10.0.0.9", "lan")] }]);
  world.health.check("a");
  await world.round();
  // Only the named address is pinned; a literal carries its class already.
  assert.deepEqual([...world.pins], [[keyOf("a", "primary"), "lan"]]);
  world.answer = (target) => (target.network === "named" ? { ok: false, outcome: "address_changed", resolved: "public" } : { ok: false, outcome: "unreachable" });
  await world.round();
  assert.deepEqual(world.probed.slice(2), [["https://crm.example/", "lan"], ["http://10.0.0.9/", null]]);
  // The moved address is a fact, shown now; the miss waits for the scheduler's three.
  assert.deepEqual(world.health.list().map((s) => [s.endpointId, s.state, s.failures]), [["primary", "address_changed", 1], ["e1", "checking", 1]]);
  assert.equal(world.pins.get(keyOf("a", "primary")), "lan");
});

it("an address the owner moves loses its consent and its pin, then is checked afresh (AO16, AO19)", async () => {
  const rows = [{ _id: "a", endpoints: [endpoint("primary", "https://crm.example", "named")] }];
  const world = await setup(rows);
  world.health.written({ row: rows[0], change: "created" });
  await world.round();
  assert.deepEqual([Object.values(world.consent), world.pins.size], [[["https://crm.example"]], 1]);
  world.health.written({ row: rows[0], change: "edited" });
  assert.equal(world.changes.length, 2);
  rows[0] = { _id: "a", endpoints: [endpoint("primary", "https://new.example", "named")] };
  world.health.written({ row: rows[0], change: "address" });
  assert.deepEqual([Object.values(world.consent), world.pins.size], [[["https://new.example"]], 0]);
  assert.deepEqual(world.changes.slice(2).map((c) => [c.origin, c.state]), [["https://crm.example", "removed"], ["https://new.example", "checking"]]);
  rows.length = 0;
  world.health.written({ row: { _id: "a", endpoints: [] }, change: "removed" });
  assert.deepEqual([world.health.size(), world.health.list(), world.consent, world.tracked], [0, [], {}, []]);
});

it("an app written elsewhere is not checked until its owner opens it here", async () => {
  const rows = [{ _id: "a", endpoints: [endpoint("primary", "http://192.168.1.20", "lan")] }, { _id: "b", endpoints: [endpoint("primary", "http://192.168.1.30", "lan")] }];
  const world = await setup(rows);
  world.health.written({ row: rows[0], change: "edited" });
  assert.equal(world.health.size(), 0);
  world.health.check("b");
  assert.deepEqual(world.tracked, [keyOf("b", "primary")]);
  world.health.pause();
  assert.equal(world.paused, true);
  world.health.resume();
  assert.equal(world.paused, false);
});

it("a check that ran out of time counts as a miss instead of staying on checking", async () => {
  const world = await setup([{ _id: "a", endpoints: [endpoint("primary", "http://192.168.1.20", "lan")] }]);
  world.health.check("a");
  // The scheduler aborted the check and has no answer to pass on.
  world.scheduler().onResult(keyOf("a", "primary"), { state: "down", failures: 3 });
  assert.deepEqual(world.health.list().map((s) => [s.state, s.outcome, s.failures]), [["down", "timeout", 3]]);
  assert.equal(world.scheduler().addressOf(keyOf("a", "primary")), "http://192.168.1.20");
});

it("an answer that comes back after its address moved is not pinned to the new one (AO16)", async () => {
  const rows = [{ _id: "a", endpoints: [endpoint("primary", "https://old.example", "named")] }];
  const world = await setup(rows);
  world.health.check("a");
  let release;
  world.answer = () => new Promise((resolve) => { release = () => resolve({ ok: true, outcome: "up", resolved: "public", status: 200 }); });
  const late = world.scheduler().probe(keyOf("a", "primary"));
  await Promise.resolve();
  rows[0] = { _id: "a", endpoints: [endpoint("primary", "https://new.example", "named")] };
  world.health.written({ row: rows[0], change: "address" });
  release();
  await late;
  assert.equal(world.pins.size, 0);
});

it("hands an app's views the pins the checks compare with (AO33)", async () => {
  const { createAppHealth } = await import("../native/appHealth.mjs");
  const pins = new Map();
  const health = createAppHealth({
    scope: "user:u1", rows: () => [], endpointsOf: () => [], targetOf: () => null, probe: async () => ({ ok: false }), consent: {},
    createScheduler: () => ({ track() {}, untrack() {}, pause() {}, resume() {} }),
    pins: { get: (key) => pins.get(key), set: (key, value) => pins.set(key, value), deleteApp() {} },
  });
  const forApp = health.pinsOf("a");
  assert.equal(forApp.get({ id: "primary" }), undefined);
  forApp.set({ id: "primary" }, "lan");
  assert.deepEqual([...pins], [[JSON.stringify(["user:u1", "a", "primary"]), "lan"]]);
  assert.equal(forApp.get({ id: "primary" }), "lan");
  assert.equal(health.pinsOf("b").get({ id: "primary" }), undefined);
});
