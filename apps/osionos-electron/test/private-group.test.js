"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const passwd = "/etc/passwd";
const groups = "/etc/group";
const nss = "/etc/nsswitch.conf";
const pam = "/etc/security/group.conf";
const sockets = "/run/systemd/userdb";
const user = "alice:x:1000:1000::/:/bin/sh";
const other = "bob:x:1001:1001::/:/bin/sh";
const group = "alice:x:1000:";
const config = "passwd: files\ngroup: files systemd";
const shared = { error: "PermissionDenied", why: "shared-path" };
const dir = { kind: "dir", mode: 0o755, uid: 0 };
const file = (text) => ({ node: { kind: "file", mode: 0o644, uid: 0 }, bytes: Buffer.from(text) });
const list = (...names) => ({ entries: names.map((name) => ({ name })), skipped: 0, truncated: false });

function sample() {
  return {
    uid: 1000, gid: 1000, nodes: { "/": dir, "/etc": dir },
    files: {
      [passwd]: file(user + "\n" + other + "\n"), [groups]: file(group), [nss]: file(config),
      [pam]: file("\n  # comment\n"),
    },
    listings: {
      "/etc/userdb": null, "/run/userdb": list(), "/run/host/userdb": null,
      "/usr/local/lib/userdb": null, "/usr/lib/userdb": null,
      [sockets]: list("io.systemd.DynamicUser", "io.systemd.Machine"),
    },
  };
}

function fake(data) {
  function present(value) {
    if (value === null) throw Object.assign(new Error(), { wireCode: "NotFound" });
    if (!value) throw Object.assign(new Error("private diagnostic"), { wireCode: "PermissionDenied" });
    return value;
  }
  return {
    inspect: (path) => present(data.nodes[path] ?? data.files[path]?.node ?? null),
    list: (path) => present(data.listings[path]),
    readFile(path, { admit }) {
      const bytes = present(data.files[path].bytes);
      return admit({ kind: "file", size: bytes.length }) ? bytes : null;
    },
  };
}

const replace = (path, text) => (data) => { data.files[path] = file(text); };
const attr = (change) => (data) => Object.assign(data.files[passwd].node, change);
const failures = [
  [1, "unknown uid", (d) => { d.uid = null; }],
  [1, "Windows planted databases with zero uid and gid", (d) => {
    d.uid = d.gid = 0;
    for (const f of Object.values(d.files)) f.node.gid = 0;
    d.nodes = { "/": { ...dir, gid: 0 }, "/etc": { ...dir, gid: 0 } };
  }],
  [2, "link", attr({ kind: "symlink" })],
  [2, "owner", attr({ uid: 1000 })],
  [2, "mode", attr({ mode: 0o664 })],
  [2, "unsafe parent", (d) => { d.nodes["/etc"] = { ...dir, mode: 0o777 }; }],
  [2, "oversize", (d) => { d.files[passwd].bytes = Buffer.alloc((1 << 20) + 1); }],
  [2, "read error", (d) => { delete d.files[passwd].bytes; }],
  [3, "plus", replace(passwd, "+" + user)],
  [3, "six fields", replace(passwd, user.split(":").slice(0, 6).join(":"))],
  [3, "blank", replace(passwd, user + "\n\n" + other)],
  [3, "duplicate uid", replace(passwd, user + "\n" + other.replace("1001", "1000"))],
  [3, "shared primary", replace(passwd, user + "\n" + other.replace("1001::", "1000::"))],
  [3, "duplicate name", replace(passwd, user + "\n" + other.replace("bob", "alice"))],
  ...["0", "61184", "1e3"].map((id) => [3, "gid " + id, replace(passwd, user.replace("1000::", id + "::"))]),
  [4, "wrong name", replace(groups, "staff:x:1000:")],
  [4, "multiple members", replace(groups, group + "alice,bob")],
  [4, "other member", replace(groups, group + "bob")],
  [4, "duplicate gid", replace(groups, group + "\nother:x:01000:")],
  [4, "duplicate group name", replace(groups, group + "\nalice:x:1002:")],
  [4, "minus", replace(groups, group + "\n-bob:x:1001:")],
  [4, "bad gid", replace(groups, group + "\nbob:x:x:")],
  ...["files sss", "files [NOTFOUND=return] systemd", "compat", "systemd"].map((tokens) =>
    [5, tokens, replace(nss, "passwd: files\ngroup: " + tokens)]),
  [5, "duplicate group", replace(nss, config + "\ngroup: files")],
  [5, "missing passwd", replace(nss, "group: files")],
  [5, "ldap", replace(nss, config + "\ninitgroups: files ldap")],
  [6, "userdb record", (d) => { d.listings["/run/userdb"] = list("record"); }],
  [6, "permission denied", (d) => { delete d.listings["/usr/lib/userdb"]; }],
  [6, "homed", (d) => { d.listings[sockets] = list("io.systemd.Home"); }],
  [6, "partial listing", (d) => { d.listings[sockets].truncated = true; }],
  [7, "pam rule", replace(pam, "# comment\n*;*;*;Al0000-2400;alice")],
  [7, "pam link", (d) => { d.files[pam].node.kind = "symlink"; }],
  [8, "temp mismatch", (d) => { d.gid = 1001; }],
];

for (const [step, name, mutate] of failures) {
  test("MC3–10 fail closed at step " + step + " for " + name, async () => {
    const { privateGroup } = await import("../native/privateGroup.mjs");
    const { readPrivateGroup, chainRefusal } = await import("../native/remoteTrust.mjs");
    const data = sample();
    mutate(data);
    assert.equal(privateGroup(data), null);
    const messages = [];
    const proof = await readPrivateGroup(fake(data), data, (...args) => messages.push(args));
    assert.equal(proof, null);
    assert.deepEqual(messages, [["Private group proof failed at step " + step]]);
    for (const [mode, expected] of [[0o755, null], [0o775, shared], [0o777, shared], [0o1777, shared]]) {
      const client = { inspect: () => ({ ...dir, mode, gid: 1000 }) };
      assert.deepEqual(await chainRefusal(client, { uid: 1000, dir: "/", group: proof }), expected);
    }
  });
}

test("MC3–8 files alone or with systemd prove a private group", async () => {
  const { privateGroup } = await import("../native/privateGroup.mjs");
  const { readPrivateGroup } = await import("../native/remoteTrust.mjs");
  for (const systemd of [true, false]) {
    const data = sample();
    if (!systemd) {
      data.files[nss] = file("passwd: files\ngroup: files\ninitgroups: files # local");
      data.listings = {};
      data.files[pam] = null;
      data.files[groups] = file(group + "alice\n");
    }
    const expected = { gid: 1000, name: "alice" };
    assert.deepEqual(privateGroup(data), expected);
    assert.deepEqual(await readPrivateGroup(fake(data), data), expected);
  }
  assert.equal(privateGroup(null), null);
});

test("MC8 temp FSTAT contradicts otherwise valid files", async () => {
  const { learnUid, readPrivateGroup } = await import("../native/remoteTrust.mjs");
  const client = {
    ...fake(sample()),
    createExclusive: () => "temp",
    inspectHandle: () => ({ uid: 1000, gid: 1001 }),
    closeHandle() {},
    remove() {},
  };
  const identity = {};
  identity.uid = await learnUid(client, "/notes", identity);
  assert.deepEqual(identity, { uid: 1000, gid: 1001 });
  const messages = [];
  assert.equal(await readPrivateGroup(client, identity, (line) => messages.push(line)), null);
  assert.deepEqual(messages, ["Private group proof failed at step 8"]);
});

test("MC4 a short read cannot hide a member beyond the returned bytes", async () => {
  const { readPrivateGroup } = await import("../native/remoteTrust.mjs");
  const data = sample();
  const client = fake(data);
  const read = client.readFile;
  client.readFile = (name, options) => {
    if (name !== groups) return read(name, options);
    options.admit({ kind: "file", size: group.length + 3 });
    return Buffer.from(group);
  };
  assert.equal(await readPrivateGroup(client, data, () => {}), null);
});
