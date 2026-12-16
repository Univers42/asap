// Where a shell no Explorer item asked for starts (ruling R240 on asap #240): the first This-computer
// folder main holds, checked as a ticket's folder is, else home. The view's arguments never choose it.
const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createPtyBroker } = require("../desktop-pty");

function world(startDir) {
  const hostMsgs = [];
  const view = { id: 7, isDestroyed: () => false, send() {}, postMessage() {} };
  let asked = 0;
  const broker = createPtyBroker({
    senderAllowed: (event) => event.sender === view,
    mainContents: () => view,
    startHost: () => ({ post: (m) => hostMsgs.push(m) }),
    randomId: (() => { let n = 0; return () => `p${++n}`; })(),
    createChannel: () => ({ port1: "h", port2: "p" }),
    startDir: startDir && (() => { asked += 1; return startDir(); }),
  });
  const creates = () => hostMsgs.filter((m) => m.op === "create");
  return { broker, view, creates, asked: () => asked, ev: (sender = view) => ({ sender }) };
}

describe("a ticketless shell's folder (R240)", () => {
  let base;
  beforeEach(() => { base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pty-start-"))); });
  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

  it("starts in the folder main names when it is a directory at its own realpath", async () => {
    const w = world(async () => base);
    assert.equal(await w.broker.create(w.ev(), 80, 24), "p1");
    assert.deepEqual(w.creates(), [{ op: "create", id: "p1", cols: 80, rows: 24, cwd: base }]);
  });

  it("keeps home for a link, a file, a relative path, a missing folder, null and a throw", async () => {
    const link = path.join(base, "link");
    const file = path.join(base, "file.txt");
    fs.mkdirSync(path.join(base, "real"));
    fs.writeFileSync(file, "x");
    let made = true;
    try { fs.symlinkSync(path.join(base, "real"), link, "dir"); } catch { made = false; }
    const answers = [file, "relative/dir", path.join(base, "gone"), null, 42, () => { throw new Error("no roots"); }];
    if (made) answers.push(link);
    for (const answer of answers) {
      const w = world(async () => (typeof answer === "function" ? answer() : answer));
      assert.equal(await w.broker.create(w.ev(), 80, 24), "p1", String(answer));
      assert.equal("cwd" in w.creates()[0], false, `home for ${String(answer)}`);
    }
  });

  it("asks nothing for a refused sender or a bad size, and stays synchronous without startDir", async () => {
    const w = world(async () => base);
    assert.equal(w.broker.create(w.ev({ id: 3 }), 80, 24), null);
    assert.equal(w.broker.create(w.ev(), 0, 24), null);
    assert.equal(w.asked(), 0);
    const plain = world(null);
    assert.equal(plain.broker.create(plain.ev(), 80, 24), "p1");
    assert.equal("cwd" in plain.creates()[0], false);
  });
});

describe("hostRoots.first (R240)", { skip: process.platform === "win32" && "Windows is off this round (LF23)" }, () => {
  let base, roots;
  const make = (...parts) => { const dir = path.join(base, ...parts); fs.mkdirSync(dir, { recursive: true }); return fs.realpathSync(dir); };

  beforeEach(async () => {
    const { openHostRoots } = await import(pathToFileURL(path.join(__dirname, "..", "native", "hostRoots.mjs")).href);
    base = fs.mkdtempSync(path.join(os.tmpdir(), "roots-first-"));
    const home = make("home");
    roots = openHostRoots({ userData: make("home", ".config", "ASAP"), home, appPaths: [make("opt", "ASAP")], workspaceDirs: () => [] });
  });
  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

  it("is the first folder in the Explorer's order, skips one that went missing, and is null with none", async () => {
    assert.equal(await roots.first(), null);
    const one = make("home", "one");
    const two = make("home", "two");
    await roots.add(one);
    await roots.add(two);
    assert.equal(await roots.first(), one);
    fs.rmSync(one, { recursive: true });
    assert.equal(await roots.first(), two);
    fs.rmSync(two, { recursive: true });
    assert.equal(await roots.first(), null);
  });
});
