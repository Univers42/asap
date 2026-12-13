// Ruling local-engine-offer LE17–LE21, LE27: engine-logins.txt read, understood and kept out of messages.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { REASONS, readLogins, parseLogins, matchLogin, loginPlan, redact } = require("../desktop-engine-logins");
const { loopbackDatabaseOf } = require("../desktop-mounts");

const POSIX = process.platform !== "win32";
const LINE = "postgres 127.0.0.1:5432 user me password s3cr#t%zz database app,shop";
let root;
let n = 0;
before(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "engine-logins-")); });
after(() => fs.rmSync(root, { recursive: true, force: true }));

function logins(content = LINE, mode = 0o600) {
  const dir = path.join(root, `d${++n}`);
  fs.mkdirSync(dir);
  const file = path.join(dir, "engine-logins.txt");
  if (content !== null) { fs.writeFileSync(file, content); fs.chmodSync(file, mode); }
  return file;
}
const parsed = (text) => { const log = []; return { lines: parseLogins(text, (l) => log.push(l)), log }; };

describe("the grammar (LE20)", () => {
  it("maps every engine word, ignores blank and # lines, and keeps the line number", () => {
    const words = [["postgres", "postgresql"], ["postgresql", "postgresql"], ["mysql", "mysql"], ["mariadb", "mariadb"], ["mongodb", "mongodb"], ["mssql", "mssql"]];
    const text = ["# logins", "", ...words.map(([w], i) => `${w} localhost:${1000 + i} user u password p database d`)].join("\n");
    const { lines, log } = parsed(text);
    assert.deepEqual(lines.map((l) => [l.engine, l.port, l.number]), words.map(([, e], i) => [e, 1000 + i, i + 3]));
    assert.deepEqual(log, []);
  });

  it("reads host, user, password, authSource and the database list", () => {
    const { lines } = parsed("mongodb [::1]:27017 user me password pw authSource admin database a,b");
    assert.deepEqual(lines[0], { number: 1, engine: "mongodb", host: "[::1]", port: 27017, user: "me", password: "pw", authSource: "admin", databases: ["a", "b"] });
  });

  it("logs a line it does not understand by number only, never its content", () => {
    const bad = [
      "oracle 127.0.0.1:1521 user u password p database d",
      "postgres db.example.com:5432 user u password p database d",
      "postgres 127.0.0.1 user u password p database d",
      "postgres 127.0.0.1:70000 user u password p database d",
      "postgres 127.0.0.1:5432 user u password p database d colour blue",
      "postgres 127.0.0.1:5432 user u user v password p database d",
      "postgres 127.0.0.1:5432 password p database d",
      "postgres 127.0.0.1:5432 user u password p",
      "postgres 127.0.0.1:5432 user u password p authSource admin database d",
      "postgres 127.0.0.1:5432 user u password p database a,,b",
      "postgres 127.0.0.1:5432 user u password p database a,a",
      "postgres 127.0.0.1:5432 user u password has space database d",
    ];
    const { lines, log } = parsed(bad.join("\n"));
    assert.deepEqual(lines, []);
    assert.deepEqual(log, bad.map((_, i) => `[files] engine-logins.txt line ${i + 1} not understood.`));
  });

  it("matches by port and engine, a mariadb line for the MySQL probe, and neither of two matches", () => {
    const { lines } = parsed(["mariadb 127.0.0.1:3306 user u password p database d", LINE, "postgresql localhost:5433 user u password p database d"].join("\n"));
    assert.equal(matchLogin(lines, { engine: "mysql", port: 3306 }, () => {}).engine, "mariadb");
    assert.equal(matchLogin(lines, { engine: "mongodb", port: 3306 }, () => {}), null);
    assert.equal(matchLogin(lines, { engine: "postgresql", port: 5432 }, () => {}).number, 2);
    const twice = parsed(`${LINE}\npostgres localhost:5432 user v password q database e`);
    const log = [];
    assert.equal(matchLogin(twice.lines, { engine: "postgresql", port: 5432 }, (l) => log.push(l)), null);
    assert.deepEqual(log, ["[files] engine-logins.txt lines 1 and 2 both match port 5432; neither is used."]);
  });
});

describe("reading the file (LE17–LE19)", () => {
  it("reads a 0600 file the account owns", async () => {
    assert.deepEqual(await readLogins({ file: logins() }), POSIX ? { text: LINE } : {});
  });

  it("answers nothing for a missing file", async () => {
    assert.deepEqual(await readLogins({ file: logins(null) }), {});
  });

  it("never reads it on Windows, and the box is the plain one (LE19)", async () => {
    let opened = 0;
    assert.deepEqual(await readLogins({ file: logins(), platform: "win32", open: async () => { opened += 1; } }), {});
    assert.equal(opened, 0);
  });

  it("refuses an empty file and one over 16384 bytes", { skip: !POSIX && "mode bits" }, async () => {
    assert.deepEqual(await readLogins({ file: logins("") }), { reason: REASONS.size });
    assert.deepEqual(await readLogins({ file: logins("#".repeat(16385)) }), { reason: REASONS.size });
    assert.deepEqual(await readLogins({ file: logins("#".repeat(16384)) }), { text: "#".repeat(16384) });
  });

  it("refuses a file other accounts can read, or another account owns", { skip: !POSIX && "mode bits" }, async () => {
    assert.deepEqual(await readLogins({ file: logins(LINE, 0o644) }), { reason: REASONS.mode });
    assert.deepEqual(await readLogins({ file: logins(LINE, 0o640) }), { reason: REASONS.mode });
    assert.deepEqual(await readLogins({ file: logins(), uid: process.getuid() + 1 }), { reason: REASONS.owner });
    assert.match(REASONS.mode, /chmod 600/);
  });

  it("refuses a symbolic link, even to a good file", { skip: !POSIX && "symlink" }, async () => {
    const target = logins();
    const file = logins(null);
    fs.symlinkSync(target, file);
    assert.deepEqual(await readLogins({ file }), { reason: REASONS.notPlain });
  });

  it("refuses a named pipe without blocking on it", { skip: !POSIX && "mkfifo" }, async () => {
    const file = logins(null);
    childProcess.execFileSync("mkfifo", ["-m", "600", file]);
    assert.deepEqual(await readLogins({ file }), { reason: REASONS.notPlain });
  });

  it("refuses an iCloud placeholder: the .icloud sibling, or bytes with no blocks (LE18)", { skip: !POSIX && "blocks" }, async () => {
    const file = logins();
    fs.writeFileSync(path.join(path.dirname(file), ".engine-logins.txt.icloud"), "");
    assert.deepEqual(await readLogins({ file }), { reason: REASONS.icloud });
    const sparse = logins("");
    fs.truncateSync(sparse, 100);
    if (fs.statSync(sparse).blocks === 0) assert.deepEqual(await readLogins({ file: sparse }), { reason: REASONS.icloud });
  });

  it("opens without following links or blocking, and checks the opened file is the one it saw", { skip: !POSIX && "flags" }, async () => {
    let flags;
    const other = logins();
    const swapped = async (file, f) => { flags = f; return fs.promises.open(other, "r"); };
    assert.deepEqual(await readLogins({ file: logins(), open: swapped }), { reason: REASONS.changed });
    assert.equal(flags & fs.constants.O_NOFOLLOW, fs.constants.O_NOFOLLOW);
    assert.equal(flags & fs.constants.O_NONBLOCK, fs.constants.O_NONBLOCK);
  });

  it("gives up on a read slower than its timer", { skip: !POSIX && "mode bits" }, async () => {
    const never = () => new Promise(() => {});
    assert.deepEqual(await readLogins({ file: logins(), open: never, timeoutMs: 20 }), { reason: REASONS.slow });
  });

  it("no reason quotes the file", () => {
    for (const reason of Object.values(REASONS)) assert.doesNotMatch(reason, /s3cr|password|user /);
  });
});

describe("what a line attaches (LE21, LE25)", () => {
  const records = [
    { id: "1", label: "shop", dsn: "postgres://me:x@localhost:5432/app" },
    { id: "2", label: "other", dsn: "postgres://me:x@127.0.0.1:5433/shop" },
  ];

  it("leaves out a database attached on the same port, under any loopback spelling", () => {
    const { lines } = parsed(LINE);
    const plan = loginPlan(lines[0], { records, reserved: [], host: "127.0.0.1" });
    assert.deepEqual(plan.inputs.map((i) => [i.database, i.label, i.host, i.port, i.user]), [["shop", "shop (PostgreSQL)", "127.0.0.1", 5432, "me"]]);
    assert.notEqual(plan.inputs[0].id, loginPlan(lines[0], { records, reserved: [] }).inputs[0].id);
  });

  it("skips a name validMount refuses, and keeps authSource for MongoDB", () => {
    const { lines } = parsed(`mongodb 127.0.0.1:27017 user me password p authSource admin database ok,${"x".repeat(300)}`);
    const plan = loginPlan(lines[0], { records: [], reserved: [] });
    assert.deepEqual(plan.inputs.map((i) => [i.database, i.authSource]), [["ok", "admin"]]);
    assert.equal(plan.skipped.length, 1);
  });

  it("reads port and database from a stored DSN, decoded except for SQL Server", () => {
    assert.deepEqual(loopbackDatabaseOf("postgres://u:p%40x@127.0.0.1:5432/my%20db"), { port: 5432, database: "my db" });
    assert.deepEqual(loopbackDatabaseOf("mongodb://[::1]:27017/notes?authSource=admin"), { port: 27017, database: "notes" });
    assert.deepEqual(loopbackDatabaseOf("mssql://sa:p@ss@127.0.0.1:1433/my%db"), { port: 1433, database: "my%db" });
    assert.equal(loopbackDatabaseOf("postgres://u:p@db.example.com:5432/app"), null);
    assert.equal(loopbackDatabaseOf("/home/me/data.db"), null);
  });
});

describe("redact (LE27)", () => {
  it("hides the password as typed, percent-encoded, and in any URL userinfo", () => {
    const pw = "s3cr#t%zz";
    const text = `failed: postgres://me:${encodeURIComponent(pw)}@127.0.0.1:5432/app; mssql://sa:x@h; said ${pw} and ${encodeURIComponent(pw)}`;
    const out = redact(text, pw);
    assert.equal(out.includes(pw) || out.includes(encodeURIComponent(pw)) || out.includes("me:"), false);
    assert.match(out, /postgres:\/\/•••@127\.0\.0\.1:5432\/app/);
    assert.equal(redact("plain", ""), "plain");
  });
});
