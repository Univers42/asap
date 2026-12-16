// A local root that is a real git repository, served through the real API, sessions and runner, for
// the Source Control tests (ADR 0109 U3). Each world owns its temp tree and removes it.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { execFileSync } = require("node:child_process");

const native = path.join(__dirname, "..", "..", "native");
const { HOST_GIT: GIT } = require("./host-git.js");
const ID_A = "a".repeat(16);

function git(cwd, ...args) {
  return execFileSync(GIT, ["-c", "user.name=fixture", "-c", "user.email=fixture@example.test", ...args], { cwd, encoding: "utf8" });
}

function post(body, { headers = {}, initiator = "app://files", method = "POST" } = {}) {
  const init = { method, headers: { "content-type": "application/json", ...headers } };
  if (body !== undefined && method !== "GET") init.body = typeof body === "string" ? body : JSON.stringify(body);
  const request = new Request("app://files/api/fs", init);
  Object.defineProperty(request, "initiatorOrigin", { value: initiator });
  return request;
}

/** options: read, write (flags), edits (allowEdits), commitAnswer, discardAnswer (a value or a function
 *  of the box), trash (null: none; default moves into world.trashDir), failVerb (git's first argv word that
 *  answers exit 1), focused, platform, identity, empty. */
async function gitWorld(t, options = {}) {
  const { createFsApi } = await import(pathToFileURL(path.join(native, "hostFsApi.mjs")).href);
  const { createFsSessions } = await import(pathToFileURL(path.join(native, "hostFsSessions.mjs")).href);
  const { createGitOps } = await import(pathToFileURL(path.join(native, "hostFsGit.mjs")).href);
  const { createGitRunner } = await import(pathToFileURL(path.join(native, "gitRunner.mjs")).href);
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "git-world-")));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const dir = path.join(scratch, "repo");
  fs.mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  if (!options.empty) {
    fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
    git(dir, "add", "a.txt");
    git(dir, "commit", "-q", "-m", "first");
  }
  const home = path.join(scratch, "home");
  fs.mkdirSync(home);
  if (options.identity !== false) fs.writeFileSync(path.join(home, ".gitconfig"), "[user]\n\tname = Owner\n\temail = owner@example.test\n");
  const globalFile = path.join(scratch, "empty-global");
  fs.writeFileSync(globalFile, "");

  const world = { dir, scratch, boxes: [], spawned: [], flags: { read: options.read ?? true, write: options.write ?? false } };
  const realRunner = createGitRunner({
    binary: { resolve: async () => ({ path: GIT, version: [2, 43, 0] }) },
    hooksDir: path.join(scratch, "no-hooks"), noProgram: path.join(scratch, "no-such-program"), globalFile, home, platform: process.platform,
  });
  const runner = {
    run: (root, args, extra) => {
      world.spawned.push(args);
      return args[0] === options.failVerb ? Promise.resolve({ code: 1, stdout: Buffer.alloc(0) }) : realRunner.run(root, args, extra);
    },
    ownerValues: (root) => { world.spawned.push(["config", "--get", "owner"]); return realRunner.ownerValues(root); },
  };
  const roots = {
    list: async () => [],
    resolve: async (id) => (id === ID_A ? dir : null),
    describe: async (id) => (id === ID_A ? { id, label: "repo", path: dir } : null),
    access: async (id) => (id === ID_A ? { real: dir, allowEdits: options.edits ?? false } : null),
    remove: async () => true,
  };
  const confirmCommit = async (box) => { world.boxes.push(box); return options.commitAnswer ?? true; };
  world.trashDir = path.join(scratch, "Trash");
  world.discardBoxes = [];
  const confirmDiscard = async (box) => {
    world.discardBoxes.push(box);
    return typeof options.discardAnswer === "function" ? options.discardAnswer(box) : (options.discardAnswer ?? true);
  };
  const trash = options.trash !== undefined ? options.trash : async (entry) => {
    fs.mkdirSync(world.trashDir, { recursive: true });
    fs.renameSync(entry, path.join(world.trashDir, path.basename(entry)));
  };
  const sessions = createFsSessions({
    roots, chooseFolder: async () => null, isFocused: () => options.focused ?? true, isLive: () => true, trash,
    git: (deps) => createGitOps({
      ...deps, platform: options.platform ?? deps.platform, runner, confirmCommit, confirmDiscard,
      canRead: () => world.flags.read, canWrite: () => world.flags.write,
    }),
  });
  const api = createFsApi({ sessions, frameOf: () => "7:3", log: () => {} });
  world.handle = (request) => api.handle(request);
  world.ask = async (body, postOptions) => {
    const response = await api.handle(post(body, postOptions));
    return { status: response.status, body: await response.json() };
  };
  world.session = (await world.ask({ op: "hello" })).body.session;
  world.op = async (body) => (await world.ask({ session: world.session, root: ID_A, ...body })).body;
  return world;
}

module.exports = { gitWorld, git, post, ID_A };
