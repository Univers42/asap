"use strict";
// The route sweep on a manual clock (MS7, MS8, MS31, MS37, DESIGN §4.3 priority grace): launch order, stagger,
// in-flight cap, the 8 s VERSION kill, and which route wins.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createFakeClock, flush } = require("./support/fake-clock.js");

const load = () => import("../native/machineSweep.mjs");
const ROUTES = ["lan", "vpn", "wan", "r4", "r5", "r6"].map((name, i) => ({ id: `r${i}`, name, host: `10.0.0.${i + 1}` }));

function fakeAttempts(clock) {
  const made = [];
  const attempt = (route, index) => {
    let settle;
    const handle = {
      route, index, startedAt: clock.now(), killed: false,
      outcome: new Promise((resolve) => { settle = resolve; }),
      kill() { handle.killed = true; },
      ready() { settle({ ready: true }); },
      failWith(state) { settle({ state }); },
    };
    made.push(handle);
    return handle;
  };
  return { made, attempt };
}

async function sweepOn(routes) {
  const { sweepRoutes } = await load();
  const clock = createFakeClock();
  const { made, attempt } = fakeAttempts(clock);
  let result = null;
  const sweep = sweepRoutes({ routes, attempt, timers: clock });
  sweep.done.then((value) => { result = value; });
  return { clock, made, sweep, result: () => result };
}

test("a dead first route lets the second win, and the result names the second route", async () => {
  const { clock, made, result } = await sweepOn(ROUTES.slice(0, 2));
  await clock.advance(100);
  made[0].failWith("offline");
  await clock.advance(400);
  assert.equal(made.length, 2);
  assert.equal(made[1].startedAt, 500);
  made[1].ready();
  await flush();
  assert.equal(result().route.name, "vpn");
  assert.equal(result().attempt, made[1]);
  assert.equal(made[1].killed, false);
});

test("a faster second route does not beat a slower first route within the 1.5 s grace", async () => {
  const { clock, made, result } = await sweepOn(ROUTES.slice(0, 2));
  await clock.advance(600);
  made[1].ready();
  await clock.advance(1200);
  assert.equal(result(), null, "the second route's VERSION is held while the first is still dialing");
  made[0].ready();
  await flush();
  assert.equal(result().route.name, "lan");
  assert.equal(made[1].killed, true);
});

test("a held VERSION is taken once the grace passes and the slower route is killed", async () => {
  const { clock, made, result } = await sweepOn(ROUTES.slice(0, 2));
  await clock.advance(600);
  made[1].ready();
  await clock.advance(1499);
  assert.equal(result(), null);
  await clock.advance(1);
  assert.equal(result().route.name, "vpn");
  assert.equal(made[0].killed, true);
});

test("MS37: routes start 500 ms apart, at most 3 in flight, and each is killed 8 s after it started", async () => {
  const { clock, made, result } = await sweepOn(ROUTES);
  await clock.advance(7999);
  assert.deepEqual(made.map((a) => a.startedAt), [0, 500, 1000]);
  assert.equal(made.some((a) => a.killed), false);
  await clock.advance(1);
  assert.equal(made[0].killed, true);
  await clock.advance(9000);
  assert.deepEqual(made.map((a) => a.startedAt), [0, 500, 1000, 8000, 8500, 9000]);
  assert.ok(made.every((a) => a.killed));
  assert.deepEqual(result(), { state: "offline", mismatched: [] });
  assert.equal(clock.now(), 17000);
});

test("a failed route frees its slot for the next one at the stagger, not at the 8 s kill", async () => {
  const { clock, made } = await sweepOn(ROUTES.slice(0, 4));
  await clock.advance(1000);
  made[1].failWith("offline");
  await clock.advance(500);
  assert.deepEqual(made.map((a) => a.startedAt), [0, 500, 1000, 1500]);
});

test("MS31: a mismatched first route fails alone and a verifying second route carries the link", async () => {
  const { clock, made, result } = await sweepOn(ROUTES.slice(0, 2));
  await clock.advance(100);
  made[0].failWith("key-changed");
  await clock.advance(400);
  made[1].ready();
  await flush();
  assert.equal(result().route.name, "vpn");
  assert.deepEqual(result().mismatched.map((r) => r.name), ["lan"]);
  assert.equal(made[1].killed, false);
});

test("MS31: a mismatch ranks below a refused login, which proves the pin verified", async () => {
  const { clock, made, result } = await sweepOn(ROUTES.slice(0, 2));
  await clock.advance(100);
  made[0].failWith("key-changed");
  await clock.advance(400);
  made[1].failWith("needs-key");
  await flush();
  assert.deepEqual(result(), { state: "needs-key", mismatched: [ROUTES[0]] });
});

test("MS31: key-changed only when every route failed and one mismatched; offline ranks lowest", async () => {
  const { clock, made, result } = await sweepOn(ROUTES.slice(0, 3));
  await clock.advance(1000);
  made[0].failWith("offline");
  made[1].failWith("key-changed");
  made[2].failWith("offline");
  await flush();
  assert.deepEqual(result(), { state: "key-changed", mismatched: [ROUTES[1]] });
});

test("MS31: a missing SFTP subsystem also outranks a mismatch", async () => {
  const { clock, made, result } = await sweepOn(ROUTES.slice(0, 2));
  await clock.advance(500);
  made[0].failWith("no-sftp");
  made[1].failWith("key-changed");
  await flush();
  assert.equal(result().state, "no-sftp");
});

test("when every route fails, the sweep reports the most telling failure", async () => {
  const { clock, made, result } = await sweepOn(ROUTES.slice(0, 3));
  await clock.advance(1000);
  made[0].failWith("offline");
  made[1].failWith("needs-key");
  made[2].failWith("no-sftp");
  await flush();
  assert.deepEqual(result(), { state: "needs-key", mismatched: [] });
});

test("a first-route VERSION is taken at once and later routes never start", async () => {
  const { clock, made, result } = await sweepOn(ROUTES.slice(0, 3));
  await clock.advance(100);
  made[0].ready();
  await clock.advance(2000);
  assert.equal(result().route.name, "lan");
  assert.equal(made.length, 1);
  assert.equal(clock.pending(), 0, "no timer outlives the sweep");
});

test("cancel kills every attempt and no timer is left behind", async () => {
  const { clock, made, sweep, result } = await sweepOn(ROUTES.slice(0, 3));
  await clock.advance(600);
  sweep.cancel();
  await flush();
  assert.ok(made.every((a) => a.killed));
  assert.equal(result().state, "offline");
  assert.equal(clock.pending(), 0);
});

test("no route at all is offline without an attempt", async () => {
  const { made, result } = await sweepOn([]);
  await flush();
  assert.deepEqual(result(), { state: "offline", mismatched: [] });
  assert.equal(made.length, 0);
});
