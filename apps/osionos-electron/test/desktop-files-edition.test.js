"use strict";
// The files edition is opt-in until ADR 0092's gates pass (F14): the env wins, then desktop-config.json.
const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { wantsFilesEdition, startFilesEdition, openAfterWindow } = require("../desktop-files-edition");
const { saveMounts } = require("../desktop-mounts");
const { saveSystems } = require("../desktop-systems");
const { sealedFiles } = require("../desktop-seal");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asap-edition-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("wantsFilesEdition", () => {
  const baked = path.join(dir, "desktop-config.json");
  fs.writeFileSync(baked, JSON.stringify({ baasUrl: "", localStore: "files" }));
  it("is off with no env and no baked key", () => {
    assert.equal(wantsFilesEdition({}, path.join(dir, "missing.json")), false);
  });
  it("follows the baked key, and the env overrides it both ways", () => {
    assert.equal(wantsFilesEdition({}, baked), true);
    assert.equal(wantsFilesEdition({ ASAP_LOCAL_STORE: "postgres" }, baked), false);
    assert.equal(wantsFilesEdition({ ASAP_LOCAL_STORE: "files" }, path.join(dir, "missing.json")), true);
  });
});

function countingKeychain({ shouldThrow = false } = {}) {
  const counts = { isEncryptionAvailable: 0, getSelectedStorageBackend: 0, encryptString: 0, decryptString: 0 };
  const api = {
    counts,
    throwOnDecrypt: shouldThrow,
    isEncryptionAvailable() { counts.isEncryptionAvailable += 1; return true; },
    getSelectedStorageBackend() { counts.getSelectedStorageBackend += 1; return "keychain"; },
    encryptString(text) { counts.encryptString += 1; return Buffer.from(`enc(${text})`); },
    decryptString(buf) {
      counts.decryptString += 1;
      if (api.throwOnDecrypt) throw new Error("User denied keychain access");
      return buf.toString().replace(/^enc\((.*)\)$/s, "$1");
    },
  };
  return api;
}

function seedSealedFiles(userDataDir, sealer) {
  const dataDir = path.join(userDataDir, "files-edition");
  const mounts = [
    { id: "11111111-1111-4111-8111-111111111111", engine: "sqlite", label: "One", dsn: "/tmp/one.db" },
    { id: "22222222-2222-4222-8222-222222222222", engine: "sqlite", label: "Two", dsn: "/tmp/two.db" },
  ];
  saveMounts(path.join(dataDir, "mounts.json"), mounts, sealer);
  saveSystems(path.join(dataDir, "systems.json"), [{ id: "33333333-3333-4333-8333-333333333333", kind: "address", label: "NAS", address: { host: "10.0.0.5" }, sources: [], createdAt: "2026-12-13T00:00:00.000Z" }], sealer);
  sealedFiles(sealer).write(path.join(dataDir, "ai-provider.json"), JSON.stringify({ wire: "openai", baseUrl: "https://api.example.com", model: "gpt-4o", apiKey: "sk-test" }));
  return mounts;
}

async function bootEdition(name, { shouldThrow = false, setMounts } = {}) {
  const root = fs.mkdtempSync(path.join(dir, `${name}-`));
  const userDataDir = path.join(root, "data");
  const seeder = countingKeychain();
  const mounts = seedSealedFiles(userDataDir, seeder);
  const fakeKeychain = countingKeychain({ shouldThrow });
  const setMountsCalls = [];
  const router = {
    url: () => null,
    key: "k".repeat(64),
    port: () => null,
    setMounts: setMounts ?? (async (list) => { setMountsCalls.push(list); }),
    async probeMount() { return { ok: true, tables: 1 }; },
    async stop() {},
  };
  const edition = await startFilesEdition({
    nativeDir: path.join(__dirname, "..", "native"),
    userDataDir,
    documentsDir: path.join(root, "docs"),
    trash: async () => {},
    router,
    safeStorage: fakeKeychain,
  });
  const send = (method, p, headers, body) => edition.localApi(new Request(`app://osionos${p}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }));
  const token = new URL(edition.homeUrl()).hash.replace("#bridge_token=", "");
  const { session } = await (await send("POST", "/api/auth/bridge/consume", {}, { token })).json();
  const call = (method, p, body) => send(method, p, { authorization: `Bearer ${session.accessToken}` }, body);
  return { edition, fakeKeychain, setMountsCalls, mounts, call };
}

describe("keychain-deferred launch (KA1-KA5)", () => {
  it("a. startFilesEdition makes 0 safeStorage calls even with sealed files on disk", async () => {
    const { edition, fakeKeychain } = await bootEdition("zero-calls");
    try {
      assert.deepEqual(fakeKeychain.counts, { isEncryptionAvailable: 0, getSelectedStorageBackend: 0, encryptString: 0, decryptString: 0 });
    } finally { await edition.stop(); }
  });

  it("b. non-sealed routes answer before openDatabases(); sealed routes wait and then answer", async () => {
    const { edition, fakeKeychain, call } = await bootEdition("wait");
    try {
      assert.equal((await call("GET", "/api/capabilities")).status, 200);
      assert.equal((await call("GET", "/api/workspaces")).status, 200);
      assert.equal(fakeKeychain.counts.decryptString, 0);

      const pending = [
        call("GET", "/api/databases"),
        call("GET", "/api/databases/11111111-1111-4111-8111-111111111111/descriptor"),
        call("GET", "/api/systems"),
        call("GET", "/api/ai/local/provider"),
      ];
      const settled = [false, false, false, false];
      pending.forEach((p, i) => p.then(() => { settled[i] = true; }));
      await new Promise((r) => setTimeout(r, 25));
      assert.deepEqual(settled, [false, false, false, false]);
      assert.equal(fakeKeychain.counts.decryptString, 0);

      await edition.openDatabases();
      const responses = await Promise.all(pending);
      assert.deepEqual(responses.map((r) => r.status), [200, 200, 200, 200]);
    } finally { await edition.stop(); }
  });

  it("c. decryptString throws: openDatabases resolves locked, workspaces stay 200, sealed routes answer 503 locked with 1 decrypt call", async () => {
    const { edition, fakeKeychain, call } = await bootEdition("locked", { shouldThrow: true });
    try {
      const opened = await edition.openDatabases();
      assert.deepEqual(opened, { locked: true });
      assert.equal(edition.openDatabases(), edition.openDatabases());
      assert.equal((await call("GET", "/api/workspaces")).status, 200);

      const sealedPaths = [
        "/api/databases",
        "/api/databases/11111111-1111-4111-8111-111111111111/descriptor",
        "/api/databases/11111111-1111-4111-8111-111111111111/schema",
        "/api/databases/11111111-1111-4111-8111-111111111111/changes",
        "/api/databases/11111111-1111-4111-8111-111111111111/automations",
        "/api/systems",
        "/api/databases",
        "/api/databases/11111111-1111-4111-8111-111111111111/probe",
        "/api/systems",
        "/api/databases",
      ];
      for (const p of sealedPaths) {
        const res = await call("GET", p);
        assert.equal(res.status, 503, p);
        assert.equal((await res.json()).error, "locked", p);
      }
      assert.equal(fakeKeychain.counts.decryptString, 1);
    } finally { await edition.stop(); }
  });

  it("e. allow path: openDatabases resolves { locked: false, count: 2 } and calls router.setMounts once", async () => {
    const { edition, setMountsCalls, mounts } = await bootEdition("allow");
    try {
      assert.deepEqual(await edition.openDatabases(), { locked: false, count: 2 });
      assert.equal(setMountsCalls.length, 1);
      assert.deepEqual(setMountsCalls[0], mounts);
    } finally { await edition.stop(); }
  });

  it("sync setMounts throw settles ready so sealed routes still answer", async () => {
    const { edition, call } = await bootEdition("sync-throw", {
      setMounts() { throw new Error("router sync boom"); },
    });
    try {
      const opened = await edition.openDatabases();
      assert.deepEqual(opened, { locked: false, count: 0 });
      assert.deepEqual(await edition.whenReady(), { locked: false, count: 0 });
      assert.equal((await call("GET", "/api/databases")).status, 200);
    } finally { await edition.stop(); }
  });

  it("unlocked launch followed by 50 query calls makes 0 decryptString calls", async () => {
    const { edition, fakeKeychain, call } = await bootEdition("query-no-decrypt");
    try {
      await edition.openDatabases();
      const before = fakeKeychain.counts.decryptString;
      for (let i = 0; i < 50; i += 1) {
        const res = await call("POST", "/api/databases/11111111-1111-4111-8111-111111111111/tables/items", { op: "select" });
        assert.equal(res.status, 503);
      }
      assert.equal(fakeKeychain.counts.decryptString - before, 0);
    } finally { await edition.stop(); }
  });
});

function fakeWindow({ visible = false, destroyed = false } = {}) {
  const listeners = new Map();
  let isVisible = visible;
  return {
    isVisible: () => isVisible,
    isDestroyed: () => destroyed,
    once(event, fn) { listeners.set(event, fn); },
    removeListener(event, fn) { if (listeners.get(event) === fn) listeners.delete(event); },
    emitShow() {
      isVisible = true;
      const fn = listeners.get("show");
      if (fn) { listeners.delete("show"); fn(); }
    },
  };
}

describe("openAfterWindow", () => {
  it("waits for show + delayMs and does not run again at fallbackMs", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const win = fakeWindow({ visible: false });
    let opens = 0;
    let unlocked = 0;
    openAfterWindow({
      win,
      openDatabases: async () => { opens += 1; return { locked: false, count: 1 }; },
      onUnlocked: () => { unlocked += 1; },
      delayMs: 100,
      fallbackMs: 15_000,
    });
    t.mock.timers.tick(5_000);
    assert.equal(opens, 0);
    win.emitShow();
    t.mock.timers.tick(99);
    assert.equal(opens, 0);
    t.mock.timers.tick(1);
    await Promise.resolve();
    assert.equal(opens, 1);
    assert.equal(unlocked, 1);
    t.mock.timers.tick(20_000);
    await Promise.resolve();
    assert.equal(opens, 1);
  });

  it("fires once at fallbackMs when show never fires", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const win = fakeWindow({ visible: false });
    let opens = 0;
    openAfterWindow({
      win,
      openDatabases: async () => { opens += 1; return { locked: false, count: 0 }; },
      delayMs: 100,
      fallbackMs: 15_000,
    });
    t.mock.timers.tick(14_999);
    assert.equal(opens, 0);
    t.mock.timers.tick(1);
    await Promise.resolve();
    assert.equal(opens, 1);
  });

  it("runs after delayMs when the window is already visible", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const win = fakeWindow({ visible: true });
    let opens = 0;
    openAfterWindow({
      win,
      openDatabases: async () => { opens += 1; return { locked: false, count: 0 }; },
      delayMs: 100,
      fallbackMs: 15_000,
    });
    t.mock.timers.tick(99);
    assert.equal(opens, 0);
    t.mock.timers.tick(1);
    await Promise.resolve();
    assert.equal(opens, 1);
  });

  it("runs onUnlocked only when unlocked and the window is not destroyed", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let unlocked = 0;
    openAfterWindow({
      win: fakeWindow({ visible: true }),
      openDatabases: async () => ({ locked: true }),
      onUnlocked: () => { unlocked += 1; },
      delayMs: 100,
    });
    t.mock.timers.tick(100);
    await Promise.resolve();
    assert.equal(unlocked, 0);

    openAfterWindow({
      win: fakeWindow({ visible: true, destroyed: true }),
      openDatabases: async () => ({ locked: false, count: 1 }),
      onUnlocked: () => { unlocked += 1; },
      delayMs: 100,
    });
    t.mock.timers.tick(100);
    await Promise.resolve();
    assert.equal(unlocked, 0);
  });
});

describe("main.js quit wiring", () => {
  // Caveat: reads main.js as text without running Electron; a handler registered dynamically would pass unseen.
  it("stops filesHost, filesEdition, folder guard and shortcuts on will-quit, not before-quit", () => {
    const main = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
    const willQuit = main.match(/app\.on\("will-quit",\s*\(\)\s*=>\s*\{([\s\S]*?)\n\}\);/);
    assert.ok(willQuit, "expected app.on(\"will-quit\", ...) in main.js");
    for (const token of ["globalShortcut.unregisterAll()", "stopFolderGuard()", "filesHost.stop()", "filesEdition.stop()"]) {
      assert.ok(willQuit[1].includes(token), `expected ${token} inside will-quit`);
    }
    const beforeQuit = main.match(/app\.on\("before-quit",\s*\(\)\s*=>\s*\{([\s\S]*?)\n\}\);/);
    if (beforeQuit) assert.doesNotMatch(beforeQuit[1], /filesHost|filesEdition|stopFolderGuard/);
  });
});
