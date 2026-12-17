// Ruling local-engine-offer LE15–LE29: the launch offer that attaches with engine-logins.txt.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { MOUNTS_MAX } = require("../desktop-databases");
const { folderDialogs } = require("../desktop-folder-dialogs");
const { REASONS, loginsFile } = require("../desktop-engine-logins");
const { PASSWORD, POSTGRES, uuid, remote, only, engineOfferStubs, fakeLogins, run, attachedNames } = require("./engine-offer-stubs");

let root;
before(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "engine-login-offer-")); });
after(() => fs.rmSync(root, { recursive: true, force: true }));
const { store } = engineOfferStubs(() => root);

describe("the login box (LE22, LE23)", () => {
  it("lists what it will attach, with the user and the file, and \"Attach\" attaches exactly that", async () => {
    const s = store();
    const r = await run({ s, logins: fakeLogins(POSTGRES), replies: ["attach"] });
    assert.deepEqual(r.asked, []);
    assert.deepEqual(r.logins, [{ name: "PostgreSQL", port: 5432, file: "/Docs/ASAP Databases/engine-logins.txt", user: "me", names: ["app", "shop"], skipped: [], inKeychain: true }]);
    assert.deepEqual(attachedNames(s), ["app", "shop"]);
    assert.deepEqual(r.results, [{ message: "Attached 2 of 2 databases on port 5432.", detail: "" }]);
    assert.deepEqual(r.opened, []);
  });

  it("\"Not now\" attaches nothing, and the file is read once, only after a probe found an engine (LE16)", async () => {
    const s = store();
    const logins = fakeLogins(POSTGRES);
    const r = await run({ s, logins, replies: ["later"], connect: async (h, p) => p === 5432 || p === 3306 });
    assert.equal(logins.reads, 1);
    assert.equal(s.databases.records().length, 0);
    assert.deepEqual(r.results, []);
    const none = fakeLogins(POSTGRES);
    await run({ s, logins: none, connect: async () => false });
    assert.equal(none.reads, 0);
  });

  it("uses the mariadb line for the MySQL probe, with that engine", async () => {
    const s = store();
    const r = await run({ s, logins: fakeLogins("mariadb localhost:3306 user me password p database shop"), replies: ["attach"], connect: only(3306) });
    assert.equal(r.logins[0].name, "MariaDB");
    assert.equal(s.databases.records()[0].engine, "mariadb");
  });

  it("with no usable line shows the shipped box, with the reason a refused file went unused", async () => {
    const plain = await run({ s: store(), logins: fakeLogins("mysql 127.0.0.1:3306 user u password p database d") });
    assert.deepEqual([plain.logins.length, plain.asked.length, plain.asked[0].note], [0, 1, undefined]);
    const refused = await run({ s: store(), logins: fakeLogins(null, REASONS.mode) });
    assert.equal(refused.asked[0].note, REASONS.mode);
  });

  it("names a database it cannot attach as skipped, and with none left shows the shipped box (LE21)", async () => {
    const long = "x".repeat(81);
    const some = await run({ s: store(), logins: fakeLogins(`postgres 127.0.0.1:5432 user me password p database ok,${long}`) });
    assert.deepEqual([some.logins[0].names, some.logins[0].skipped], [["ok"], [long]]);
    const none = await run({ s: store(), logins: fakeLogins(`postgres 127.0.0.1:5432 user me password p database ${long}`) });
    assert.deepEqual([none.logins.length, none.asked.length], [0, 1]);
  });
});

describe("what is already attached", () => {
  const app = { id: uuid(1), engine: "postgresql", label: "app", dsn: "postgres://me:x@localhost:5432/app" };

  it("offers a port with an attached database while the line names another, and only that one", async () => {
    const s = store({ mounts: [app] });
    const r = await run({ s, logins: fakeLogins(POSTGRES) });
    assert.deepEqual(r.logins[0].names, ["shop"]);
  });

  it("leaves the port alone once every database of the line is attached, or with no line", async () => {
    const s = store({ mounts: [app] });
    const full = await run({ s, logins: fakeLogins(`postgres 127.0.0.1:5432 user me password p database app`) });
    assert.deepEqual([full.logins.length, full.asked.length], [0, 0]);
    const noLine = await run({ s, logins: fakeLogins("") });
    assert.deepEqual([noLine.logins.length, noLine.asked.length], [0, 0]);
  });
});

describe("the cap (LE24, ND1)", () => {
  it("two short of the cap and a line of 3: no box at all, one log line with port and count, nothing attached", async () => {
    const s = store({ mounts: Array.from({ length: MOUNTS_MAX - 2 }, (_, i) => remote(i + 1)) });
    const r = await run({ s, logins: fakeLogins(`${POSTGRES},crm`), replies: ["attach"] });
    assert.deepEqual([r.logins.length, r.asked.length, r.opened.length], [0, 0, 0]);
    assert.deepEqual(r.log, [`[files] engine offer: port 5432 not offered: ${MOUNTS_MAX - 2} of ${MOUNTS_MAX} databases attached.`]);
    assert.equal(s.databases.records().length, MOUNTS_MAX - 2);
  });

  it(`attach itself refuses the ${MOUNTS_MAX + 1}st with a 422`, async () => {
    const s = store({ mounts: Array.from({ length: MOUNTS_MAX }, (_, i) => remote(i + 1)) });
    await assert.rejects(s.databases.attach({ engine: "postgresql", label: "x", host: "127.0.0.1", port: 5432, user: "u", password: "p", database: "x" }), { status: 422 });
  });
});

describe("attaching (LE25–LE27, ND3)", () => {
  it("one at a time, then one result box naming the shortcut; a failure opens no window and leaks no password", async () => {
    const s = store({ failing: (m) => m.dsn.endsWith("/shop") });
    const r = await run({ s, logins: fakeLogins(POSTGRES), replies: ["attach"] });
    assert.deepEqual(s.router.order.map((d) => d.slice(d.lastIndexOf("/") + 1)), ["app", "shop"]);
    assert.deepEqual(attachedNames(s), ["app"]);
    assert.equal(r.results.length, 1);
    assert.equal(r.results[0].message, "Attached 1 of 2 databases on port 5432.");
    assert.match(r.results[0].detail, /^shop: ASAP could not open this database: could not connect to postgres:\/\/•••@127\.0\.0\.1:5432\/shop/);
    assert.ok(r.results[0].detail.endsWith("\n\nAttach a database (⌘⇧D / Ctrl+Shift+D)"), r.results[0].detail);
    assert.deepEqual(r.opened, []);
    const everything = JSON.stringify([r.results, r.log, r.logins, r.shown]);
    for (const form of [PASSWORD, encodeURIComponent(PASSWORD)]) assert.equal(everything.includes(form), false);
  });

  it("an existing label gets the engine's name added", async () => {
    const s = store({ mounts: [{ id: uuid(1), engine: "sqlite", label: "shop", dsn: path.join(root, "shop.db") }] });
    await run({ s, logins: fakeLogins(POSTGRES), replies: ["attach"] });
    assert.deepEqual(s.databases.records().map((m) => m.label), ["shop", "app", "shop (PostgreSQL)"]);
  });

  it("holds the one-box flag across the box, the attaches and the result (LE26)", async () => {
    let release;
    const s = store({ gate: new Promise((resolve) => { release = resolve; }) });
    const pending = run({ s, logins: fakeLogins(POSTGRES), replies: ["attach"] });
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    await assert.rejects(s.databases.attachFolder(), { status: 409 });
    release();
    assert.equal((await pending).results.length, 1);
    assert.equal(await s.databases.whileAsking(async () => "free"), "free");
  });
});

describe("the boxes' words", () => {
  const capture = () => {
    const seen = [];
    const dialog = { async showMessageBox(win, o) { seen.push(o); return { response: 1 }; } };
    return { seen, boxes: folderDialogs({ dialog, window: () => ({ isDestroyed: () => false, isFocused: () => true }) }) };
  };

  it("the login box names the file, user, databases and where the password goes; Enter is \"Not now\"", async () => {
    const { seen, boxes } = capture();
    const names = Array.from({ length: 13 }, (_, i) => `d${i}`);
    assert.equal(await boxes.offerLogin({ name: "PostgreSQL", port: 5432, file: "/f/engine-logins.txt", user: "me", names, skipped: ["bad"], inKeychain: false }), "later");
    const [o] = seen;
    assert.deepEqual([o.title, o.buttons, o.defaultId, o.cancelId], ["Database engine found", ["Attach", "Not now", "Don't ask again"], 1, 1]);
    assert.equal(o.message, "A program is answering on port 5432, the usual port of PostgreSQL. Attach 13 databases with the login in engine-logins.txt?");
    for (const part of ["/f/engine-logins.txt", "User: me", "d11\n… and 1 more", "bad", "a file only your account can read", "If you did not install PostgreSQL, choose Not now"]) assert.ok(o.detail.includes(part), part);
    await boxes.offerLogin({ name: "MySQL", port: 3306, file: "f", user: "u", names: ["a"], skipped: [], inKeychain: true });
    assert.match(seen[1].detail, /in the system keychain/);
  });

  it("the shipped box carries the refusal reason as its last paragraph", async () => {
    const { seen, boxes } = capture();
    await boxes.offerEngine({ name: "PostgreSQL", port: 5432, note: REASONS.mode });
    assert.ok(seen[0].detail.endsWith(`\n\n${REASONS.mode}`));
  });
});

describe("the module's reach (LE16)", () => {
  const appDir = path.join(__dirname, "..");

  it("only the engine offer imports it, it never writes, and the preload exposes no invoke for it", () => {
    const invokes = fs.readFileSync(path.join(appDir, "preload.js"), "utf8").match(/ipcRenderer\.invoke\([^,)]*/g);
    assert.deepEqual(invokes.sort(), ['ipcRenderer.invoke("apps:health-list"', 'ipcRenderer.invoke("apps:open"', 'ipcRenderer.invoke("apps:read-shortcut"', 'ipcRenderer.invoke("browser:open"', 'ipcRenderer.invoke("browser:open-link"', 'ipcRenderer.invoke("browser:preview"', 'ipcRenderer.invoke("browser:preview-refresh"', 'ipcRenderer.invoke("browser:search"', 'ipcRenderer.invoke("history:clear"', 'ipcRenderer.invoke("history:forget"', 'ipcRenderer.invoke("history:snapshot"', 'ipcRenderer.invoke("history:user"', 'ipcRenderer.invoke("programs:available"', 'ipcRenderer.invoke("programs:chooseOptIn"', 'ipcRenderer.invoke("programs:close"', 'ipcRenderer.invoke("programs:open"', 'ipcRenderer.invoke("pty:create"', 'ipcRenderer.invoke("suggest:query"', 'ipcRenderer.invoke("systemApps:add-folder"', 'ipcRenderer.invoke("systemApps:add-program"', 'ipcRenderer.invoke("systemApps:chooseOpensAs"', 'ipcRenderer.invoke("systemApps:hide"', 'ipcRenderer.invoke("systemApps:icon"', 'ipcRenderer.invoke("systemApps:launch"', 'ipcRenderer.invoke("systemApps:list"', 'ipcRenderer.invoke("systemApps:remove"', 'ipcRenderer.invoke("systemApps:storageOf"', 'ipcRenderer.invoke("update:check"', 'ipcRenderer.invoke("update:install"', 'ipcRenderer.invoke("win:glass-get"', 'ipcRenderer.invoke("win:glass-set"', 'ipcRenderer.invoke("win:is-fullscreen"', 'ipcRenderer.invoke("win:is-maximized"']);
    const importers = fs.readdirSync(appDir).filter((f) => f.endsWith(".js") && fs.readFileSync(path.join(appDir, f), "utf8").includes("desktop-engine-logins"));
    assert.deepEqual(importers, ["desktop-engine-offer.js"]);
    assert.doesNotMatch(fs.readFileSync(path.join(appDir, "desktop-engine-logins.js"), "utf8"), /writeFile|appendFile|createWriteStream|O_WRONLY|O_RDWR|"w"/);
  });

  it("reads a real file from the databases folder end to end", { skip: process.platform === "win32" && "never read on Windows (LE19)" }, async () => {
    const dir = fs.mkdtempSync(path.join(root, "docs-"));
    const file = path.join(dir, "engine-logins.txt");
    fs.writeFileSync(file, POSTGRES, { mode: 0o600 });
    const s = store();
    const r = await run({ s, logins: loginsFile({ file }) });
    assert.deepEqual(r.logins[0].names, ["app", "shop"]);
    fs.chmodSync(file, 0o644);
    assert.equal((await run({ s, logins: loginsFile({ file }) })).asked[0].note, REASONS.mode);
  });
});
