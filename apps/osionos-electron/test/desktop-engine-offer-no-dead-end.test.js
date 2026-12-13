// Ruling offer-no-dead-end ND1–ND7: no launch box leads to a window that refuses, and a database
// that failed is not offered again until engine-logins.txt changes.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { MOUNTS_MAX } = require("../desktop-databases");
const { loginsFile } = require("../desktop-engine-logins");
const { PASSWORD, POSTGRES, uuid, remote, engineOfferStubs, fakeLogins, run, attachedNames } = require("./engine-offer-stubs");

let root;
before(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "engine-offer-dead-end-")); });
after(() => fs.rmSync(root, { recursive: true, force: true }));
const { store } = engineOfferStubs(() => root);

const MYSQL = `mysql 127.0.0.1:3306 user me password ${PASSWORD} database crm,erp`;
const MONGO = `mongodb 127.0.0.1:27017 user me password ${PASSWORD} authSource admin database notes`;
const ports = (...list) => async (host, p) => host === "127.0.0.1" && list.includes(p);
const remotes = (count) => Array.from({ length: count }, (_, i) => remote(i + 1));
const leaks = (text) => [PASSWORD, encodeURIComponent(PASSWORD)].reduce((sum, form) => sum + text.split(form).length - 1, 0);

describe("the cap read right before each box (ND1)", () => {
  it("three short of the cap, A(2) then B(2): A's box attaches both, B gets no box", async () => {
    const s = store({ mounts: remotes(MOUNTS_MAX - 3) });
    const r = await run({ s, logins: fakeLogins(`${POSTGRES}\n${MYSQL}`), replies: ["attach", "attach"], connect: ports(5432, 3306) });
    assert.deepEqual(r.logins.map((q) => q.port), [5432]);
    assert.deepEqual(attachedNames(s).slice(-2), ["app", "shop"]);
    assert.equal(s.databases.records().length, MOUNTS_MAX - 1);
    assert.ok(r.log.includes(`[files] engine offer: port 3306 not offered: ${MOUNTS_MAX - 1} of ${MOUNTS_MAX} databases attached.`), r.log.join("\n"));
  });

  it("at the cap, an engine with no login gets no box either", async () => {
    const r = await run({ s: store({ mounts: remotes(MOUNTS_MAX) }), logins: fakeLogins("") });
    assert.deepEqual([r.asked.length, r.opened.length, r.log.length], [0, 0, 1]);
  });
});

describe("the attach window from an offer (ND2)", () => {
  it("is not opened once the cap is reached while the box was up", async () => {
    const s = store({ mounts: remotes(MOUNTS_MAX - 1) });
    let count = MOUNTS_MAX - 1;
    const databases = { ...s.databases, records: () => ({ length: count }), whileAsking: async (fn) => { const a = await fn(); count = MOUNTS_MAX; return a; } };
    const r = await run({ s, databases, logins: fakeLogins(""), replies: ["attach"] });
    assert.deepEqual([r.asked.length, r.opened.length], [1, 0]);
    assert.match(r.log.at(-1), /attach window for port 5432 not opened/);
  });
});

describe("a login attach with failures (ND3)", () => {
  it("1 of 3 failing: no window, the result names the shortcut, and the password appears 0 times", async () => {
    const s = store({ failing: (m) => m.dsn.endsWith("/crm") });
    const r = await run({ s, logins: fakeLogins(`${POSTGRES},crm`), replies: ["attach"] });
    assert.deepEqual(attachedNames(s), ["app", "shop"]);
    assert.deepEqual(r.opened, []);
    assert.equal(r.results[0].message, "Attached 2 of 3 databases on port 5432.");
    assert.ok(r.results[0].detail.includes("Attach a database (⌘⇧D / Ctrl+Shift+D)"), r.results[0].detail);
    assert.equal(leaks(JSON.stringify([r.results, r.log])), 0);
  });
});

describe("boxes after a login attach (ND5)", () => {
  it("room for 3 after one folder box, 3 login engines: 3 login boxes in one launch, all attached", async () => {
    const s = store();
    const r = await run({ s, room: 3, logins: fakeLogins(`${POSTGRES}\n${MYSQL}\n${MONGO}`), replies: ["attach", "attach", "attach"], connect: ports(5432, 3306, 27017) });
    assert.deepEqual(r.logins.map((q) => q.port), [5432, 3306, 27017]);
    assert.equal(r.results.length, 3);
    assert.deepEqual(s.databases.records().map((m) => m.label), ["app", "shop", "crm", "erp", "notes"]);
    assert.deepEqual(r.shown.map((x) => x.answer), ["attach", "attach", "attach"]);
  });

  it("a no-login engine answered \"attach\" first: the window opens and no further box", async () => {
    const r = await run({ s: store(), logins: fakeLogins(MYSQL), replies: ["attach"], connect: ports(5432, 3306) });
    assert.deepEqual([r.asked.length, r.logins.length], [1, 0]);
    assert.deepEqual(r.opened, [{ engine: "postgresql", host: "127.0.0.1", port: 5432 }]);
  });
});

describe("names validMount refuses (ND6)", () => {
  it("a line with one invalid name, its other database attached: 0 boxes, the skip logged by count", async () => {
    const app = { id: uuid(1), engine: "postgresql", label: "app", dsn: "postgres://me:x@localhost:5432/app" };
    const r = await run({ s: store({ mounts: [app] }), logins: fakeLogins(`postgres 127.0.0.1:5432 user me password p database app,${"x".repeat(81)}`) });
    assert.deepEqual([r.logins.length, r.asked.length], [0, 0]);
    assert.deepEqual(r.log, ["[files] engine offer: 1 databases on port 5432 cannot be attached."]);
  });
});

describe("failed names remembered per file version (ND7)", () => {
  it("a failed name is not offered again with the same file, and is once the file changes", async () => {
    const s = store({ failing: (m) => m.dsn.endsWith("/shop") });
    await run({ s, logins: fakeLogins(POSTGRES, null, "1:2:3:4"), replies: ["attach"] });
    const again = await run({ s, logins: fakeLogins(POSTGRES, null, "1:2:3:4") });
    assert.deepEqual([again.logins.length, again.asked.length], [0, 0]);
    const edited = await run({ s, logins: fakeLogins(POSTGRES, null, "1:2:3:5") });
    assert.deepEqual(edited.logins.map((q) => q.names), [["shop"]]);
    const stored = fs.readFileSync(s.declinedFile, "utf8");
    assert.deepEqual(JSON.parse(stored), ["engine-failed:postgresql:5432:shop@1:2:3:4"]);
    assert.equal(leaks(stored), 0);
  });

  it("every name failed: the next launch shows no box, not even the shipped one", async () => {
    const s = store({ failing: () => true });
    await run({ s, logins: fakeLogins(POSTGRES), replies: ["attach"] });
    const again = await run({ s, logins: fakeLogins(POSTGRES) });
    assert.deepEqual([again.logins.length, again.asked.length], [0, 0]);
  });

  it("with the real file: fail, 0 boxes, touch, a box again; the declined file is 0600 with no password", { skip: process.platform === "win32" && "never read on Windows (LE19)" }, async () => {
    const dir = fs.mkdtempSync(path.join(root, "docs-"));
    const file = path.join(dir, "engine-logins.txt");
    fs.writeFileSync(file, POSTGRES, { mode: 0o600 });
    const s = store({ failing: () => true });
    await run({ s, logins: loginsFile({ file }), replies: ["attach"] });
    assert.equal((await run({ s, logins: loginsFile({ file }) })).logins.length, 0);
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(file, later, later);
    assert.deepEqual((await run({ s, logins: loginsFile({ file }) })).logins.map((q) => q.names), [["app", "shop"]]);
    assert.equal(fs.statSync(s.declinedFile).mode & 0o777, 0o600);
    assert.equal(leaks(fs.readFileSync(s.declinedFile, "utf8")), 0);
  });
});
