// The broker's ticket path (ADR 0109 WB9 WB12): a ticket names a cwd main resolved; a bad one
// spawns nothing and never falls back to home.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createPtyBroker, PTY_LIMITS } = require("../desktop-pty");
const { createPtyTickets } = require("../desktop-pty-tickets");

function world() {
  const hostMsgs = [];
  const view = { id: 7, isDestroyed: () => false, send() {}, postMessage() {} };
  const page = { id: 3, isDestroyed: () => false, send() {}, postMessage() {} };
  const tickets = createPtyTickets();
  const broker = createPtyBroker({
    senderAllowed: (event) => event.sender === view,
    mainContents: () => view,
    startHost: () => ({ post: (m) => hostMsgs.push(m) }),
    randomId: (() => { let n = 0; return () => `p${++n}`; })(),
    createChannel: () => ({ port1: "h", port2: "p" }),
    tickets,
  });
  // The tickets compare against the native realpath, which expands Windows 8.3 names (RUNNER~1).
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pty-broker-")));
  const creates = () => hostMsgs.filter((m) => m.op === "create");
  return { broker, view, page, tickets, root, creates, ev: (sender = view) => ({ sender }) };
}

describe("createPtyBroker with a ticket (ADR 0109 WB9 WB12)", () => {
  it("a valid ticket spawns in its cwd, once", async () => {
    const w = world();
    const ticket = w.tickets.mint({ windowId: 1, viewId: 7, cwdReal: w.root });
    assert.equal(await w.broker.create(w.ev(), 80, 24, ticket), "p1");
    assert.deepEqual(w.creates(), [{ op: "create", id: "p1", cols: 80, rows: 24, cwd: w.root }]);
    assert.deepEqual(await w.broker.create(w.ev(), 80, 24, ticket), { why: "ticket" }, "replay");
    assert.equal(w.creates().length, 1);
  });
  it("an unknown id, a ticket minted for another view and an expired one spawn zero ptys", async () => {
    const w = world();
    const other = w.tickets.mint({ windowId: 1, viewId: 99, cwdReal: w.root });
    assert.deepEqual(await w.broker.create(w.ev(), 80, 24, "f".repeat(32)), { why: "ticket" });
    assert.deepEqual(await w.broker.create(w.ev(), 80, 24, other), { why: "ticket" });
    assert.deepEqual(await w.broker.create(w.ev(), 80, 24, { id: "x" }), { why: "ticket" });
    assert.equal(w.creates().length, 0);
  });
  it("a page sender (TP3) gets nothing, and its attempt still burns the ticket", async () => {
    const w = world();
    const ticket = w.tickets.mint({ windowId: 1, viewId: 7, cwdReal: w.root });
    assert.equal(await w.broker.create(w.ev(w.page), 80, 24, ticket), null);
    assert.deepEqual(await w.broker.create(w.ev(), 80, 24, ticket), { why: "ticket" });
    assert.equal(w.creates().length, 0);
  });
  it("8 open plus a ticket gives terminal-full and the ticket no longer resolves", async () => {
    const w = world();
    for (let i = 0; i < PTY_LIMITS.maxPerWindow; i++) w.broker.create(w.ev(), 80, 24);
    const ticket = w.tickets.mint({ windowId: 1, viewId: 7, cwdReal: w.root });
    assert.deepEqual(await w.broker.create(w.ev(), 80, 24, ticket), { why: "terminal-full" });
    assert.equal(await w.tickets.take(ticket, 7), null);
    assert.equal(w.creates().length, PTY_LIMITS.maxPerWindow);
  });
  it("no ticket opens at home, as before: the host message carries no cwd", () => {
    const w = world();
    assert.equal(w.broker.create(w.ev(), 80, 24), "p1");
    assert.deepEqual(w.creates()[0], { op: "create", id: "p1", cols: 80, rows: 24 });
  });
});
