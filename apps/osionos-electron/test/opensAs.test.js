"use strict";
// A program that opens as a web address (native/opensAs.mjs, ruling apps-one-runtime OR5, OR11,
// OR15, OR16): the address rules, the app key, the owner's choices and the disk use.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { assertOwnerOnly } = require("./owner-only");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "native", "opensAs.mjs")).href);
const SLACK = "d0123456789abcdef";
const FIGMA = "b0123456789abcdee";
let root;

before(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "opens-as-")); });
after(() => fs.rmSync(root, { recursive: true, force: true }));

describe("readHomeOrigin (OR5)", () => {
  it("keeps one exact public https origin and drops the path", async () => {
    const { readHomeOrigin } = await load();
    for (const [text, origin] of [
      ["https://app.slack.com/client/T01?x=1#y", "https://app.slack.com"],
      ["HTTPS://Slack.COM", "https://slack.com"],
      ["https://x.com:443/", "https://x.com"],
      ["app.slack.com", "https://app.slack.com"],
      ["  https://figma.com  ", "https://figma.com"],
      ["https://bücher.example/", "https://xn--bcher-kva.example"],
      ["https://xn--bcher-kva.example", "https://xn--bcher-kva.example"],
    ]) assert.deepEqual(readHomeOrigin(text), { origin }, text);
  });

  it("sends a private, loopback or local address to the Private shelf", async () => {
    const { readHomeOrigin, PRIVATE_SHELF } = await load();
    for (const text of [
      "https://127.0.0.1/", "https://2130706433/", "https://0177.0.0.1/", "https://0x7f.1/", "https://[::1]/",
      "https://[fd00::1]/", "https://10.0.0.8/", "https://192.168.1.5/", "http://192.168.1.5:3000/",
      "https://localhost/", "https://app.localhost/", "localhost:3000", "https://printer.local/",
      "https://printer.local./", "https://nas.lan/", "https://box.home.arpa/", "https://intranet/",
    ]) assert.deepEqual(readHomeOrigin(text), { reason: PRIVATE_SHELF }, text);
  });

  it("refuses what is not one exact public https name, each with its reason", async () => {
    const { readHomeOrigin, PRIVATE_SHELF } = await load();
    const why = { https: /only an https/u, userinfo: /name or a password/u, port: /usual https port/u, dot: /final dot/u, star: /a \* is refused/u, number: /name, not its number/u, text: /type a web address/u };
    for (const [text, reason] of [
      ["http://slack.com/", why.https], ["ftp://slack.com/", why.https], ["https://u:p@slack.com/", why.userinfo],
      ["https://u@slack.com/", why.userinfo], ["https://slack.com:8443/", why.port], ["https://slack.com:80/", why.port],
      ["https://slack.com./", why.dot], ["https://*.slack.com/", why.star], ["https://%2A.slack.com/", why.star],
      ["https://8.8.8.8/", why.number], ["https://134744072/", why.number], ["https://[2001:4860:4860::8888]/", why.number],
      ["", why.text], ["   ", why.text], ["https://", why.text], ["https://exa mple.com/", why.text],
      ["https://999.1.1.1/", why.text], ["javascript:alert(1)", why.text], [`https://a.com/${"x".repeat(2100)}`, why.text],
      [null, why.text], [42, why.text], [{ origin: "https://slack.com" }, why.text],
    ]) {
      const read = readHomeOrigin(text);
      assert.equal(read.origin, undefined, String(text));
      assert.match(read.reason, reason, String(text));
      assert.notEqual(read.reason, PRIVATE_SHELF, String(text));
    }
  });
});

describe("readLocalAddress (OR5 kept, the Private apps offer)", () => {
  it("reads an address on this computer or its network as the http(s) URL a Private app opens", async () => {
    const { readLocalAddress } = await load();
    for (const [text, address] of [
      ["localhost:3000", "http://localhost:3000/"],
      ["  http://127.0.0.1:8080/admin?x=1  ", "http://127.0.0.1:8080/admin?x=1"],
      ["https://192.168.1.5/", "https://192.168.1.5/"],
      ["http://[::1]:5173", "http://[::1]:5173/"],
      ["printer.local", "http://printer.local/"],
      ["intranet", "http://intranet/"],
      ["https://2130706433/", "https://127.0.0.1/"],
    ]) assert.equal(readLocalAddress(text), address, text);
  });

  it("is null for a public address, another scheme, a name or password, or what is not an address", async () => {
    const { readLocalAddress } = await load();
    for (const text of [
      "https://app.slack.com", "slack.com", "https://8.8.8.8/", "ftp://localhost/", "file:///etc/passwd",
      "javascript:alert(1)", "http://u:p@localhost:3000/", "http://exa mple.local/", "", null, 42, `http://localhost/${"x".repeat(2100)}`,
    ]) assert.equal(readLocalAddress(text), null, String(text));
  });
});

describe("programAppId (OR8)", () => {
  it("is a stable opaque key of the program id, and null for anything else", async () => {
    const { programAppId } = await load();
    const key = programAppId(SLACK);
    assert.match(key, /^program-[0-9a-f]{12}$/u);
    assert.equal(programAppId(SLACK), key);
    assert.notEqual(programAppId(FIGMA), key);
    assert.ok(!key.includes(SLACK.slice(1, 13)), "opaque: not the program id itself");
    for (const bad of ["d0123", "x0123456789abcdef", "/usr/bin/slack", null, 1]) assert.equal(programAppId(bad), null);
  });
});

describe("openOpensAs (OR11, OR15)", () => {
  it("absent means the program; a choice is written owner-only and read back by a fresh store", async () => {
    const { openOpensAs, programAppId } = await load();
    const file = path.join(root, "a", "opens-as.json");
    const store = openOpensAs({ file });
    assert.deepEqual(store.choiceOf(SLACK), { kind: "program" });
    assert.equal(fs.existsSync(file), false, "reading writes nothing");
    const chosen = store.choose(SLACK, "https://app.slack.com/client");
    assert.deepEqual(chosen, { ok: true, opensAs: { kind: "web", origin: "https://app.slack.com", appId: programAppId(SLACK) }, retired: null, toClear: null });
    assertOwnerOnly(file);
    const again = openOpensAs({ file });
    assert.deepEqual(again.choiceOf(SLACK), chosen.opensAs);
    assert.deepEqual(again.choiceOf(FIGMA), { kind: "program" });
  });

  it("finds a program app by its key only, with the partition its address owns", async () => {
    const { openOpensAs, programAppId } = await load();
    const store = openOpensAs({ file: path.join(root, "b", "opens-as.json") });
    store.choose(SLACK, "https://app.slack.com");
    const found = store.find(programAppId(SLACK));
    assert.equal(found.programId, SLACK);
    assert.equal(found.origin, "https://app.slack.com");
    assert.match(found.partition, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
    for (const unknown of [programAppId(FIGMA), "program-000000000000", SLACK, "", null]) assert.equal(store.find(unknown), null, String(unknown));
  });

  it("keeps the partition across address changes and hands it back to be cleared in place (OR11)", async () => {
    const { openOpensAs, programAppId } = await load();
    const store = openOpensAs({ file: path.join(root, "c", "opens-as.json") });
    assert.deepEqual(store.choose(SLACK, "https://app.slack.com").toClear, null);
    const first = store.find(programAppId(SLACK)).partition;
    const same = store.choose(SLACK, "https://app.slack.com/other");
    assert.deepEqual([same.retired, same.toClear], [null, null]);
    assert.equal(store.find(programAppId(SLACK)).partition, first);
    for (let change = 0; change < 20; change += 1) {
      const moved = store.choose(SLACK, `https://slack${change}.example.com`);
      assert.deepEqual([moved.retired, moved.toClear], [null, first], `change ${change}`);
      assert.deepEqual(store.find(programAppId(SLACK)), { programId: SLACK, origin: `https://slack${change}.example.com`, partition: first });
    }
    assert.deepEqual(store.choose(SLACK, null), { ok: true, opensAs: { kind: "program" }, retired: first, toClear: null });
    assert.equal(store.find(programAppId(SLACK)), null);
    assert.deepEqual(store.choose(SLACK, null), { ok: true, opensAs: { kind: "program" }, retired: null, toClear: null });
    store.choose(SLACK, "https://app.slack.com");
    assert.notEqual(store.find(programAppId(SLACK)).partition, first, "a web choice after Program starts a new partition");
  });

  it("writes nothing for a refused address or an id of the wrong shape", async () => {
    const { openOpensAs, PRIVATE_SHELF } = await load();
    const file = path.join(root, "d", "opens-as.json");
    const store = openOpensAs({ file });
    assert.deepEqual(store.choose(SLACK, "https://192.168.1.5/"), { ok: false, reason: "refused", why: PRIVATE_SHELF });
    assert.deepEqual(store.choose("/usr/bin/slack", "https://slack.com"), { ok: false, reason: "unknown_app" });
    assert.equal(fs.existsSync(file), false);
  });

  it("fails closed on an entry edited by hand to a private address or a bad partition", async () => {
    const { openOpensAs, programAppId } = await load();
    const file = path.join(root, "e", "opens-as.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const partition = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    fs.writeFileSync(file, JSON.stringify({ v: 1, apps: {
      [SLACK]: { origin: "https://192.168.1.5", partition },
      [FIGMA]: { origin: "https://figma.com", partition: "../../etc" },
      bnot: { origin: "https://x.com", partition },
    } }));
    const store = openOpensAs({ file });
    assert.deepEqual(store.choiceOf(SLACK), { kind: "program" });
    assert.deepEqual(store.choiceOf(FIGMA), { kind: "program" });
    assert.equal(store.find(programAppId(SLACK)), null);
    assert.equal(store.find(programAppId(FIGMA)), null);
    assert.deepEqual(store.partitions(), []);
    const fixed = store.choose(SLACK, "https://slack.com");
    assert.deepEqual([fixed.retired, fixed.toClear], [null, partition], "the folder the bad entry named is cleared before it is used again");
    assert.equal(store.find(programAppId(SLACK)).partition, partition);
    const minted = store.choose(FIGMA, "https://figma.com");
    assert.deepEqual([minted.retired, minted.toClear], [null, null], "a path that is not a partition is never cleared");
    assert.match(store.find(programAppId(FIGMA)).partition, /^[0-9a-f]{8}-/u);
  });

  it("decorates a listing with the choice of each program that has one", async () => {
    const { openOpensAs, programAppId } = await load();
    const store = openOpensAs({ file: path.join(root, "f", "opens-as.json") });
    store.choose(FIGMA, "https://www.figma.com");
    const view = { apps: [{ id: SLACK, name: "Slack" }, { id: FIGMA, name: "Figma" }], folders: [], programs: [] };
    const decorated = store.decorate(view);
    assert.deepEqual(decorated.apps, [
      { id: SLACK, name: "Slack" },
      { id: FIGMA, name: "Figma", opensAs: { kind: "web", origin: "https://www.figma.com", appId: programAppId(FIGMA) } },
    ]);
    assert.deepEqual(view.apps[1], { id: FIGMA, name: "Figma" }, "the listing it was given is left alone");
    assert.deepEqual(store.partitions(), [store.find(programAppId(FIGMA)).partition]);
    assert.equal(store.decorate(null), null);
  });
});

describe("storageBytes (OR15)", () => {
  it("adds the files under a folder, follows no link, and reads a missing folder as 0", async () => {
    const { storageBytes } = await load();
    const dir = path.join(root, "disk");
    fs.mkdirSync(path.join(dir, "Local Storage", "leveldb"), { recursive: true });
    fs.writeFileSync(path.join(dir, "Cookies"), Buffer.alloc(100));
    fs.writeFileSync(path.join(dir, "Local Storage", "leveldb", "000.log"), Buffer.alloc(250));
    const outside = path.join(root, "outside");
    fs.writeFileSync(outside, Buffer.alloc(9000));
    if (process.platform !== "win32") fs.symlinkSync(outside, path.join(dir, "link"));
    assert.equal(await storageBytes(dir), 350);
    assert.equal(await storageBytes(path.join(root, "nothing-here")), 0);
    assert.ok(await storageBytes(dir, { maxEntries: 1 }) <= 350, "a capped walk under-reports, never over-reports");
  });
});
