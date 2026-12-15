// remoteFsOps over an in-memory SFTP client: confinement (MS21), pick and addRoot (MS22), labels
// (MS23) and fs-ops' answer shapes. The real server is covered by remote-fs-parity.test.js.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "native", "remoteFsOps.mjs")).href);

const { HOME, ROOT, TREE, dir, file, fakeClient } = require("./support/fake-remote-client.js");

test("list answers fs-ops' shape, sorted, with symlinks kinded only when they stay inside (MS21)", async () => {
  const { list } = await load();
  assert.deepEqual(await list(fakeClient(TREE), ROOT, { rel: "" }), {
    entries: [
      { name: "a.md", kind: "file" }, { name: "dangling", kind: "symlink" }, { name: "in-dir", kind: "dir" },
      { name: "in-file", kind: "file" }, { name: "out", kind: "symlink" }, { name: "sub", kind: "dir" },
    ],
    truncated: false,
  });
});

test("a rel that resolves outside the root is refused for list, stat and read before any read (MS21)", async () => {
  const { list, stat, read } = await load();
  const client = fakeClient(TREE);
  for (const op of [() => list(client, ROOT, { rel: "out" }), () => stat(client, ROOT, { rel: "out" }), () => read(client, ROOT, { rel: "out", offset: 0, length: 4 })]) {
    await assert.rejects(op(), (error) => error.wireCode === "PermissionDenied");
  }
  await assert.rejects(stat(client, ROOT, { rel: "../docs" }), (error) => error.wireCode === "PermissionDenied");
  assert.deepEqual(client.calls.filter(([name]) => name !== "realpath"), []);
});

test("read opens the resolved path and clamps like fs-ops: a range, past the end, zero length", async () => {
  const { read } = await load();
  const client = fakeClient(TREE);
  const at = (offset, length) => read(client, ROOT, { rel: "in-file", offset, length });
  assert.deepEqual(await at(6, 5), { data: Buffer.from("world").toString("base64"), size: 11, mtimeMs: 1700000000000 });
  assert.deepEqual(await at(50, 5), { data: "", size: 11, mtimeMs: 1700000000000 });
  assert.deepEqual(await at(0, 0), { data: "", size: 11, mtimeMs: 1700000000000 });
  assert.deepEqual(client.calls.filter(([name]) => name === "read"), [["read", `${ROOT}/a.md`, 6, 5]]);
  await assert.rejects(read(client, ROOT, { rel: "sub", offset: 0, length: 1 }), (error) => error.wireCode === "IsADirectory");
});

test("a read over 8 MiB answers TooLarge and a missing rel NotFound", async () => {
  const { read, stat } = await load();
  const big = { ...TREE, [`${ROOT}/big`]: { kind: "file", data: { length: 9 * 1024 * 1024 } } };
  await assert.rejects(read(fakeClient(big), ROOT, { rel: "big", offset: 0, length: 1 }), (error) => error.wireCode === "TooLarge");
  await assert.rejects(stat(fakeClient(TREE), ROOT, { rel: "gone" }), (error) => error.wireCode === "NotFound");
});

test("past 64 symlinks a listing leaves the rest as symlink without resolving them", async () => {
  const { list, MAX_LINKS_PER_LIST } = await load();
  const tree = { ...TREE };
  for (let i = 0; i < MAX_LINKS_PER_LIST + 6; i += 1) tree[`${ROOT}/sub/l${String(i).padStart(3, "0")}`] = { to: "b.md" };
  const client = fakeClient(tree);
  const { entries } = await list(client, ROOT, { rel: "sub" });
  assert.equal(entries.filter((entry) => entry.kind === "symlink").length, 6);
  assert.equal(client.calls.filter(([name]) => name === "realpath").length, 1 + MAX_LINKS_PER_LIST);
});

test("rootHolds is false once the root is a symlink, even to the same folder's content (MS21)", async () => {
  const { rootHolds } = await load();
  assert.equal(await rootHolds(fakeClient(TREE), ROOT), true);
  assert.equal(await rootHolds(fakeClient({ ...TREE, [ROOT]: { to: "/srv/data" } }), ROOT), false);
  assert.equal(await rootHolds(fakeClient({ ...TREE, [ROOT]: file("x") }), ROOT), false);
});

test("pick lists the home's visible folders only and refuses hidden (MS22)", async () => {
  const { pick } = await load();
  assert.deepEqual(await pick(fakeClient(TREE), { rel: "", hidden: false }), { dirs: ["docs", "notes"], truncated: false });
  assert.deepEqual(await pick(fakeClient(TREE), { rel: "notes", hidden: false }), { dirs: ["in-dir", "sub"], truncated: false });
  await assert.rejects(pick(fakeClient(TREE), { rel: "", hidden: true }), (error) => error.wireCode === "Unsupported");
  await assert.rejects(pick(fakeClient(TREE), { rel: "notes/out", hidden: false }), (error) => error.wireCode === "PermissionDenied");
});

test("addable refuses /, the home, above it, system folders and ~/.ssh, and labels the rest (MS22, MS23)", async () => {
  const { addable } = await load();
  const tree = { ...TREE, [`${HOME}/up`]: { to: ".." }, [`${HOME}/root`]: { to: "/" }, [`${HOME}/etc`]: { to: "/etc" },
    [`${HOME}/www`]: { to: "/var/www" }, [`${HOME}/srv`]: { to: "/srv/data" }, [`${HOME}/keys`]: { to: ".ssh/keys" } };
  for (const rel of ["root", "up", "up/..", "etc", "www", ".ssh", ".ssh/keys", "keys"]) {
    await assert.rejects(addable(fakeClient(tree), rel), (error) => error.wireCode === "PermissionDenied", rel);
  }
  await assert.rejects(addable(fakeClient(tree), "notes/a.md"), (error) => error.wireCode === "NotADirectory");
  assert.deepEqual(await addable(fakeClient(tree), "notes/sub"), { path: `${ROOT}/sub`, label: "~/notes/sub" });
  assert.deepEqual(await addable(fakeClient(tree), "srv"), { path: "/srv/data", label: "data" });
});

test("addable refuses a folder whose label would pass 80 characters (MS57)", async () => {
  const { addable } = await load();
  const long = `/srv/${"n".repeat(4096)}`;
  const tree = { ...TREE, [`${HOME}/long`]: { to: long }, [long]: { kind: "dir" }, [`${HOME}/${"d".repeat(79)}`]: { kind: "dir" } };
  for (const rel of ["long", "d".repeat(79)]) {
    await assert.rejects(addable(fakeClient(tree), rel), (error) => error.wireCode === "PermissionDenied", rel.length);
  }
});

test("MW20: a listing hides only our own temp grammar; a user's look-alike stays shown", async () => {
  const { list } = await load();
  const ours = `.osionos-${"a1".repeat(16)}.tmp`;
  const tree = {
    "/home": dir, [HOME]: dir, [ROOT]: dir,
    [`${ROOT}/${ours}`]: file(""), [`${ROOT}/.osionos-${"b2".repeat(16)}.part`]: file(""),
    [`${ROOT}/.notes.osionos-x.tmp`]: file("mine"), [`${ROOT}/.osionos-${"A1".repeat(16)}.tmp`]: file("mine"),
  };
  assert.deepEqual((await list(fakeClient(tree), ROOT, { rel: "" })).entries.map((shown) => shown.name),
    [".notes.osionos-x.tmp", `.osionos-${"A1".repeat(16)}.tmp`]);
});

test("stat requires a known owner and mode for files, and checks known folder modes", async () => {
  const { stat } = await load();
  const withMode = (mode) => {
    const client = fakeClient(TREE);
    const origStat = client.stat.bind(client);
    client.stat = async (p) => ({ ...(await origStat(p)), uid: 42, ...(mode === undefined ? {} : { mode }) });
    return client;
  };
  assert.equal((await stat(withMode(0o100444), ROOT, { rel: "a.md" }, 42)).readOnly, true);
  assert.equal((await stat(withMode(0o100644), ROOT, { rel: "a.md" }, 42)).readOnly, false);
  assert.equal((await stat(withMode(undefined), ROOT, { rel: "a.md" }, 42)).readOnly, true);
  assert.equal((await stat(withMode(0o100644), ROOT, { rel: "a.md" })).readOnly, true);
  assert.equal((await stat(withMode(0o100444), ROOT, { rel: "" })).readOnly, true);
  assert.equal((await stat(withMode(0o100644), ROOT, { rel: "" })).readOnly, false);
  assert.equal((await stat(withMode(undefined), ROOT, { rel: "" })).readOnly, false);
});
