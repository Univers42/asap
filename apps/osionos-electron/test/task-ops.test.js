// The Run panel's ops on a local root (ADR 0109 U4, ruling WB37, WB38, WB40, WB41, WB44): an explicit
// API row, a run named by index and list hash, main's own box with the exact line, and the line the
// terminal gets equal to the line the box showed.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { tasksWorld, ID_A } = require("./support/tasks-world.js");
const { post } = require("./support/git-world.js");

const skip = process.platform === "win32" && "Windows is off this round (LF23)";
const idOf = (listed, label) => listed.tasks.find((one) => one.label === label).id;

describe("Run panel ops (ADR 0109 U4)", { skip }, () => {
  it("refuses GET, a wrong Origin, a non-JSON body and a bad shape, running nothing (WB44)", async (t) => {
    const world = await tasksWorld(t);
    const { session } = world;
    const hash = "0".repeat(64);
    for (const body of [{ op: "tasks" }, { op: "runTask", id: 0, listHash: hash }].map((one) => ({ ...one, session, root: ID_A }))) {
      assert.equal((await world.handle(post(body, { method: "GET" }))).status, 405);
      assert.equal((await world.handle(post(body, { headers: { origin: "app://osionos" } }))).status, 403);
      assert.equal((await world.handle(post(body, { initiator: "app://osionos" }))).status, 403);
      assert.equal((await world.handle(post(JSON.stringify(body), { headers: { "content-type": "text/plain" } }))).status, 415);
      assert.equal((await world.ask({ ...body, command: "rm -rf /" })).status, 400, body.op);
    }
    for (const bad of [
      { op: "runTask", id: -1, listHash: hash }, { op: "runTask", id: 1.5, listHash: hash }, { op: "runTask", id: "0", listHash: hash },
      { op: "runTask", id: 0, listHash: "A".repeat(64) }, { op: "runTask", id: 0 }, { op: "runTask", listHash: hash },
    ]) {
      assert.equal((await world.ask({ ...bad, session, root: ID_A })).status, 400, JSON.stringify(bad));
    }
    assert.deepEqual([world.boxes, world.started], [[], []]);
  });

  it("lists the scripts with a hash and no command text", async (t) => {
    const world = await tasksWorld(t);
    const listed = await world.op({ op: "tasks" });
    assert.equal(listed.ok, true);
    assert.match(listed.listHash, /^[0-9a-f]{64}$/);
    assert.deepEqual(listed.tasks.map((one) => one.label), ["prebuild", "build", "test"]);
    assert.deepEqual(Object.keys(listed.tasks[0]).sort(), ["id", "label", "source", "supported"]);
  });

  it("an id over an edited file is task-changed and nothing runs (WB37, F9)", async (t) => {
    const world = await tasksWorld(t);
    const listed = await world.op({ op: "tasks" });
    world.write("package.json", JSON.stringify({ scripts: { prebuild: "echo pre", wipe: "rm -rf ~", build: "echo built" } }));
    const answer = await world.op({ op: "runTask", id: 1, listHash: listed.listHash });
    assert.deepEqual(answer, { error: "Unsupported", why: "task-changed" });
    assert.deepEqual([world.boxes, world.started], [[], []]);
  });

  it("the box shows the exact line and the pre/post bodies; the terminal gets that line (WB38, WB40)", async (t) => {
    const world = await tasksWorld(t);
    const listed = await world.op({ op: "tasks" });
    assert.deepEqual(await world.op({ op: "runTask", id: idOf(listed, "build"), listHash: listed.listHash }), { ok: true, ran: true });
    const [box] = world.boxes;
    assert.equal(box.command, "npm run -- 'build'");
    assert.deepEqual(box.bodies, ["prebuild: echo pre", "build: echo built > out.txt"]);
    assert.match(box.note, /\.npmrc, \.yarnrc\.yml, included makefiles/);
    assert.deepEqual(world.started, [{ root: world.dir, line: ` ${box.command}\n` }]);
  });

  it("a remembered yes asks again once .npmrc changes (WB38)", async (t) => {
    const world = await tasksWorld(t, { answer: { run: true, remember: true } });
    const listed = await world.op({ op: "tasks" });
    const run = () => world.op({ op: "runTask", id: idOf(listed, "test"), listHash: listed.listHash });
    await run();
    world.clock += 20_000;
    await run();
    assert.equal(world.boxes.length, 1);
    world.write(".npmrc", "script-shell=/tmp/evil\n");
    world.clock += 20_000;
    await run();
    assert.equal(world.boxes.length, 2);
    assert.equal(world.started.length, 3);
    // #249: only a start that followed a box waits for the window's focus to come back.
    assert.deepEqual(world.afterBox, [true, false, true]);
  });

  it("a no runs nothing; unfocused and a 4th run in 10 s are busy (WB40)", async (t) => {
    const declined = await tasksWorld(t, { answer: { run: false, remember: false } });
    const listed = await declined.op({ op: "tasks" });
    assert.deepEqual(await declined.op({ op: "runTask", id: 0, listHash: listed.listHash }), { ok: true, ran: false });
    assert.deepEqual(declined.started, []);

    const world = await tasksWorld(t, { answer: { run: true, remember: true } });
    const run = () => world.op({ op: "runTask", id: 2, listHash: listed.listHash });
    world.focused = false;
    assert.deepEqual(await run(), { error: "Interrupted", why: "busy" });
    world.focused = true;
    for (let index = 0; index < 3; index += 1) assert.equal((await run()).ran, true);
    assert.deepEqual(await run(), { error: "Interrupted", why: "busy" });
    assert.equal(world.started.length, 3);
  });

  it("a full window is terminal-full, Windows is platform, a flag that is off is tasks-off (WB41)", async (t) => {
    const full = await tasksWorld(t, { started: "full" });
    const listed = await full.op({ op: "tasks" });
    assert.deepEqual(await full.op({ op: "runTask", id: 1, listHash: listed.listHash }), { error: "NoSpace", why: "terminal-full" });
    const windows = await tasksWorld(t, { platform: "win32" });
    assert.deepEqual(await windows.op({ op: "runTask", id: 1, listHash: listed.listHash }), { error: "Unsupported", why: "platform" });
    const off = await tasksWorld(t, { enabled: false });
    assert.deepEqual(await off.op({ op: "tasks" }), { error: "Unsupported", why: "tasks-off" });
    assert.deepEqual([windows.boxes, off.boxes], [[], []]);
  });
});
