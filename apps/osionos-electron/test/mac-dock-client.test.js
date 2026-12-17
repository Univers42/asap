"use strict";

// Main's end of the docking helper (S10 MD3, MD25), driven by a fake osascript: the helper is
// spawned by the first request only, an unasked exit of any kind is handled once with nothing
// replayed, close() ends it on stdin EOF or kills it, and the revival cap is exact.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");

const load = () => import("../native/macDockClient.mjs");

function fakeTimers() {
  let now = 0;
  let next = 1;
  const due = new Map();
  return {
    setTimeout(fn, ms) { const id = next++; due.set(id, { at: now + ms, fn }); return id; },
    clearTimeout(id) { due.delete(id); },
    advance(ms) {
      now += ms;
      for (const [id, t] of [...due].sort((a, b) => a[1].at - b[1].at)) {
        if (t.at <= now && due.has(id)) { due.delete(id); t.fn(); }
      }
    },
    count: () => due.size,
  };
}

function fakeSpawn() {
  const spawned = [];
  const spawn = (cmd, args) => {
    const proc = new EventEmitter();
    proc.stdin = new PassThrough();
    proc.stdout = new PassThrough();
    proc.written = [];
    proc.stdin.on("data", (d) => proc.written.push(String(d)));
    proc.killed = null;
    proc.kill = (signal) => { proc.killed = signal; };
    proc.cmd = [cmd, ...args];
    spawned.push(proc);
    return proc;
  };
  return { spawn, spawned };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

async function rig() {
  const { createMacDockClient } = await load();
  const timers = fakeTimers();
  const { spawn, spawned } = fakeSpawn();
  const deaths = [];
  const client = createMacDockClient({ spawn, helperPath: "/x/macDockHelper.js", onDeath: (r) => deaths.push(r), timers });
  return { client, timers, spawned, deaths };
}

describe("macDockClient", () => {
  it("spawns nothing until the first request, then one osascript for all requests (MD3)", async () => {
    const { client, spawned } = await rig();
    assert.equal(spawned.length, 0);
    const a = client.request("ping");
    const b = client.request("frame", [42]);
    assert.equal(spawned.length, 1);
    assert.deepEqual(spawned[0].cmd, ["/usr/bin/osascript", "-l", "JavaScript", "/x/macDockHelper.js"]);
    await tick();
    assert.deepEqual(spawned[0].written.join(""), "1 ping\n2 frame 42\n");
    spawned[0].stdout.write('{"id":2,"frame":[1,2,3,4]}\n\n{"id":1,"ok":tr');
    spawned[0].stdout.write('ue}\n');
    assert.deepEqual(await a, { id: 1, ok: true });
    assert.deepEqual(await b, { id: 2, frame: [1, 2, 3, 4] });
  });

  it("rejects a malformed request without writing it", async () => {
    const { client, spawned } = await rig();
    await assert.rejects(client.request("set", [42, Number.NaN, 0, 1, 1]));
    await assert.rejects(client.request("activate", [42]));
    assert.equal(spawned.length, 0);
  });

  for (const [name, kill, reason] of [
    ["exit 139", (p) => p.emit("exit", 139, null), "exit:139"],
    ["a signal", (p) => p.emit("exit", null, "SIGSEGV"), "exit:SIGSEGV"],
    ["exit 0", (p) => p.emit("exit", 0, null), "exit:0"],
    ["stdout EOF", (p) => p.stdout.end(), "eof"],
    ["a spawn error", (p) => p.emit("error", new Error("ENOENT")), "spawn_error"],
  ]) {
    it(`handles ${name} once: in-flight rejected, nothing replayed (MD25)`, async () => {
      const { client, spawned, deaths, timers } = await rig();
      const inFlight = assert.rejects(client.request("hide", [42]), new RegExp(reason));
      kill(spawned[0]);
      await tick();
      await inFlight;
      spawned[0].emit("exit", 1, null);
      assert.deepEqual(deaths, [reason]);
      assert.equal(client.state(), "dead");
      assert.equal(spawned[0].killed, "SIGKILL");
      await assert.rejects(client.request("ping"), /dead/);
      assert.equal(spawned.length, 1);
      assert.equal(timers.count(), 0);
    });
  }

  it("takes no answer in 1 s for a dead helper", async () => {
    const { client, spawned, deaths, timers } = await rig();
    const p = assert.rejects(client.request("ping"), /no_answer/);
    timers.advance(999);
    assert.deepEqual(deaths, []);
    timers.advance(1);
    await p;
    assert.deepEqual(deaths, ["no_answer"]);
    assert.equal(spawned[0].killed, "SIGKILL");
  });

  it("revive lets the next request spawn a fresh helper", async () => {
    const { client, spawned } = await rig();
    client.request("ping").catch(() => {});
    spawned[0].emit("exit", 139, null);
    client.revive();
    client.request("ping").catch(() => {});
    assert.equal(spawned.length, 2);
  });

  it("close ends stdin, kills a helper that lingers, and is not a death (MD3)", async () => {
    const { client, spawned, deaths, timers } = await rig();
    const p = assert.rejects(client.request("ping"), /closed/);
    let ended = false;
    spawned[0].stdin.on("finish", () => { ended = true; });
    client.close();
    await p;
    await tick();
    assert.equal(ended, true);
    assert.equal(client.state(), "idle");
    timers.advance(899);
    assert.equal(spawned[0].killed, null);
    timers.advance(1);
    assert.equal(spawned[0].killed, "SIGKILL");
    spawned[0].emit("exit", null, "SIGKILL");
    assert.deepEqual(deaths, []);
  });

  it("close clears its kill timer when the helper exits on EOF", async () => {
    const { client, spawned, timers } = await rig();
    client.request("ping").catch(() => {});
    client.close();
    spawned[0].emit("exit", 0, null);
    assert.equal(timers.count(), 0);
    assert.equal(spawned[0].killed, null);
  });
});

describe("afterDeath revival cap (MD25)", () => {
  const MIN = 60 * 1000;
  it("respawns a first death", async () => {
    const { afterDeath } = await load();
    assert.equal(afterDeath(1000, []), "respawn");
  });
  it("turns docking off for a death within 5 s of a respawn", async () => {
    const { afterDeath } = await load();
    assert.equal(afterDeath(4999, [0]), "off");
  });
  it("turns docking off when the last respawn is under 10 min old", async () => {
    const { afterDeath } = await load();
    assert.equal(afterDeath(10 * MIN - 1, [0]), "off");
    assert.equal(afterDeath(10 * MIN, [0]), "respawn");
  });
  it("turns docking off past 2 respawns this session", async () => {
    const { afterDeath } = await load();
    assert.equal(afterDeath(100 * MIN, [0, 20 * MIN]), "off");
  });
});
