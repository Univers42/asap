// Ruling own-folder-offer OF1–OF12: the launch offer of "<Documents>/ASAP Databases".
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createDatabases, MOUNTS_MAX } = require("../desktop-databases");
const { folderDialogs } = require("../desktop-folder-dialogs");
const { ownFolders, offerOwnFolders, offerWhenFocused, FOLDER_NAME } = require("../desktop-own-folder");

const HEADER = Buffer.concat([Buffer.from("SQLite format 3\0", "latin1"), Buffer.alloc(84)]);
let root;
let n = 0;
before(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "own-folder-")); });
after(() => fs.rmSync(root, { recursive: true, force: true }));

// A documents dir whose "ASAP Databases" holds the given {subfolder: [file names]} ("" = the folder itself).
function documents(tree) {
  const docs = path.join(root, `docs-${++n}`);
  for (const [sub, files] of Object.entries(tree)) {
    const dir = path.join(docs, FOLDER_NAME, sub);
    fs.mkdirSync(dir, { recursive: true });
    for (const name of files) fs.writeFileSync(path.join(dir, name), HEADER);
  }
  return docs;
}

function store() {
  const sets = [];
  const router = { sets, async setMounts(list) { sets.push(list.map((m) => m.id)); }, async probeMount() { return { ok: true, tables: 1 }; } };
  const file = path.join(root, `mounts-${++n}.json`);
  const databases = createDatabases({ file, safeStorage: null, router: () => router, chooseFolder: async () => null, confirmFolder: async () => true });
  return { databases, file, declinedFile: path.join(root, `declined-${n}.json`) };
}

const offer = ({ docs, s, answers, log = () => {} }) => {
  const asked = [];
  const ask = async (q) => { asked.push(q); return answers[asked.length - 1] ?? "later"; };
  return offerOwnFolders({ documentsDir: docs, declinedFile: s.declinedFile, databases: s.databases, ask, log }).then((shown) => ({ shown, asked }));
};

describe("ownFolders", () => {
  it("lists the folder then its direct subfolders by name, never a link or a deeper folder", () => {
    const docs = documents({ "": [], b: [], a: [], "a/deep": [] });
    fs.symlinkSync(path.join(docs, FOLDER_NAME, "a"), path.join(docs, FOLDER_NAME, "link"));
    assert.deepEqual(ownFolders(docs).map((d) => path.relative(docs, d)), [FOLDER_NAME, path.join(FOLDER_NAME, "a"), path.join(FOLDER_NAME, "b")]);
  });
  it("offers nothing when the folder is missing or is itself a link, and creates nothing", () => {
    const empty = path.join(root, `docs-${++n}`);
    fs.mkdirSync(empty);
    assert.deepEqual(ownFolders(empty), []);
    assert.deepEqual(fs.readdirSync(empty), []);
    const real = documents({ "": ["a.db"] });
    const linked = path.join(root, `docs-${++n}`);
    fs.mkdirSync(linked);
    fs.symlinkSync(path.join(real, FOLDER_NAME), path.join(linked, FOLDER_NAME));
    assert.deepEqual(ownFolders(linked), []);
  });
});

describe("offerOwnFolders", () => {
  it("attaches a folder's files on Attach and asks nothing the next time", async () => {
    const docs = documents({ real: ["a.db", "b.db"] });
    const s = store();
    const first = await offer({ docs, s, answers: ["attach"] });
    assert.deepEqual(first.asked.map((q) => q.names), [["a.db", "b.db"]]);
    assert.equal(s.databases.list().length, 2);
    const second = await offer({ docs, s, answers: ["attach"] });
    assert.equal(second.asked.length, 0);
  });
  it("writes nothing on Not now and offers again; Don't ask again silences only that folder", async () => {
    const docs = documents({ a: ["a.db"], b: ["b.db"] });
    const s = store();
    await offer({ docs, s, answers: ["later", "never"] });
    assert.equal(fs.existsSync(s.file), false);
    if (process.platform !== "win32") assert.equal((fs.statSync(s.declinedFile).mode & 0o777).toString(8), "600");
    const again = await offer({ docs, s, answers: [] });
    assert.deepEqual(again.asked.map((q) => path.basename(q.folder)), ["a"]);
  });
  it("treats a damaged declined list as empty", async () => {
    const docs = documents({ a: ["a.db"] });
    const s = store();
    fs.writeFileSync(s.declinedFile, "{not json");
    assert.equal((await offer({ docs, s, answers: [] })).asked.length, 1);
  });
  it("shows at most four boxes in one launch", async () => {
    const docs = documents({ a: ["1.db"], b: ["2.db"], c: ["3.db"], d: ["4.db"], e: ["5.db"] });
    assert.equal((await offer({ docs, s: store(), answers: [] })).asked.length, 4);
  });
  it("shows no box for a folder that would pass the limit, and says so in the log", async () => {
    const docs = documents({ big: Array.from({ length: MOUNTS_MAX + 1 }, (_, i) => `f${i}.db`) });
    const lines = [];
    const { asked } = await offer({ docs, s: store(), answers: ["attach"], log: (line) => lines.push(line) });
    assert.equal(asked.length, 0);
    assert.ok(lines[0].includes(`${MOUNTS_MAX + 1} new databases`), lines[0]);
  });
  it("refuses a hand attach while the offer box is open, and never mounts a file twice", async () => {
    const docs = documents({ a: ["a.db"] });
    const s = store();
    const dir = path.join(docs, FOLDER_NAME, "a");
    let release;
    const pending = s.databases.offerFolder(dir, () => new Promise((resolve) => { release = resolve; }));
    await new Promise((resolve) => setImmediate(resolve));
    await assert.rejects(s.databases.attachFolder(), (e) => e.status === 409);
    release("attach");
    await pending;
    const twice = await s.databases.offerFolder(dir, async () => "attach");
    assert.equal(twice.answer, "nothing");
    assert.equal(s.databases.list().length, 1);
  });
  it("skips a file with bytes but no blocks without reading it", { skip: process.platform === "win32" }, async () => {
    const docs = documents({ a: [] });
    const sparse = path.join(docs, FOLDER_NAME, "a", "evicted.db");
    fs.closeSync(fs.openSync(sparse, "w"));
    fs.truncateSync(sparse, 4096);
    if (fs.statSync(sparse).blocks !== 0) return;
    assert.equal((await offer({ docs, s: store(), answers: [] })).asked.length, 0);
  });
});

describe("the offer box", () => {
  const boxes = [];
  const dialog = { async showMessageBox(_win, options) { boxes.push(options); return { response: options.cancelId }; } };
  it("makes Not now both the default and the Escape answer", async () => {
    const win = { isDestroyed: () => false, isFocused: () => true };
    const answer = await folderDialogs({ dialog, window: () => win }).offerFolder({ folder: "/x", names: ["a.db"] });
    assert.equal(answer, "later");
    assert.equal(boxes[0].buttons[boxes[0].defaultId], "Not now");
    assert.equal(boxes[0].buttons[boxes[0].cancelId], "Not now");
    assert.match(boxes[0].message, /ASAP found 1 SQLite database/);
    assert.match(boxes[0].detail, /can change them/);
  });
  it("holds a later box until the window has focus again", async () => {
    let onFocus = null;
    const win = { isDestroyed: () => false, isFocused: () => false, once: (_event, fn) => { onFocus = fn; } };
    const shown = boxes.length;
    const answer = folderDialogs({ dialog, window: () => win }).offerFolder({ folder: "/x", names: ["a.db"] });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(boxes.length, shown);
    onFocus();
    assert.equal(await answer, "later");
    assert.equal(boxes.length, shown + 1);
  });
  it("waits for the window's first focus", async () => {
    const docs = documents({ a: ["a.db"] });
    const s = store();
    let onFocus = null;
    let focused = false;
    const win = { isDestroyed: () => false, isFocused: () => focused, once: (_event, fn) => { onFocus = fn; } };
    const shown = boxes.length;
    offerWhenFocused({ win, dialog, documentsDir: docs, userDataDir: path.join(root, `user-${++n}`), databases: s.databases });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(boxes.length, shown);
    focused = true;
    await onFocus();
    assert.equal(boxes.length, shown + 1);
  });
});
