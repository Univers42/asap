// Run Task's terminal half (ADR 0109, WB40 WB42 WB43): the line main confirmed rides the one-use
// ticket to the pty host, which types it once, after the shell's first output or 2 s.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createPtyTickets } = require("../desktop-pty-tickets");
const { createPtyBroker, bindPtyPort, createPtySessions, PTY_LIMITS, TASK_INPUT_WAIT_MS } = require("../desktop-pty");
const { hostActionsFor } = require("../desktop-host-actions");

const LINE = " npm run -- 'build'\n";
const tmpRoot = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "task-term-")));

function fakePty() {
  const writes = [];
  return { writes, write(d) { writes.push(d); }, resize() {}, pause() {}, resume() {}, kill() {}, onData(cb) { this.emit = cb; }, onExit(cb) { this.exit = cb; } };
}
const fakePort = () => ({ on() {}, start() {}, postMessage() {}, close() {} });
function fakeTimers() {
  const pending = [];
  return {
    pending,
    setTimer: (fn, ms) => { const t = { fn, ms, live: true }; pending.push(t); return t; },
    clearTimer: (t) => { if (t) t.live = false; },
    fire: () => { for (const t of pending) if (t.live) { t.live = false; t.fn(); } },
  };
}

describe("a ticket carries the confirmed line (WB40)", () => {
  it("take answers the input with the cwd, and a ticket minted without one has none", async () => {
    const root = tmpRoot();
    const tickets = createPtyTickets();
    const withLine = tickets.mint({ windowId: 1, viewId: 7, cwdReal: root, input: LINE });
    assert.deepEqual(await tickets.take(withLine, 7), { cwd: root, input: LINE });
    const plain = tickets.mint({ windowId: 1, viewId: 7, cwdReal: root });
    assert.deepEqual(await tickets.take(plain, 7), { cwd: root });
  });
});

describe("the broker passes the line to the host and says when a window is full (WB40 WB43)", () => {
  const world = () => {
    const hostMsgs = [];
    const view = { id: 7, isDestroyed: () => false, send() {}, postMessage() {} };
    const tickets = createPtyTickets();
    const broker = createPtyBroker({
      senderAllowed: (event) => event.sender === view, mainContents: () => view,
      startHost: () => ({ post: (m) => hostMsgs.push(m) }),
      randomId: (() => { let n = 0; return () => `p${++n}`; })(),
      createChannel: () => ({ port1: "h", port2: "p" }), tickets,
    });
    return { broker, view, tickets, root: tmpRoot(), creates: () => hostMsgs.filter((m) => m.op === "create") };
  };
  it("the host create message holds the ticket's input bytes unchanged", async () => {
    const w = world();
    const ticket = w.tickets.mint({ windowId: 1, viewId: 7, cwdReal: w.root, input: LINE });
    assert.equal(await w.broker.create({ sender: w.view }, 80, 24, ticket), "p1");
    assert.deepEqual(w.creates(), [{ op: "create", id: "p1", cols: 80, rows: 24, cwd: w.root, input: LINE }]);
  });
  it("hasRoom is false once the view owns maxPerWindow shells", () => {
    const w = world();
    assert.equal(w.broker.hasRoom(w.view), true);
    for (let i = 0; i < PTY_LIMITS.maxPerWindow; i++) w.broker.create({ sender: w.view }, 80, 24);
    assert.equal(w.broker.hasRoom(w.view), false);
    assert.equal(w.broker.hasRoom(null), true, "no view yet: the open itself makes one");
  });
});

describe("the pty host types the line once (WB42)", () => {
  it("after the first output, exactly once, and the timer is cleared", () => {
    const pty = fakePty();
    const timers = fakeTimers();
    bindPtyPort({ pty, port: fakePort(), report() {}, input: LINE, ...timers });
    assert.deepEqual(timers.pending.map((t) => t.ms), [TASK_INPUT_WAIT_MS]);
    assert.equal(TASK_INPUT_WAIT_MS, 2000);
    assert.deepEqual(pty.writes, []);
    pty.emit("$ ");
    pty.emit("more");
    timers.fire();
    assert.deepEqual(pty.writes, [LINE]);
  });
  it("after 2 s when the shell prints nothing, and never again on later output", () => {
    const pty = fakePty();
    const timers = fakeTimers();
    bindPtyPort({ pty, port: fakePort(), report() {}, input: LINE, ...timers });
    timers.fire();
    pty.emit("$ ");
    assert.deepEqual(pty.writes, [LINE]);
  });
  it("nothing typed and no timer without an input, or after the pty is killed", () => {
    const quiet = fakeTimers();
    const pty = fakePty();
    bindPtyPort({ pty, port: fakePort(), report() {}, ...quiet });
    pty.emit("$ ");
    assert.deepEqual([pty.writes, quiet.pending], [[], []]);
    const killed = fakeTimers();
    const pty2 = fakePty();
    bindPtyPort({ pty: pty2, port: fakePort(), report() {}, input: LINE, ...killed }).kill();
    killed.fire();
    assert.deepEqual(pty2.writes, []);
  });
  it("sessions forward a string input under 4 KiB and drop anything else", () => {
    const spawned = [];
    const spawn = () => { const p = fakePty(); spawned.push(p); return p; };
    const sessions = createPtySessions({ spawn, post() {}, env: {}, home: "/h", shell: "/bin/sh", args: [] });
    for (const [id, input] of [["a", LINE], ["b", 7], ["c", "x".repeat(4097)]]) sessions.handle({ op: "create", id, cols: 80, rows: 24, input }, [fakePort()]);
    for (const p of spawned) p.emit("$ ");
    assert.deepEqual(spawned.map((p) => p.writes), [[LINE], [], []]);
  });
});

describe("hostActions.startTask opens a new terminal tab in the root (WB40 WB43)", () => {
  const world = ({ room = true, opens = true, view = true } = {}) => {
    const minted = [];
    const order = [];
    const terminalView = view ? {
      contents: () => ({ id: 8 }),
      open: (mint) => { order.push("open"); mint(8); return opens; },
      focusBack: async () => { order.push("focusBack"); },
    } : null;
    const host = hostActionsFor({
      terminalView, windowId: () => 3, hasRoom: () => room,
      tickets: { mint: (entry) => { minted.push(entry); return "t1"; } },
    });
    return { host, minted, order };
  };
  it("mints a ticket with the dir and the exact line, and answers opened", async () => {
    const w = world();
    assert.equal(await w.host.startTask("/srv/proj", LINE), "opened");
    assert.deepEqual(w.minted, [{ windowId: 3, viewId: 8, cwdReal: "/srv/proj", input: LINE }]);
  });
  it("answers full before minting when the view has no room, refused otherwise", async () => {
    const full = world({ room: false });
    assert.equal(await full.host.startTask("/srv/proj", LINE), "full");
    assert.deepEqual(full.minted, []);
    assert.equal(await world({ opens: false }).host.startTask("/srv/proj", LINE), "refused");
    assert.equal(await world({ view: false }).host.startTask("/srv/proj", LINE), "refused");
  });
  it("waits for the window's focus before opening only after the Run box (#249)", async () => {
    const boxed = world();
    assert.equal(await boxed.host.startTask("/srv/proj", LINE, true), "opened");
    assert.deepEqual(boxed.order, ["focusBack", "open"]);
    const remembered = world();
    assert.equal(await remembered.host.startTask("/srv/proj", LINE), "opened");
    assert.deepEqual(remembered.order, ["open"]);
  });
});
