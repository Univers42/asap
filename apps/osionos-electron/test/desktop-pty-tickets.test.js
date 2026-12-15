const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createPtyTickets, TICKET_LIFETIME_MS } = require("../desktop-pty-tickets");

const tree = () => {
  // The tickets compare against the native realpath, which expands Windows 8.3 names (RUNNER~1).
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pty-ticket-")));
  fs.mkdirSync(path.join(root, "a", "b"), { recursive: true });
  fs.writeFileSync(path.join(root, "a", "f.md"), "x");
  return root;
};

describe("pty tickets (ADR 0109 WB9 WB10)", () => {
  it("a ticket opaque to the view: 128 random bits as hex, and it resolves once for its own view", async () => {
    const root = tree();
    const tickets = createPtyTickets();
    const id = tickets.mint({ windowId: 1, viewId: 7, cwdReal: path.join(root, "a") });
    assert.match(id, /^[0-9a-f]{32}$/);
    assert.deepEqual(await tickets.take(id, 7), { cwd: path.join(root, "a") });
    assert.equal(await tickets.take(id, 7), null, "replay");
  });
  it("a foreign view's lookup deletes the ticket: the right view cannot use it after", async () => {
    const root = tree();
    const tickets = createPtyTickets();
    const id = tickets.mint({ windowId: 1, viewId: 7, cwdReal: root });
    assert.equal(await tickets.take(id, 8), null);
    assert.equal(await tickets.take(id, 7), null);
  });
  it("an expired ticket and an unknown id resolve to nothing", async () => {
    const root = tree();
    let now = 1000;
    const tickets = createPtyTickets({ now: () => now });
    const id = tickets.mint({ windowId: 1, viewId: 7, cwdReal: root });
    now += TICKET_LIFETIME_MS + 1;
    assert.equal(await tickets.take(id, 7), null);
    assert.equal(await tickets.take("0".repeat(32), 7), null);
    assert.equal(await tickets.take(42, 7), null);
  });
  it("a middle directory swapped for a symlink between mint and take resolves to nothing", async () => {
    const root = tree();
    const outside = tree();
    const tickets = createPtyTickets();
    const id = tickets.mint({ windowId: 1, viewId: 7, cwdReal: path.join(root, "a", "b") });
    fs.renameSync(path.join(root, "a"), path.join(root, "a-moved"));
    fs.mkdirSync(path.join(outside, "b"), { recursive: true });
    fs.symlinkSync(outside, path.join(root, "a"));
    assert.equal(await tickets.take(id, 7), null);
  });
  it("a cwd that became a file or vanished resolves to nothing", async () => {
    const root = tree();
    const tickets = createPtyTickets();
    const gone = tickets.mint({ windowId: 1, viewId: 7, cwdReal: path.join(root, "a", "b") });
    fs.rmSync(path.join(root, "a", "b"), { recursive: true });
    assert.equal(await tickets.take(gone, 7), null);
    const file = tickets.mint({ windowId: 1, viewId: 7, cwdReal: path.join(root, "a", "f.md") });
    assert.equal(await tickets.take(file, 7), null);
  });
  it("minting sweeps the expired ones, so the map does not grow with abandoned tickets", () => {
    let now = 0;
    const tickets = createPtyTickets({ now: () => now });
    for (let i = 0; i < 50; i++) tickets.mint({ windowId: 1, viewId: 7, cwdReal: "/" });
    now += TICKET_LIFETIME_MS + 1;
    tickets.mint({ windowId: 1, viewId: 7, cwdReal: "/" });
    assert.equal(tickets.size(), 1);
  });
});
