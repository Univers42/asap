// remotePollHub: a machine folder's watch is a 5 s re-list through the link (MS24), announced with
// fs-watch's messages, capped at 32 per machine, and gone the moment it is unsubscribed.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createFakeClock } = require("./support/fake-clock.js");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "native", "remotePollHub.mjs")).href);

const entry = (name, size = 1, mtimeMs = 1000) => ({ name, kind: "file", size, mtimeMs });

function setup(hubOptions = {}) {
  const clock = createFakeClock();
  const folder = { entries: [entry("a.md")], lists: 0, fail: null };
  const relist = async () => {
    folder.lists += 1;
    if (folder.fail) throw folder.fail;
    return { entries: folder.entries.slice(), skipped: 0, truncated: false };
  };
  return { clock, folder, relist, options: { schedule: clock.setTimeout, cancel: clock.clearTimeout, ...hubOptions } };
}

test("a file created remotely is announced as changed within two polls (MS24)", async () => {
  const { createPollHub, POLL_LIMITS } = await load();
  const { clock, folder, relist, options } = setup();
  const hub = createPollHub(options);
  const sent = [];
  const socket = hub.forSocket((message) => sent.push(message));
  const watch = socket.add({ machine: "m1", relist, first: await relist() });
  assert.ok(Number.isSafeInteger(watch) && watch > 2 ** 32);
  folder.entries.push(entry("new.md"));
  folder.entries[0] = entry("a.md", 2);
  await clock.advance(POLL_LIMITS.intervalMs * 2);
  assert.deepEqual(sent, [{ op: "changed", watch, names: ["a.md", "new.md"] }]);
  folder.entries = [];
  await clock.advance(POLL_LIMITS.intervalMs);
  assert.deepEqual(sent.at(-1), { op: "changed", watch, names: ["a.md", "new.md"] });
});

test("an unchanged folder sends nothing and more than 64 names become one rescan", async () => {
  const { createPollHub, POLL_LIMITS } = await load();
  const { clock, folder, relist, options } = setup();
  const sent = [];
  const socket = createPollHub(options).forSocket((message) => sent.push(message));
  const watch = socket.add({ machine: "m1", relist, first: await relist() });
  await clock.advance(POLL_LIMITS.intervalMs * 3);
  assert.deepEqual(sent, []);
  for (let i = 0; i < 70; i += 1) folder.entries.push(entry(`n${i}`));
  await clock.advance(POLL_LIMITS.intervalMs);
  assert.deepEqual(sent, [{ op: "rescan", watch }]);
});

test("unsubscribing or closing the socket stops the polling (MS24)", async () => {
  const { createPollHub, POLL_LIMITS } = await load();
  const { clock, folder, relist, options } = setup();
  const socket = createPollHub(options).forSocket(() => {});
  const one = socket.add({ machine: "m1", relist, first: await relist() });
  socket.add({ machine: "m1", relist, first: await relist() });
  await clock.advance(POLL_LIMITS.intervalMs);
  assert.equal(folder.lists, 4);
  assert.equal(socket.remove(one), true);
  assert.equal(socket.remove(one), false);
  await clock.advance(POLL_LIMITS.intervalMs);
  assert.equal(folder.lists, 5);
  socket.closeAll();
  await clock.advance(POLL_LIMITS.intervalMs * 4);
  assert.equal(folder.lists, 5);
  assert.equal(clock.pending(), 0);
});

test("the 33rd watch on one machine answers null across sockets, another machine still gets one (MS24)", async () => {
  const { createPollHub, POLL_LIMITS } = await load();
  const { relist, options } = setup();
  const hub = createPollHub(options);
  const first = await relist();
  const sockets = [hub.forSocket(() => {}), hub.forSocket(() => {})];
  for (let i = 0; i < POLL_LIMITS.perMachine; i += 1) assert.notEqual(sockets[i % 2].add({ machine: "m1", relist, first }), null);
  assert.equal(sockets[0].add({ machine: "m1", relist, first }), null);
  assert.notEqual(sockets[0].add({ machine: "m2", relist, first }), null);
  sockets[1].closeAll();
  assert.notEqual(sockets[0].add({ machine: "m1", relist, first }), null);
});

test("a folder that went away gets one last rescan and its watch ends; a refused poll keeps it", async () => {
  const { createPollHub, POLL_LIMITS } = await load();
  const { FsWireError } = await import(pathToFileURL(path.join(__dirname, "..", "native", ".generated", "hostfs", "fs-errors.mjs")).href);
  const { clock, folder, relist, options } = setup();
  const sent = [];
  const socket = createPollHub(options).forSocket((message) => sent.push(message));
  const watch = socket.add({ machine: "m1", relist, first: await relist() });
  folder.fail = new FsWireError("Interrupted");
  await clock.advance(POLL_LIMITS.intervalMs * 2);
  assert.deepEqual(sent, []);
  assert.equal(socket.has(watch), true);
  folder.fail = new FsWireError("NotFound");
  await clock.advance(POLL_LIMITS.intervalMs);
  assert.deepEqual(sent, [{ op: "rescan", watch }]);
  assert.equal(socket.has(watch), false);
  assert.equal(clock.pending(), 0);
});

test("dropWhere ends the matching watches of every socket with the last rescan a gone folder gets (F12)", async () => {
  const { createPollHub } = await load();
  const { clock, relist, options } = setup();
  const hub = createPollHub(options);
  const sent = [];
  const a = hub.forSocket((message) => sent.push(message));
  const b = hub.forSocket((message) => sent.push(message));
  const first = await relist();
  const kept = a.add({ machine: "m2", relist, first });
  const gone = [a.add({ machine: "m1", root: "r1", relist, first }), b.add({ machine: "m1", root: "r1", relist, first })];
  hub.dropWhere((watch) => watch.machine === "m1");
  assert.equal(a.has(gone[0]) || b.has(gone[1]), false);
  assert.equal(a.has(kept), true);
  assert.equal(clock.pending(), 1);
  assert.deepEqual(sent, [{ op: "rescan", watch: gone[0] }, { op: "rescan", watch: gone[1] }]);
});

test("MW20: our own temp coming and going in a watched folder announces nothing; a user's look-alike does", async () => {
  const { createPollHub, POLL_LIMITS } = await load();
  const { clock, folder, relist, options } = setup();
  const sent = [];
  const watch = createPollHub(options).forSocket((message) => sent.push(message)).add({ machine: "m1", relist, first: await relist() });
  folder.entries.push(entry(`.osionos-${"c3".repeat(16)}.tmp`));
  await clock.advance(POLL_LIMITS.intervalMs * 2);
  assert.deepEqual(sent, []);
  folder.entries.push(entry(".notes.osionos-x.tmp"));
  await clock.advance(POLL_LIMITS.intervalMs * 2);
  assert.deepEqual(sent, [{ op: "changed", watch, names: [".notes.osionos-x.tmp"] }]);
});
