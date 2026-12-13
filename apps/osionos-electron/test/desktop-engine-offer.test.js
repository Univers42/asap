// Ruling local-engine-offer LE1–LE14: the launch offer of engines answering on this computer.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { createDatabases } = require("../desktop-databases");
const { folderDialogs } = require("../desktop-folder-dialogs");
const { loopbackPortOf, saveMounts } = require("../desktop-mounts");
const { PROBES, answers, findEngines, offerEngines } = require("../desktop-engine-offer");

let root;
let n = 0;
before(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "engine-offer-")); });
after(() => fs.rmSync(root, { recursive: true, force: true }));

const mount = (id, engine, dsn) => ({ id: `00000000-0000-4000-8000-00000000000${id}`, engine, label: `db${id}`, dsn });
function store(mounts = [], reserved = []) {
  const file = path.join(root, `mounts-${++n}.json`);
  if (mounts.length) saveMounts(file, mounts, null);
  const databases = createDatabases({ file, safeStorage: null, router: () => null, reservedPorts: () => reserved });
  return { databases, declinedFile: path.join(root, `declined-${n}.json`) };
}
const all = async () => true;
const run = ({ s, replies = [], room = 4, connect = all }) => {
  const asked = [];
  const opened = [];
  const ask = async (q) => { asked.push(q); return replies[asked.length - 1] ?? "later"; };
  return offerEngines({ room, declinedFile: s.declinedFile, databases: s.databases, ask, openAttach: (fill) => opened.push(fill), connect, log: () => {} })
    .then((shown) => ({ shown, asked, opened }));
};

describe("the probe", () => {
  it("is the fixed table of the four engines' usual ports (LE1)", () => {
    assert.deepEqual(PROBES.map((p) => [p.engine, p.port]), [["postgresql", 5432], ["mysql", 3306], ["mongodb", 27017], ["mssql", 1433]]);
  });

  it("answers true for a listening port without writing a byte, false for a closed one (LE2)", async () => {
    let received = 0;
    const server = net.createServer((socket) => socket.on("data", (chunk) => { received += chunk.length; }));
    await new Promise((resolve) => { server.listen(0, "127.0.0.1", resolve); });
    const { port } = server.address();
    assert.equal(await answers("127.0.0.1", port), true);
    await new Promise((resolve) => { server.close(resolve); });
    assert.equal(received, 0);
    assert.equal(await answers("127.0.0.1", port), false);
  });

  it("tries ::1 only when 127.0.0.1 refuses, and reports the address that answered (e)", async () => {
    const tried = [];
    const connect = async (host, port) => { tried.push(`${host}:${port}`); return host === "::1" && port === 5432; };
    const found = await findEngines({ taken: [], declined: [], connect });
    assert.deepEqual(found.map((f) => [f.engine, f.host]), [["postgresql", "::1"]]);
    assert.deepEqual(tried.filter((t) => t.endsWith(":5432")), ["127.0.0.1:5432", "::1:5432"]);
  });

  it("a probe that throws is logged by port only and hides nothing else (LE14)", async () => {
    const lines = [];
    const connect = async (host, port) => { if (port === 5432) throw new Error("secret detail"); return port === 3306; };
    const found = await findEngines({ taken: [], declined: [], connect, log: (line) => lines.push(line) });
    assert.deepEqual(found.map((f) => f.engine), ["mysql"]);
    assert.deepEqual(lines, ["[files] engine offer: port 5432 could not be checked."]);
  });
});

describe("what is already attached", () => {
  it("reads the loopback port of a DSN under every spelling, and none for a file or another computer (LE3)", () => {
    assert.equal(loopbackPortOf("postgres://u:p%40x@127.0.0.1:5432/app"), 5432);
    assert.equal(loopbackPortOf("mysql://root@localhost:3306/app"), 3306);
    assert.equal(loopbackPortOf("mongodb://[::1]:27017/app?authSource=admin"), 27017);
    assert.equal(loopbackPortOf("mssql://sa:p@ss@127.0.0.1:1433/master"), 1433);
    assert.equal(loopbackPortOf("postgres://u:p@db.example.com:5432/app"), null);
    assert.equal(loopbackPortOf("/home/me/data.db"), null);
  });

  it("offers no engine whose port a mount or ASAP itself holds", async () => {
    const s = store([
      mount(1, "postgresql", "postgres://u:p@127.0.0.1:5432/a"),
      mount(2, "mysql", "mysql://u:p@localhost:3306/a"),
      mount(3, "mongodb", "mongodb://[::1]:27017/a"),
    ], [1433]);
    const { asked } = await run({ s });
    assert.deepEqual(asked, []);
  });
});

describe("offerEngines", () => {
  it("\"Attach\" opens the form with engine, host and port only, and shows no further box", async () => {
    const { shown, asked, opened } = await run({ s: store(), replies: ["attach"] });
    assert.deepEqual(opened, [{ engine: "postgresql", host: "127.0.0.1", port: 5432 }]);
    assert.equal(asked.length, 1);
    assert.deepEqual(shown, [{ engine: "postgresql", port: 5432, answer: "attach" }]);
  });

  it("\"Don't ask again\" is kept per engine and port; \"Not now\" is asked again (LE4)", async () => {
    const s = store();
    await run({ s, replies: ["never", "later"] });
    assert.deepEqual(JSON.parse(fs.readFileSync(s.declinedFile, "utf8")), ["engine-offer:postgresql:5432"]);
    assert.equal(fs.statSync(s.declinedFile).mode & 0o777, process.platform === "win32" ? fs.statSync(s.declinedFile).mode & 0o777 : 0o600);
    const { asked } = await run({ s });
    assert.deepEqual(asked.map((q) => q.port), [3306, 27017, 1433]);
  });

  it("shares the launch's boxes with the folder offers: 3 folder boxes leave room for 1 engine (LE10)", async () => {
    const { asked } = await run({ s: store(), room: 1 });
    assert.equal(asked.length, 1);
    assert.deepEqual((await run({ s: store(), room: 0 })).asked, []);
  });

  it("holds the one-box flag while its box is open (409 for a folder attach), and releases it after", async () => {
    const s = store();
    let release;
    const ask = () => new Promise((resolve) => { release = resolve; });
    const pending = offerEngines({ room: 1, declinedFile: s.declinedFile, databases: s.databases, ask, openAttach: () => {}, connect: all, log: () => {} });
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    await assert.rejects(s.databases.attachFolder(), { status: 409 });
    release("later");
    await pending;
    assert.equal(await s.databases.whileAsking(async () => "free"), "free");
  });
});

describe("the box", () => {
  it("claims an answering port, not the engine, and Enter and Escape both mean \"Not now\" (LE5)", async () => {
    let options;
    const dialog = { async showMessageBox(win, o) { options = o; return { response: 1 }; } };
    const win = { isDestroyed: () => false, isFocused: () => true };
    assert.equal(await folderDialogs({ dialog, window: () => win }).offerEngine({ name: "PostgreSQL", port: 5432 }), "later");
    assert.match(options.message, /^A program is answering on port 5432 of this computer, the usual port of PostgreSQL\./);
    assert.deepEqual([options.buttons, options.defaultId, options.cancelId], [["Attach", "Not now", "Don't ask again"], 1, 1]);
  });

  it("waits for the window's focus (LE13)", async () => {
    let focused = false;
    let onFocus;
    let shown = 0;
    const dialog = { async showMessageBox() { shown += 1; return { response: 0 }; } };
    const win = { isDestroyed: () => false, isFocused: () => focused, once: (name, fn) => { onFocus = fn; } };
    const pending = folderDialogs({ dialog, window: () => win }).offerEngine({ name: "MongoDB", port: 27017 });
    await new Promise((resolve) => { setTimeout(resolve, 10); });
    assert.equal(shown, 0);
    focused = true;
    onFocus();
    assert.equal(await pending, "attach");
  });
});

describe("the attach window", () => {
  // Electron is not loadable under node:test; this stands in for the three pieces the window uses.
  function loadWindow() {
    const handlers = new Map();
    const made = [];
    class BrowserWindow {
      constructor() { this.webContents = { mainFrame: { url: "file:///mounts.html" } }; this.focused = 0; made.push(this); }
      on() {}
      loadFile() {}
      focus() { this.focused += 1; }
    }
    const electron = { BrowserWindow, ipcMain: { handle: (name, fn) => { assert.equal(handlers.has(name), false); handlers.set(name, fn); } }, safeStorage: { isEncryptionAvailable: () => false } };
    const load = Module._load;
    Module._load = (request, ...rest) => (request === "electron" ? electron : load(request, ...rest));
    delete require.cache[require.resolve("../desktop-mounts-window")];
    try { return { ...require("../desktop-mounts-window"), handlers, made }; } finally { Module._load = load; }
  }
  const list = ({ handlers, made }) => handlers.get("mounts:list")({ sender: made[0].webContents, senderFrame: made[0].webContents.mainFrame });

  it("hands the prefill to the window's first list only, through the existing channel (LE7)", async () => {
    const loaded = loadWindow();
    const win = loaded.createMountsWindow({ databases: { list: () => [] } });
    win.open({ engine: "postgresql", host: "127.0.0.1", port: 5432, user: "root", password: "x" });
    assert.deepEqual((await list(loaded)).prefill, { engine: "postgresql", host: "127.0.0.1", port: 5432 });
    assert.equal("prefill" in (await list(loaded)), false);
    assert.deepEqual([...loaded.handlers.keys()], ["mounts:list", "mounts:attach", "mounts:detach"]);
    const preload = fs.readFileSync(path.join(__dirname, "..", "mounts-preload.js"), "utf8");
    assert.equal(preload.match(/ipcRenderer\.invoke/g).length, 3);
  });

  it("drops a prefill that is not an engine on a loopback address, and never refills an open window (LE9)", async () => {
    for (const fill of [{ engine: "oracle", host: "127.0.0.1", port: 1 }, { engine: "mysql", host: "10.0.0.1", port: 3306 }, { engine: "mysql", host: "::1", port: "3306" }]) {
      const loaded = loadWindow();
      loaded.createMountsWindow({ databases: { list: () => [] } }).open(fill);
      assert.equal("prefill" in (await list(loaded)), false);
    }
    const loaded = loadWindow();
    const win = loaded.createMountsWindow({ databases: { list: () => [] } });
    win.open();
    win.open({ engine: "mysql", host: "127.0.0.1", port: 3306 });
    assert.equal(loaded.made.length, 1);
    assert.equal(loaded.made[0].focused, 1);
    assert.equal("prefill" in (await list(loaded)), false);
  });

  it("the form fills engine, host and port after the engine options exist, and no login field (LE8)", () => {
    const form = fs.readFileSync(path.join(__dirname, "..", "mounts.js"), "utf8");
    const options = form.indexOf("engine.append(new Option(name, name))");
    const fill = form.indexOf("if (prefill)");
    assert.ok(options > 0 && fill > options);
    const block = form.slice(fill, form.indexOf("}", fill));
    assert.deepEqual(block.match(/getElementById\("(\w+)"\)/g), ['getElementById("host")', 'getElementById("port")']);
    assert.doesNotMatch(block, /user|password|database|innerHTML/);
  });

  it("mounts:list while locked answers locked: true with an empty list instead of rejecting", async () => {
    const loaded = loadWindow();
    const databases = { list: () => { throw Object.assign(new Error("The keychain did not open ASAP's saved databases. Quit ASAP, open it again and choose Allow."), { code: "KEYCHAIN_LOCKED", status: 503 }); } };
    loaded.createMountsWindow({ databases }).open();
    const res = await list(loaded);
    assert.equal(res.locked, true);
    assert.deepEqual(res.mounts, []);
    assert.match(res.message, /Quit ASAP/);
  });
});
