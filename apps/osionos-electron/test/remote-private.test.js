"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { startProxied, sftpServerSkipReason } = require("./support/fake-sftp-server.js");
const { machinePrivateBox, machineCannotRepairBox, askOver } = require("../desktop-files-host.js");
const skip = sftpServerSkipReason() ?? false;
const own = { kind: "dir", uid: 42, gid: 17, mode: 0o777 };
const root = "a".repeat(16);
const rel = "a/b/c/file";
const request = { op: "makePrivate", root, rel };
const blocked = (repair) => ({ error: "PermissionDenied", why: "cannot-repair", repair });

test("MC15/22 only root and a nonempty relative target reach main", async () => {
  const { createFsApi } = await import("../native/hostFsApi.mjs");
  const sessions = { call: async () => ({ ok: true }) };
  const api = createFsApi({ sessions, frameOf: () => "frame" });
  for (const extra of [{}, { folders: [] }, { rel: "" }, { rel: "../x" }, { root: "" }]) {
    const post = new Request("app://files/api/fs", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ session: "a".repeat(32), ...request, ...extra }),
    });
    Object.defineProperty(post, "initiatorOrigin", { value: "app://files" });
    assert.equal((await api.handle(post)).status, Object.keys(extra).length ? 400 : 200);
  }
});

test("MC22 cannot-repair requires its closed reason and code", async () => {
  const { MACHINE_WHY, REPAIRS, refused } = await import("../native/remoteTrust.mjs");
  assert.equal(MACHINE_WHY["cannot-repair"], "PermissionDenied");
  assert.ok(Object.isFrozen(REPAIRS));
  for (const reason of REPAIRS) {
    assert.equal(refused("PermissionDenied", "cannot-repair", reason).repair, reason);
    assert.ok(machineCannotRepairBox({ repair: reason }).detail);
  }
  assert.throws(() => refused("PermissionDenied", "cannot-repair", "unknown"));
  assert.throws(() => refused("ReadOnly", "cannot-repair", "server"));
  assert.throws(() => refused("PermissionDenied", "shared-path", "server"));
});

function fakeClient(nodes, changes, fsFail) {
  const temps = new Set();
  return {
    realpath: async (at) => at,
    inspect: async (at) => {
      if (temps.has(at)) return own;
      if (!nodes[at]) throw fsFail("NotFound");
      return { ...nodes[at] };
    },
    createExclusive: async (at) => { temps.add(at); return at; },
    freeBytes: async () => null,
    advertised: async () => true,
    writeAll: async () => {},
    fsync: async () => true,
    hardlink: async (_, at) => { nodes[at] = { kind: "file" }; },
    remove: async (at) => temps.delete(at),
    rename: async () => { throw new Error(); },
    openRead: async (at) => at,
    inspectHandle: async (at) => temps.has(at) ? own : { ...nodes[at] },
    setMode: async (at, mode) => { if (!temps.has(at)) { changes.push(at); nodes[at].mode = mode; } },
    closeHandle: async () => {},
  };
}

async function setup(refuse = false) {
  const { createMachineEdits } = await import("../native/remoteEdits.mjs");
  const record = { machine: "box", id: root, path: "/notes", label: "Notes" };
  const nodes = {
    "/": { ...own, uid: 0, mode: 0o755 }, "/notes": { ...own, mode: 0o755 },
    "/notes/a": { ...own }, "/notes/a/b": { ...own }, "/notes/a/b/c": { ...own, mode: 0o755 },
  };
  const changes = [], boxes = [];
  const { fsFail } = await import("../native/.generated/hostfs/fs-errors.mjs");
  const client = fakeClient(nodes, changes, fsFail);
  const deps = {
    store: { find: () => record }, systems: { find: () => ({ label: "Box" }) },
    gate: async (_, task) => task(client),
    enqueue: async (_, task) => ({ ok: true, ...await task() }),
    inOneBox: async (ask) => refuse ? { refused: true } : { answer: await ask() },
    confirmPrivate: async (box) => { boxes.push(box); return true; },
    tellCannotRepair: async (box) => boxes.push(box),
  };
  const edits = createMachineEdits(deps);
  const repair = () => edits.makePrivate({}, record, request);
  return { repair, nodes, changes, boxes, record, deps, client, edits };
}

test("MC15/19 main offers only failures and verifies both changes afresh", async () => {
  const { repair, boxes, changes } = await setup();
  assert.deepEqual(await repair(), { ok: true, private: true, changed: 2, of: 2 });
  assert.deepEqual(changes, ["/notes/a", "/notes/a/b"]);
  assert.deepEqual(boxes, [{
    label: "Notes", machine: "Box", group: "group 17",
    folders: changes.map((path) => ({ path, before: "rwxrwxrwx", after: "rwxr-xr-x" })),
  }]);
  assert.deepEqual(await repair(), { ok: true, private: true, changed: 0, of: 0 });
  assert.equal(boxes.length, 1);
});

test("MC16 first blocker stays in main and prevents the entire repair", async () => {
  for (const [reason, at, patch] of [
    ["root", "/", { mode: 0o777, uid: 42 }], ["root", "/notes/a", { uid: 0 }],
    ["other", "/notes/a/b", { uid: 43 }], ["other", "/notes/a", { kind: "link" }],
    ["still-shared", "/notes/a", { mode: 0o1777 }], ["admin", "/notes/a", {}],
  ]) {
    const { nodes, client, repair, boxes, changes } = await setup();
    Object.assign(nodes[at], patch);
    if (reason === "still-shared") nodes["/notes/a/b"].uid = 43;
    if (reason === "admin") {
      nodes["/notes"].uid = 0;
      client.inspectHandle = async () => ({ ...own, uid: 0 });
    }
    assert.deepEqual(await repair(), blocked(reason));
    assert.deepEqual(boxes, [{ machine: "Box", path: at, repair: reason }]);
    assert.deepEqual(changes, []);
  }
});

test("MC17 Cancel, Escape, refused box and revoked grant send no FSETSTAT", async () => {
  for (const response of [0, -1, 1, null]) {
    const { deps, record, repair, changes } = await setup(response === null);
    deps.confirmPrivate = async (box) => {
      if (response === 1) record.readOnly = true;
      return askOver({ showMessageBox: async (_, options) => {
        assert.deepEqual(options.buttons, ["Cancel", "Make private"]);
        assert.equal(options.defaultId, 0);
        assert.equal(options.cancelId, 0);
        return { response };
      } }, {}, machinePrivateBox(box));
    };
    const expected = response === null ? { error: "Interrupted" } : { ok: true, private: false };
    assert.deepEqual(await repair(), response === 1 ? { error: "ReadOnly" } : expected);
    assert.deepEqual(changes, []);
  }
});

test("MC18/19 a changed second directory stops before the third", async () => {
  const { client, nodes, repair, changes } = await setup();
  nodes["/notes/a/b/c"].mode = 0o777;
  const opened = [];
  client.openRead = async (at) => {
    opened.push(at);
    if (opened.length === 2) nodes[at].gid++;
    return at;
  };
  assert.deepEqual(await repair(), { error: "PermissionDenied", why: "shared-path", changed: 1, of: 3, stopped: "changed" });
  assert.deepEqual(changes, ["/notes/a"]);
  assert.deepEqual(opened, ["/notes/a", "/notes/a/b"]);
});

test("MC23 a refused first OPEN has no fallback", async () => {
  const { client, repair, changes, boxes } = await setup();
  client.openRead = async () => { throw new Error(); };
  assert.deepEqual(await repair(), blocked("server"));
  assert.equal(boxes[1].path, "/notes/a");
  assert.deepEqual(changes, []);
});

test("MC20 a second repair and a save wait for the first repair", async () => {
  const { edits, deps, record, repair, client } = await setup();
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  deps.confirmPrivate = async () => { entered.resolve(); return resume.promise; };
  const first = repair();
  await entered.promise;
  const events = [];
  const create = client.createExclusive;
  client.createExclusive = (at) => { events.push("probe"); return create(at); };
  const second = repair();
  const options = { create: true, overwrite: false, expect: null };
  const saves = { take: () => ({ commit: { rel, options, bytes: Buffer.from("x") } }), drop() {} };
  const save = edits.write({ saves }, record, { rel, ...options });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, []);
  resume.resolve(true);
  assert.equal((await first).changed, 2);
  assert.equal((await second).changed, 0);
  assert.equal((await save).saved, 1);
  assert.ok(events.length > 0);
});

async function server(t, onRequest) {
  const { createSftpClient } = await import("../native/sftpClient.mjs");
  const { applyPrivate } = await import("../native/remotePrivate.mjs");
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asap-private-")));
  const link = startProxied(createSftpClient, { cwd: base, onRequest });
  t.after(() => { link.stop(); fs.rmSync(base, { recursive: true, force: true }); });
  const dir = path.join(base, "shared");
  fs.mkdirSync(dir);
  fs.chmodSync(dir, 0o777);
  await link.client.ready;
  async function apply() {
    const node = await link.client.inspect(dir);
    return applyPrivate(link.client, [{ path: dir, node, after: 0o755 }]);
  }
  return { dir, apply, requests: link.requests, client: link.client, base };
}

const mode = (at) => fs.statSync(at).mode & 0o7777;

test("MC18 OpenSSH 777 becomes 755 through READ and FSETSTAT alone", { skip }, async (t) => {
  const { dir, apply, requests } = await server(t);
  assert.deepEqual(await apply(), { changed: 1, of: 1, stopped: null });
  assert.equal(mode(dir), 0o755);
  assert.deepEqual(requests.map((req) => req.type), [1, 7, 7, 3, 8, 10, 4, 7]);
  assert.equal(requests.find((req) => req.op === "open").rest.readUInt32BE(), 1);
});

test("R262 OpenSSH narrows a setgid 2775 folder to 2755 and a sticky 1777 one to 1755, keeping the bits", { skip }, async (t) => {
  const { dir, client } = await server(t);
  const { applyPrivate } = await import("../native/remotePrivate.mjs");
  for (const [before, after] of [[0o2775, 0o2755], [0o1777, 0o1755]]) {
    fs.chmodSync(dir, before);
    const node = await client.inspect(dir);
    assert.equal(node.mode, before);
    assert.deepEqual(await applyPrivate(client, [{ path: dir, node, after }]), { changed: 1, of: 1, stopped: null });
    assert.equal(mode(dir), after);
  }
});

test("R262 the plan narrows a setgid folder instead of refusing it", async () => {
  const { planPrivate } = await import("../native/remotePrivate.mjs");
  const nodes = [{ kind: "dir", uid: 0, gid: 0, mode: 0o755 }, { kind: "dir", uid: 42, gid: 17, mode: 0o2775 }];
  assert.deepEqual(planPrivate(nodes, ["/", "/team"], { uid: 42 }), { folders: [{ path: "/team", node: nodes[1], after: 0o2755 }] });
});

test("MC18 a link swap before OPEN fails FSTAT and leaves both folders alone", { skip }, async (t) => {
  const { dir, apply, requests } = await server(t, (req) => {
    if (req.op !== "open") return;
    fs.renameSync(req.text, req.text + "-original");
    fs.symlinkSync(req.text + "-other", req.text);
  });
  fs.mkdirSync(dir + "-other", { mode: 0o700 });
  assert.deepEqual(await apply(), { changed: 0, of: 1, stopped: "changed" });
  assert.equal(mode(dir + "-original"), 0o777);
  assert.equal(mode(dir + "-other"), 0o700);
  assert.equal(requests.at(-1).op, "close");
  assert.ok(!requests.some((req) => req.op === "fsetstat"));
});

test("MC18 lowering the ACL mask leaves nobody effective r-x", { skip }, async (t) => {
  const { dir, apply } = await server(t);
  fs.chmodSync(dir, 0o755);
  const grant = spawnSync("setfacl", ["-m", "u:nobody:rwx", dir]);
  if (grant.status !== 0) return t.skip("setfacl unavailable or ACL refused");
  assert.equal((await apply()).changed, 1);
  const acl = spawnSync("getfacl", ["-c", dir], { encoding: "utf8" });
  assert.match(acl.stdout, /user:nobody:rwx\s+#effective:r-x/);
});

test("MC15/19 dispatch repairs the shown root and a separate save lands", { skip }, async (t) => {
  if (process.getuid() === 0) return t.skip("MC16 excludes root connections");
  const { createMachineFs } = await import("../native/hostFsMachines.mjs");
  const { trustedAbove } = require("./support/trusted-above.js");
  const { dir, client, base } = await server(t);
  const record = { machine: "box", path: dir, label: "Notes", id: root };
  const link = { state: () => ({ state: "ready" }), run: (task) => task(remote) };
  const remote = trustedAbove(client, base);
  const boxes = [];
  const machines = createMachineFs({
    registry: { existing: () => link, onForget() {} },
    systems: { find: () => ({ label: "Box" }) }, store: { find: () => record },
    confirmPrivate: async (box) => { boxes.push(box); return true; },
  });
  const { route } = machines({
    enqueue: async (_, task) => ({ ok: true, ...await task() }),
    inOneBox: async (ask) => ({ answer: await ask() }),
  });
  const options = { create: true, overwrite: false, expect: null };
  const commit = { rel: "file", options, bytes: Buffer.from("ok") };
  const session = { scope: "box", saves: { take: () => ({ commit }), drop() {} } };
  const call = (op) => route(session, { op, root, rel: "file", ...(op === "write" && options) });
  assert.deepEqual(await call("write"), { error: "PermissionDenied", why: "shared-path" });
  assert.deepEqual(await call("makePrivate"), { ok: true, private: true, changed: 1, of: 1 });
  assert.equal(boxes[0].folders[0].path, dir);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.deepEqual(await call("write"), { ok: true, saved: 2 });
  assert.equal(fs.readFileSync(path.join(dir, "file"), "utf8"), "ok");
});

test("MC15 a resolved landing outside the shown root cannot start a repair", async () => {
  const { repair, client, boxes, changes } = await setup();
  client.realpath = async () => "/outside/file";
  assert.deepEqual(await repair(), { error: "PermissionDenied" });
  assert.deepEqual([boxes, changes], [[], []]);
});

test("MC15/17 the proof excuses group write only for its gid and names that group", async () => {
  const { planPrivate, privateBox } = await import("../native/remotePrivate.mjs");
  const identity = { uid: own.uid, group: { gid: own.gid, name: "alice" } };
  const nodes = [{ ...own, mode: 0o775 }, { ...own, mode: 0o777 }, { ...own, gid: 33, mode: 0o775 }];
  const { folders } = planPrivate(nodes, ["/a", "/a/b", "/a/b/c"], identity);
  const box = privateBox({ label: "Notes" }, "Box", { folders, identity });
  assert.equal(box.group, "alice, group 33");
  assert.deepEqual(box.folders, [
    { path: "/a/b", before: "rwxrwxrwx", after: "rwxr-xr-x" },
    { path: "/a/b/c", before: "rwxrwxr-x", after: "rwxr-xr-x" },
  ]);
});

test("MC19 a newly shared ancestor keeps the refusal even after both repairs", async () => {
  const { repair, nodes, client } = await setup();
  client.closeHandle = async (at) => {
    if (at === "/notes/a/b") nodes["/notes"].mode = 0o777;
  };
  assert.deepEqual(await repair(), { error: "PermissionDenied", why: "shared-path", changed: 2, of: 2, stopped: null });
});

test("review: a stat of the granted root does not wait behind a repair's open box", async () => {
  const { edits, deps, record, repair } = await setup();
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  deps.confirmPrivate = async () => { entered.resolve(); return resume.promise; };
  const first = repair();
  await entered.promise;
  assert.equal(await edits.probed(record, (_, uid) => uid), 42);
  let transferred = false;
  const transfer = edits.linked(record, () => { transferred = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(transferred, false);
  resume.resolve(true);
  assert.equal((await first).changed, 2);
  await transfer;
  assert.equal(transferred, true);
});

test("review MC18: an OPEN refused on a folder changed meanwhile reads changed, not server", async () => {
  const { applyPrivate } = await import("../native/remotePrivate.mjs");
  const { nodes, client } = await setup();
  const node = { ...nodes["/notes/a"] };
  client.openRead = async (at) => { nodes[at].gid++; throw new Error("refused"); };
  assert.deepEqual(await applyPrivate(client, [{ path: "/notes/a", node }]), { changed: 0, of: 1, stopped: "changed" });
  client.openRead = async () => { throw new Error("refused"); };
  nodes["/notes/a"].gid = node.gid;
  assert.deepEqual(await applyPrivate(client, [{ path: "/notes/a", node }]), { repair: "server" });
});

test("review MC18: an FSETSTAT the server accepts but does not apply is not counted", async () => {
  const { applyPrivate } = await import("../native/remotePrivate.mjs");
  const { nodes, client, changes } = await setup();
  client.setMode = async () => {};
  assert.deepEqual(await applyPrivate(client, [{ path: "/notes/a", node: { ...nodes["/notes/a"] } }]), { changed: 0, of: 1, stopped: "changed" });
  assert.deepEqual(changes, []);
});

test("review MC17: both boxes write out control and bidi characters of a machine path", () => {
  const path = "/notes/x\nfake line\u202eevil";
  const box = machinePrivateBox({ label: "Notes", machine: "Box", group: "group 17", folders: [{ path, before: "rwxrwxrwx", after: "rwxr-xr-x" }] });
  const [line] = box.detail.split("\n");
  assert.equal(line, "/notes/x\\u{a}fake line\\u{202e}evil  rwxrwxrwx → rwxr-xr-x");
  const told = machineCannotRepairBox({ machine: "Box", path, repair: "other" });
  assert.ok(!/[\n\u202e]/u.test(told.message));
  assert.match(told.detail, /not a folder owned by your account/);
});
