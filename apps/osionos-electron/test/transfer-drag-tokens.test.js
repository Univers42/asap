"use strict";
// The drag tokens a cross-frame drop redeems (machines-writes Amendment 3, MW69/MW70/MW74/MW76): main
// keeps what was dragged, the page only ever carries a 128-bit nonce, and a nonce counts once.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const load = () => import(path.join(__dirname, "..", "native", "transferDragTokens.mjs"));
const NONCE = "0123456789abcdef0123456789abcdef";
const nonceOf = (n) => n.toString(16).padStart(32, "0");
const record = (over = {}) => ({ session: "s1", root: "r1", rel: "a.md", identity: Promise.resolve("1:2:file"), ...over });

async function store(over = {}) {
  const { createDragTokens } = await load();
  const clock = { wall: 1_000_000, mono: 0 };
  const tokens = createDragTokens({ now: () => clock.wall, monotonic: () => clock.mono, lateMs: 30, ...over });
  return { tokens, clock };
}

describe("MW69 a drag token", () => {
  it("is redeemed once for what was dragged", async () => {
    const { tokens } = await store();
    assert.equal(tokens.begin(NONCE, record()), true);
    const held = await tokens.redeem(NONCE);
    assert.equal(held.rel, "a.md");
    assert.equal(held.root, "r1");
    assert.equal(await tokens.redeem(NONCE), null, "MW76: a replayed token is refused");
  });

  it("refuses a nonce that is not 128 bits of hex", async () => {
    const { tokens } = await store();
    for (const bad of ["", "abc", NONCE.toUpperCase(), `${NONCE}0`, 42, null]) assert.equal(tokens.begin(bad, record()), false);
  });

  it("refuses a duplicate nonce, live or spent", async () => {
    const { tokens } = await store();
    assert.equal(tokens.begin(NONCE, record()), true);
    assert.equal(tokens.begin(NONCE, record({ rel: "b.md" })), false);
    assert.equal((await tokens.redeem(NONCE)).rel, "a.md");
    assert.equal(tokens.begin(NONCE, record()), false, "a spent nonce never comes back");
  });

  it("dies after 30 s on the wall clock alone", async () => {
    const { tokens, clock } = await store();
    tokens.begin(NONCE, record());
    clock.wall += 30_001;
    assert.equal(await tokens.redeem(NONCE), null);
  });

  it("dies after 30 s on the monotonic clock alone", async () => {
    const { tokens, clock } = await store();
    tokens.begin(NONCE, record());
    clock.mono += 30_001;
    assert.equal(await tokens.redeem(NONCE), null);
  });

  it("dies when the wall clock is set back", async () => {
    const { tokens, clock } = await store();
    tokens.begin(NONCE, record());
    clock.wall -= 1;
    assert.equal(await tokens.redeem(NONCE), null);
  });

  it("holds at most 8 live at once", async () => {
    const { tokens, clock } = await store();
    for (let n = 1; n <= 8; n += 1) assert.equal(tokens.begin(nonceOf(n), record()), true);
    assert.equal(tokens.begin(nonceOf(9), record()), false);
    clock.mono += 30_001;
    assert.equal(tokens.begin(nonceOf(10), record()), true, "expired tokens free their place");
  });

  it("dies with its session and with its root", async () => {
    const { tokens } = await store();
    tokens.begin(nonceOf(1), record({ session: "s1" }));
    tokens.begin(nonceOf(2), record({ session: "s2", root: "r2" }));
    tokens.dropSession("s1");
    tokens.dropRoot("r2");
    assert.equal(await tokens.redeem(nonceOf(1)), null);
    assert.equal(await tokens.redeem(nonceOf(2)), null);
  });
});

describe("MW70/MW74 redeeming", () => {
  it("waits for a dragBegin that arrives late", async () => {
    const { tokens } = await store({ lateMs: 500 });
    const pending = tokens.redeem(NONCE);
    setTimeout(() => tokens.begin(NONCE, record()), 20);
    assert.equal((await pending).rel, "a.md");
  });

  it("refuses an unknown token after the wait", async () => {
    const { tokens } = await store({ lateMs: 20 });
    const started = Date.now();
    assert.equal(await tokens.redeem(NONCE), null);
    assert.ok(Date.now() - started >= 15);
  });

  it("refuses a revoked token at once, and a revoke after the drop changes nothing", async () => {
    const { tokens } = await store();
    tokens.begin(nonceOf(1), record());
    tokens.revoke(nonceOf(1), "s1");
    assert.equal(await tokens.redeem(nonceOf(1)), null, "a cancel then a drop is refused");
    tokens.begin(nonceOf(2), record());
    const held = await tokens.redeem(nonceOf(2));
    tokens.revoke(nonceOf(2), "s1");
    assert.equal(held.rel, "a.md", "a drop then a late revoke still transferred once");
  });

  it("keeps a drag dead when its revoke overtakes its dragBegin", async () => {
    const { tokens } = await store();
    tokens.revoke(NONCE, "s1");
    assert.equal(tokens.begin(NONCE, record()), false);
    assert.equal(await tokens.redeem(NONCE), null);
  });

  it("ignores a revoke from another session", async () => {
    const { tokens } = await store();
    tokens.begin(NONCE, record({ session: "s1" }));
    tokens.revoke(NONCE, "s2");
    assert.equal((await tokens.redeem(NONCE)).rel, "a.md");
  });

  it("refuses a malformed nonce without waiting", async () => {
    const { tokens } = await store({ lateMs: 5_000 });
    assert.equal(await tokens.redeem("nope"), null);
  });
});
